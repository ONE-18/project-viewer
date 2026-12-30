"""Repository API; only metadata persists in SQLite, history stays in Git."""
from contextlib import nullcontext
from datetime import timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Project, PullRequest, PullRequestCache


class ProjectBody(BaseModel):
    url: str | None = Field(default=None, min_length=1, max_length=500)
    name: str | None = Field(default=None, max_length=200)
    description: str = Field(default="", max_length=20000)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        if value is not None:
            value = value.strip()
            if not value or value in {'.', '..'} or any(ord(c) < 32 or ord(c) == 127 for c in value):
                raise ValueError("Indica un nombre de proyecto válido")
        return value


class ProjectPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(default="", min_length=1, max_length=200)
    description: str = Field(default="", max_length=20000)
    repo_url: str = Field(default="", min_length=1, max_length=500)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        return ProjectBody.valid_name(value)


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
        "description": project.description,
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
            url = validate_github_url(body.url) if body.url is not None else None
        except ValueError:
            raise HTTPException(422, "Usa una URL HTTPS de github.com sin credenciales ni parámetros")
        with Session(app.state.engine) as db:
            if url is None and body.name is None:
                raise HTTPException(422, "Indica un nombre para el proyecto sin repositorio")
            name = url.rsplit("/", 1)[-1].removesuffix(".git") if url else body.name
            # Serialize name checks and insertion; routes use the exact persisted name.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            if db.scalar(select(Project.id).where(Project.name == name,
                         (Project.repo_url.is_(None) if url else True))) is not None:
                raise HTTPException(409, "Ya existe un proyecto con ese nombre")
            project = Project(name=name, repo_url=url, description=body.description,
                              sync_status="pending" if url else "not_configured")
            db.add(project)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise HTTPException(409, "El repositorio ya está añadido")
            db.refresh(project)
            result = serialize(project)
            if url is not None and not app.state.sync_manager.enqueue(project.id):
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

    @router.patch("/{project_id}")
    def update_project(project_id: int, body: ProjectPatch):
        changes = body.model_dump(exclude_unset=True)
        if "repo_url" in changes:
            try:
                changes["repo_url"] = validate_github_url(changes["repo_url"])
            except ValueError:
                raise HTTPException(422, "Usa una URL HTTPS de github.com sin credenciales ni parámetros")
        manager = app.state.sync_manager
        guard = manager.idle(project_id) if "repo_url" in changes else nullcontext(True)
        with guard as idle, Session(app.state.engine) as db:
            # Match creation's lock: check names and write in the same transaction.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            project = get_project(db, project_id)
            if "name" in changes and changes["name"] != project.name:
                duplicate = db.scalar(select(Project.id).where(
                    Project.name == changes["name"], Project.id != project_id))
                if duplicate is not None:
                    raise HTTPException(409, "Ya existe un proyecto con ese nombre")
            replaced = "repo_url" in changes and changes["repo_url"] != project.repo_url
            if replaced:
                if not idle:
                    raise HTTPException(409, "Sincronización en curso; inténtalo cuando termine")
                if db.scalar(select(Project.id).where(
                        Project.repo_url == changes["repo_url"], Project.id != project_id)) is not None:
                    raise HTTPException(409, "El repositorio ya está añadido")
                # Nothing read from the previous repository may survive the change.
                try:
                    app.state.git_service.remove(project_id)
                except BusyError:
                    raise HTTPException(409, "Repositorio ocupado; inténtalo en unos segundos")
                except GitError:
                    raise HTTPException(500, "No se pudo borrar la copia local del repositorio")
                db.execute(delete(PullRequest).where(PullRequest.project_id == project_id))
                db.execute(delete(PullRequestCache).where(PullRequestCache.project_id == project_id))
                project.default_branch = project.last_synced_at = None
                project.repo_created_at = project.last_commit_at = None
                project.remote_pushed_at = None
                project.sync_status, project.sync_error = "pending", None
            for key, value in changes.items():
                setattr(project, key, value)
            db.commit()
            db.refresh(project)
            result = serialize(project)
        if replaced:
            # A full queue keeps the persisted "pending" state for the worker to pick up.
            manager.enqueue(project_id)
        return result

    @router.delete("/{project_id}", status_code=204)
    def delete_project(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
        try:
            deleted = app.state.sync_manager.delete(project_id)
        except BusyError:
            raise HTTPException(409, "Repositorio ocupado; inténtalo en unos segundos")
        except GitError:
            raise HTTPException(500, "No se pudo borrar la copia local del repositorio")
        if not deleted:
            raise HTTPException(409, "Sincronización en curso; inténtalo cuando termine")

    @router.post("/{project_id}/sync", status_code=202)
    def sync_project(project_id: int):
        with Session(app.state.engine) as db:
            if get_project(db, project_id).repo_url is None:
                raise HTTPException(409, "Este proyecto no tiene repositorio configurado")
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
            if project.repo_url is None:
                raise HTTPException(409, "Este proyecto no tiene repositorio configurado")
            if project.last_synced_at is None:
                if project.sync_status in {"pending", "syncing"}:
                    raise HTTPException(409, "Sincronización en curso")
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
