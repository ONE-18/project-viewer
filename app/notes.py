"""Local Markdown notes. Content is returned as text, never rendered as HTML here."""
from datetime import datetime, timezone
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Goal, Milestone, Note, Project
from app.git_service import BusyError, GitError
from app.planning import PlanningLabel


class NoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: PlanningLabel
    content: str = Field(default="", max_length=100000)
    link_type: Literal["commit", "branch", "milestone", "goal"] | None = None
    link_target: str | None = Field(default=None, min_length=1, max_length=255)


class NotePatch(NoteCreate):
    title: PlanningLabel = ""


def serialize(note):
    return {**{key: getattr(note, key) for key in (
        "id", "project_id", "title", "content", "link_type", "link_target"
    )}, "created_at": note.created_at.replace(tzinfo=timezone.utc),
        "updated_at": note.updated_at.replace(tzinfo=timezone.utc)}


def notes_router(app, require_auth):
    router = APIRouter(prefix="/api/projects/{project_id}/notes", dependencies=[Depends(require_auth)])

    def project_exists(db, project_id):
        if db.get(Project, project_id) is None:
            raise HTTPException(404, "Proyecto no encontrado")

    def get_note(db, project_id, note_id):
        project_exists(db, project_id)
        note = db.scalar(select(Note).where(Note.id == note_id, Note.project_id == project_id))
        if note is None:
            raise HTTPException(404, "Nota no encontrada")
        return note

    def validate_link(db, project_id, kind, target):
        if kind is None and target is None:
            return
        if kind is None or target is None:
            raise HTTPException(422, "Indica tipo y referencia del enlace")
        if kind in {"milestone", "goal"}:
            model = Milestone if kind == "milestone" else Goal
            label = "Hito" if kind == "milestone" else "Tarea"
            if not re.fullmatch(r"[1-9][0-9]{0,18}", target):
                raise HTTPException(422, f"Identificador de {label.lower()} no válido")
            if db.scalar(select(model.id).where(
                model.id == int(target), model.project_id == project_id
            )) is None:
                raise HTTPException(
                    404, "Hito no encontrado" if kind == "milestone" else "Tarea no encontrada"
                )
            return
        if kind == "commit" and not re.fullmatch(r"[0-9a-f]{40}", target):
            raise HTTPException(422, "Usa el SHA completo de 40 caracteres")
        project = db.get(Project, project_id)
        if project.sync_status in {"pending", "syncing"} or project.last_synced_at is None:
            raise HTTPException(409, "Sincroniza el repositorio para vincular una referencia Git")
        try:
            if kind == "commit":
                app.state.git_service.detail(project_id, target)
            elif target not in app.state.git_service.graph(project_id, limit=1)["branches"]:
                raise HTTPException(422, "La rama no existe")
        except BusyError:
            raise HTTPException(409, "Repositorio ocupado") from None
        except (GitError, ValueError):
            raise HTTPException(422, "La referencia Git no existe o no es válida") from None

    @router.get("")
    def list_notes(project_id: int):
        with Session(app.state.engine) as db:
            project_exists(db, project_id)
            return [serialize(n) for n in db.scalars(select(Note).where(
                Note.project_id == project_id).order_by(Note.updated_at.desc(), Note.id.desc()))]

    @router.post("", status_code=201)
    def create_note(project_id: int, body: NoteCreate):
        with Session(app.state.engine) as db:
            project_exists(db, project_id)
            validate_link(db, project_id, body.link_type, body.link_target)
            note = Note(project_id=project_id, **body.model_dump())
            db.add(note)
            db.commit()
            return serialize(note)

    @router.patch("/{note_id}")
    def update_note(project_id: int, note_id: int, body: NotePatch):
        with Session(app.state.engine) as db:
            note = get_note(db, project_id, note_id)
            changes = body.model_dump(exclude_unset=True)
            if "link_type" in changes and changes["link_type"] is None and "link_target" not in changes:
                changes["link_target"] = None
            kind = changes.get("link_type", note.link_type)
            target = changes.get("link_target", note.link_target)
            if (kind, target) != (note.link_type, note.link_target):
                validate_link(db, project_id, kind, target)
            for key, value in changes.items():
                setattr(note, key, value)
            note.updated_at = datetime.now(timezone.utc)
            db.commit()
            return serialize(note)

    @router.delete("/{note_id}", status_code=204)
    def delete_note(project_id: int, note_id: int):
        with Session(app.state.engine) as db:
            db.delete(get_note(db, project_id, note_id))
            db.commit()
        return Response(status_code=204)

    return router
