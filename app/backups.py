"""Server-local logical backups. HTTP exposes metadata, never file contents."""
import hashlib
import json
import threading
import time
import os
import re
import secrets
import stat
from contextlib import contextmanager
from datetime import date, datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models import Goal, GoalOrder, Handoff, HandoffNote, Milestone, MilestoneOrder, Note, Project
from app.handoffs import HandoffDeclared, json_snapshot, serialize_handoff
from app.planning import CompletionCommitSha, MilestoneOrderMode, OrderMode, serialize_goal_order, serialize_milestone_order
from app.git_service import validate_github_url

CONFIRM_SECONDS = 600

MAX_BYTES = 32 * 1024 * 1024
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.json", re.ASCII)
FIELDS = {
    "projects": (Project, ("id", "name", "repo_url", "created_at", "description")),
    "milestones": (Milestone, ("id", "project_id", "version", "description", "target_date", "tag_name")),
    "goals": (Goal, ("id", "project_id", "title", "description", "status", "target_date", "milestone_id", "created_at", "completion_commit_sha")),
    "handoffs": (Handoff, ("id", "project_id", "created_at", "declared", "goal_id", "goal_snapshot")),
    "notes": (Note, ("id", "project_id", "title", "content", "created_at", "updated_at", "link_type", "link_target")),
}


Identifier = Annotated[int, Field(strict=True, ge=1, le=9223372036854775807)]
Label = Annotated[str, Field(min_length=1, max_length=200, pattern=r"\S")]
Short = Annotated[str, Field(min_length=1, max_length=255)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    @field_validator("*", mode="after")
    @classmethod
    def utc_timestamps(cls, value):
        if isinstance(value, datetime):
            return (value.replace(tzinfo=timezone.utc) if value.tzinfo is None
                    else value.astimezone(timezone.utc))
        return value


class BackupGoalOrder(StrictModel):
    mode: OrderMode
    manual_ids: Annotated[list[Identifier], Field(max_length=100000)]


class BackupMilestoneOrder(StrictModel):
    mode: MilestoneOrderMode
    manual_ids: Annotated[list[Identifier], Field(max_length=100000)]


class BackupProject(StrictModel):
    id: Identifier
    name: Label
    repo_url: Annotated[str, Field(max_length=500)] | None
    description: Annotated[str, Field(max_length=20000)] = ""
    created_at: datetime
    goal_order: BackupGoalOrder | None = None
    milestone_order: BackupMilestoneOrder | None = None

    @field_validator("repo_url")
    @classmethod
    def repository(cls, value):
        return validate_github_url(value) if value is not None else None


class BackupMilestone(StrictModel):
    id: Identifier
    project_id: Identifier
    version: Label
    description: Annotated[str, Field(max_length=20000)]
    target_date: date | None
    tag_name: Short | None


class BackupGoal(StrictModel):
    id: Identifier
    project_id: Identifier
    title: Label
    description: Annotated[str, Field(max_length=20000)]
    status: Literal["pending", "in_progress", "done"]
    target_date: date | None
    milestone_id: Identifier | None
    created_at: datetime | None = None
    completion_commit_sha: CompletionCommitSha | None = None


class BackupNote(StrictModel):
    id: Identifier
    project_id: Identifier
    title: Label
    content: Annotated[str, Field(max_length=100000)]
    created_at: datetime
    updated_at: datetime
    link_type: Literal["commit", "branch", "milestone", "goal"] | None
    link_target: Short | None


class BackupHandoffNote(StrictModel):
    note_id: Identifier | None
    snapshot: BackupNote


class BackupHandoff(StrictModel):
    id: Identifier
    project_id: Identifier
    created_at: datetime
    declared: HandoffDeclared
    goal_id: Identifier | None
    goal_snapshot: BackupGoal | None
    relevant_notes: Annotated[list[BackupHandoffNote], Field(max_length=100)]

    @model_validator(mode="after")
    def complete_snapshots(self):
        if self.goal_id is not None and self.goal_snapshot is None:
            raise ValueError("Falta snapshot de tarea")
        ids = [ref.note_id for ref in self.relevant_notes if ref.note_id is not None]
        if len(set(ids)) != len(ids):
            raise ValueError("Notas repetidas")
        return self


class Backup(StrictModel):
    version: Literal[1]
    created_at: datetime
    projects: Annotated[list[BackupProject], Field(max_length=100000)]
    milestones: Annotated[list[BackupMilestone], Field(max_length=100000)]
    goals: Annotated[list[BackupGoal], Field(max_length=100000)]
    notes: Annotated[list[BackupNote], Field(max_length=100000)]
    handoffs: Annotated[list[BackupHandoff], Field(max_length=100000)] = Field(default_factory=list)

    @field_validator("version", mode="before")
    @classmethod
    def strict_version(cls, value):
        if type(value) is not int:
            raise ValueError("Version no válida")
        return value

    @model_validator(mode="after")
    def references(self):
        indexes = {}
        for key in FIELDS:
            rows = getattr(self, key)
            indexes[key] = {row.id: row for row in rows}
            if len(indexes[key]) != len(rows):
                raise ValueError("Identificadores repetidos")
        urls = [p.repo_url.casefold() for p in self.projects if p.repo_url is not None]
        if len(urls) != len(set(urls)):
            raise ValueError("Repositorios repetidos")
        versions = [(m.project_id, m.version) for m in self.milestones]
        if len(versions) != len(set(versions)):
            raise ValueError("Versiones repetidas")
        for key in ("milestones", "goals", "notes", "handoffs"):
            for row in getattr(self, key):
                if row.project_id not in indexes["projects"]:
                    raise ValueError("Proyecto inexistente")
        project_goals = {project.id: set() for project in self.projects}
        for goal in self.goals:
            project_goals[goal.project_id].add(goal.id)
        for project in self.projects:
            order = project.goal_order
            if order is None:
                continue
            if order.mode == "manual":
                if (len(order.manual_ids) != len(set(order.manual_ids))
                        or set(order.manual_ids) != project_goals[project.id]):
                    raise ValueError("Orden manual incompleto, duplicado o ajeno al proyecto")
            elif order.manual_ids:
                raise ValueError("Un orden automático no admite posiciones manuales")
        for project in self.projects:
            order = project.milestone_order
            if order is None:
                continue
            owned = {m.id for m in self.milestones if m.project_id == project.id}
            if order.mode == "manual":
                if len(order.manual_ids) != len(set(order.manual_ids)) or set(order.manual_ids) != owned:
                    raise ValueError("Orden de hitos incompleto, duplicado o ajeno al proyecto")
            elif order.manual_ids:
                raise ValueError("Un orden automático no admite posiciones manuales")
        for goal in self.goals:
            if goal.milestone_id is not None:
                milestone = indexes["milestones"].get(goal.milestone_id)
                if milestone is None or milestone.project_id != goal.project_id:
                    raise ValueError("Hito ajeno o inexistente")
        for note in self.notes:
            if (note.link_type is None) != (note.link_target is None):
                raise ValueError("Enlace incompleto")
            if note.link_type == "commit" and not re.fullmatch(r"[0-9a-f]{40}", note.link_target):
                raise ValueError("Commit no válido")
            if note.link_type in {"goal", "milestone"}:
                if not re.fullmatch(r"[1-9][0-9]{0,18}", note.link_target):
                    raise ValueError("Referencia no válida")
                rows = indexes["goals" if note.link_type == "goal" else "milestones"]
                target = rows.get(int(note.link_target))
                if target is not None and target.project_id != note.project_id:
                    raise ValueError("Enlace a otro proyecto")
        for handoff in self.handoffs:
            if handoff.goal_id is not None:
                goal = indexes["goals"].get(handoff.goal_id)
                if goal is None or goal.project_id != handoff.project_id:
                    raise ValueError("Tarea del relevo ajena o inexistente")
            for reference in handoff.relevant_notes:
                if reference.note_id is not None:
                    note = indexes["notes"].get(reference.note_id)
                    if note is None or note.project_id != handoff.project_id:
                        raise ValueError("Nota del relevo ajena o inexistente")
        return self


class PreviewBody(StrictModel):
    name: Annotated[str, Field(min_length=1, max_length=125)]


class ImportBody(StrictModel):
    confirmation_id: Annotated[str, Field(min_length=1, max_length=100)]


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Clave repetida")
        result[key] = value
    return result


def read_backup(directory, name):
    valid_name(name)
    with directory_fd(directory) as fd:
        try:
            source = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
            with os.fdopen(source, "rb") as stream:
                safe_info(os.fstat(stream.fileno()))
                raw = stream.read(MAX_BYTES + 1)
                safe_info(os.fstat(stream.fileno()))
        except OSError:
            raise HTTPException(422, "No se pudo leer la copia indicada") from None
    if len(raw) > MAX_BYTES:
        raise HTTPException(422, "La copia supera el límite de 32 MiB")
    try:
        json.loads(raw, object_pairs_hook=unique_object)
        backup = Backup.model_validate_json(raw)
    except (ValueError, ValidationError, RecursionError):
        raise HTTPException(422, "Formato de copia no válido") from None
    return backup, hashlib.sha256(raw).hexdigest()


def selection(db, backup):
    rows = list(db.scalars(select(Project)))
    existing = {validate_github_url(p.repo_url).casefold() for p in rows if p.repo_url is not None}
    names = {p.name for p in rows}
    idea_names = {p.name for p in rows if p.repo_url is None}
    # No URL means no repository identity: use the persisted route name. Skip
    # a whole conflicting project, never merge children into an unrelated idea.
    ids = set()
    for project in backup.projects:
        if project.repo_url is None:
            duplicate = project.name in names
        else:
            duplicate = project.repo_url.casefold() in existing or project.name in idea_names
        if not duplicate:
            ids.add(project.id)
            names.add(project.name)
            if project.repo_url is None:
                idea_names.add(project.name)
    counts = {key: len(getattr(backup, key)) for key in FIELDS}
    to_add = {key: sum((row.id if key == "projects" else row.project_id) in ids
                       for row in getattr(backup, key)) for key in FIELDS}
    return ids, counts, to_add


def valid_name(name):
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise HTTPException(422, "Nombre de copia no válido")
    return name


@contextmanager
def directory_fd(directory):
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            yield fd
        finally:
            os.close(fd)
    except OSError:
        raise HTTPException(503, "No se pudo acceder al directorio de copias del servidor") from None


def metadata(name, info):
    return {"name": name, "size": info.st_size,
            "created_at": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat()}


def safe_info(info):
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_BYTES:
        raise HTTPException(422, "Archivo de copia no válido o demasiado grande")


def json_value(value):
    if isinstance(value, datetime) and value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


def backups_router(app, require_auth, directory):
    router = APIRouter(prefix="/api/backups", dependencies=[Depends(require_auth)])

    @router.get("")
    def list_files():
        files = []
        with directory_fd(directory) as fd:
            for name in sorted(os.listdir(fd)):
                if not NAME.fullmatch(name):
                    continue
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    safe_info(info)
                except (OSError, HTTPException):
                    continue
                files.append(metadata(name, info))
        return {"files": files}

    @router.post("/export", status_code=201)
    def export():
        with Session(app.state.engine) as db:
            # Explicit BEGIN makes all four SELECTs share a SQLite read snapshot.
            db.execute(text("BEGIN"))
            data = {"version": 1, "created_at": datetime.now(timezone.utc).isoformat()}
            for key, (model, fields) in FIELDS.items():
                data[key] = [{field: getattr(row, field) for field in fields}
                             for row in db.scalars(select(model).order_by(model.id))]
            data["handoffs"] = [
                {key: value for key, value in serialize_handoff(db, row).items()
                 if key != "verification"}
                for row in db.scalars(select(Handoff).order_by(Handoff.id))]
            for project in data["projects"]:
                order = serialize_goal_order(db, project["id"])
                project["goal_order"] = {
                    "mode": order["mode"],
                    "manual_ids": order["goal_ids"] if order["mode"] == "manual" else [],
                }
                order = serialize_milestone_order(db, project["id"])
                project["milestone_order"] = {
                    "mode": order["mode"],
                    "manual_ids": order["milestone_ids"] if order["mode"] == "manual" else [],
                }
            raw = json.dumps(data, default=json_value, ensure_ascii=False).encode("utf-8")
        if len(raw) > MAX_BYTES:
            raise HTTPException(422, "La copia supera el límite de 32 MiB")
        name = f"backup-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{secrets.token_hex(12)}.json"
        temporary = f".backup-{secrets.token_hex(16)}.tmp"
        with directory_fd(directory) as fd:
            try:
                output = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                 0o600, dir_fd=fd)
                with os.fdopen(output, "wb") as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
                # link is atomic and refuses to replace an existing destination.
                os.link(temporary, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
                os.unlink(temporary, dir_fd=fd)
                os.fsync(fd)
                return metadata(name, os.stat(name, dir_fd=fd, follow_symlinks=False))
            finally:
                try:
                    os.unlink(temporary, dir_fd=fd)
                except FileNotFoundError:
                    pass

    lock = threading.Lock()
    previews = {}

    @router.post("/preview")
    def preview(body: PreviewBody):
        backup, digest = read_backup(directory, body.name)
        with Session(app.state.engine) as db:
            ids, counts, to_add = selection(db, backup)
        with lock:
            now = time.monotonic()
            for token in list(previews):
                if previews[token][0] <= now:
                    del previews[token]
            if len(previews) >= 32:
                del previews[next(iter(previews))]
            confirmation_id = secrets.token_urlsafe(32)
            previews[confirmation_id] = (now + CONFIRM_SECONDS, body.name, digest)
        return {"confirmation_id": confirmation_id, "name": body.name, "counts": counts,
                "to_add": to_add, "skipped_projects": len(backup.projects) - len(ids)}

    @router.post("/import")
    def import_backup(body: ImportBody):
        with lock:
            confirmed = previews.pop(body.confirmation_id, None)
        if confirmed is None or confirmed[0] <= time.monotonic():
            raise HTTPException(409, "Confirmación caducada o utilizada; vuelve a analizar la copia")
        backup, digest = read_backup(directory, confirmed[1])
        if digest != confirmed[2]:
            raise HTTPException(409, "La copia ha cambiado; vuelve a analizarla")
        inserted = []
        try:
            with Session(app.state.engine) as db:
                # Serialize duplicate detection and writes across all SQLite connections.
                db.execute(text("BEGIN IMMEDIATE"))
                ids, _, created = selection(db, backup)
                projects, milestones, goals, notes = {}, {}, {}, {}
                for source in backup.projects:
                    if source.id not in ids:
                        continue
                    row = Project(**source.model_dump(exclude={"id", "goal_order", "milestone_order"}),
                                  sync_status="pending" if source.repo_url else "not_configured")
                    db.add(row)
                    db.flush()
                    projects[source.id] = row.id
                    if source.repo_url is not None:
                        inserted.append(row.id)
                for source in backup.milestones:
                    if source.project_id not in ids:
                        continue
                    row = Milestone(**source.model_dump(exclude={"id", "project_id"}),
                                    project_id=projects[source.project_id])
                    db.add(row)
                    db.flush()
                    milestones[source.id] = row.id
                for source in backup.goals:
                    if source.project_id not in ids:
                        continue
                    row = Goal(**source.model_dump(exclude={"id", "project_id", "milestone_id"}),
                               project_id=projects[source.project_id],
                               milestone_id=milestones.get(source.milestone_id))
                    db.add(row)
                    db.flush()
                    goals[source.id] = row.id
                for source in backup.projects:
                    if source.id not in ids or source.goal_order is None:
                        continue
                    order = source.goal_order
                    db.add(GoalOrder(project_id=projects[source.id], mode=order.mode,
                                     manual_ids=[goals[id] for id in order.manual_ids], revision=0))
                for source in backup.projects:
                    if source.id not in ids or source.milestone_order is None:
                        continue
                    order = source.milestone_order
                    db.add(MilestoneOrder(project_id=projects[source.id], mode=order.mode,
                                          manual_ids=[milestones[id] for id in order.manual_ids], revision=0))
                for source in backup.notes:
                    if source.project_id not in ids:
                        continue
                    values = source.model_dump(exclude={"id", "project_id"})
                    if source.link_type in {"milestone", "goal"}:
                        mapping = milestones if source.link_type == "milestone" else goals
                        target = mapping.get(int(source.link_target))
                        # Deleted logical targets cannot attach to unrelated destination IDs.
                        values["link_type"] = source.link_type if target is not None else None
                        values["link_target"] = str(target) if target is not None else None
                    row = Note(**values, project_id=projects[source.project_id])
                    db.add(row)
                    db.flush()
                    notes[source.id] = row.id
                # Preserve tie-breaking source order even for unordered imported JSON.
                for source in sorted(backup.handoffs, key=lambda row: row.id):
                    if source.project_id not in ids:
                        continue
                    row = Handoff(project_id=projects[source.project_id],
                                  created_at=source.created_at,
                                  declared=source.declared.model_dump(),
                                  goal_id=goals.get(source.goal_id),
                                  goal_snapshot=json_snapshot(source.goal_snapshot.model_dump())
                                  if source.goal_snapshot else None)
                    db.add(row)
                    db.flush()
                    for position, ref in enumerate(source.relevant_notes):
                        db.add(HandoffNote(handoff_id=row.id, position=position,
                                           note_id=notes.get(ref.note_id),
                                           snapshot=json_snapshot(ref.snapshot.model_dump())))
                db.commit()
        except SQLAlchemyError:
            raise HTTPException(409, "No se pudo importar la copia; no se aplicaron cambios") from None
        # enqueue() leaves overflow persisted as pending; workers refill it automatically.
        for project_id in inserted:
            app.state.sync_manager.enqueue(project_id)
        return {"created": created, "skipped_projects": len(backup.projects) - len(ids)}

    return router
