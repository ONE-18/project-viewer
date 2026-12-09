"""Repository API; only metadata persists in SQLite, history stays in Git."""
from datetime import timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Project


class ProjectBody(BaseModel):
    url: str = Field(min_length=1, max_length=500)


def serialize(project):
    def utc(value):
        if value is None:
            return None
        return (value.replace(tzinfo=timezone.utc) if value.tzinfo is None
                else value.astimezone(timezone.utc))

    return {
        "id": project.id,
        "name": project.name,
        "repo_url": project.repo_url,
        "created_at": utc(project.created_at),
        "repo_created_at": utc(project.repo_created_at),
        "last_commit_at": utc(project.last_commit_at),
        "default_branch": project.default_branch,
        "last_synced_at": utc(project.last_synced_at),
        "sync_status": project.sync_status,
        "sync_error": project.sync_error,
    }


def project_router(app, require_auth):
    from app.git_service import BusyError, GitError, validate_github_url

    router = APIRouter(prefix="/api/projects", dependencies=[Depends(require_auth)])

    def get_project(db, project_id):
        project = db.get(Project, project_id)
        if project is None:
            raise HTTPException(404, "Proyecto no encontrado")
        return project

    @router.get("")
    def projects():
        with Session(app.state.engine) as db:
            return [serialize(p) for p in db.scalars(select(Project).order_by(Project.id))]

    @router.post("", status_code=201)
    def create_project(body: ProjectBody):
        try:
            url = validate_github_url(body.url)
        except ValueError:
            raise HTTPException(422, "Usa una URL HTTPS de github.com sin credenciales ni parámetros")
        with Session(app.state.engine) as db:
            project = Project(name=url.rsplit("/", 1)[-1].removesuffix(".git"), repo_url=url,
                              sync_status="pending")
            db.add(project)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise HTTPException(409, "El repositorio ya está añadido")
            db.refresh(project)
            result = serialize(project)
            if not app.state.sync_manager.enqueue(project.id):
                project.sync_status = "error"
                project.sync_error = "Cola llena; vuelve a sincronizar en unos minutos."
                db.commit()
                result = serialize(project)
            return result

    @router.post("/sync", status_code=202)
    def sync_projects():
        if not app.state.sync_manager.enqueue_all():
            raise HTTPException(503, "El servicio se está cerrando; inténtalo en unos segundos")
        with Session(app.state.engine) as db:
            return [serialize(p) for p in db.scalars(select(Project).order_by(Project.id))]

    @router.get("/{project_id}")
    def project(project_id: int):
        with Session(app.state.engine) as db:
            return serialize(get_project(db, project_id))

    @router.post("/{project_id}/sync", status_code=202)
    def sync_project(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            if not app.state.sync_manager.enqueue(project_id):
                db.expire_all()
                current = get_project(db, project_id)
                if current.sync_status not in {"pending", "syncing"}:
                    raise HTTPException(429, "Cola llena; inténtalo más tarde")
            db.expire_all()
            return serialize(get_project(db, project_id))

    def read_history(project_id, method, *args):
        with Session(app.state.engine) as db:
            project = get_project(db, project_id)
            if project.sync_status in {"pending", "syncing"}:
                raise HTTPException(409, "Sincronización en curso")
            if project.last_synced_at is None:
                raise HTTPException(409, "Primero sincroniza el repositorio")
        try:
            from app.pull_requests import enrich_history
            return enrich_history(app.state.engine, project_id, method(project_id, *args))
        except BusyError:
            raise HTTPException(409, "Repositorio ocupado; inténtalo en unos segundos")
        except ValueError:
            raise HTTPException(422, "Rama o commit no válido")
        except GitError:
            raise HTTPException(404, "No se pudo leer la referencia del repositorio")

    @router.get("/{project_id}/graph")
    def graph(project_id: int, branch: list[str] | None = Query(None, max_length=100),
              limit: int = Query(100, ge=1, le=500)):
        return read_history(project_id, app.state.git_service.graph, branch, limit)

    @router.get("/{project_id}/commits/{sha}")
    def detail(project_id: int, sha: str):
        return read_history(project_id, app.state.git_service.detail, sha)

    return router
