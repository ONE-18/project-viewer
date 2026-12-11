"""Append-only handoff records. All supplied content is declared, never Git-verified."""
from datetime import timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import Goal, Handoff, HandoffNote, Note, Project
from app.notes import serialize as serialize_note
from app.planning import PlanningLabel, serialize_goal

Identifier = Annotated[int, Field(strict=True, ge=1, le=9223372036854775807)]
DeclaredText = Annotated[str, Field(strict=True, min_length=1, max_length=20000, pattern=r"\S")]


class CodeState(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    repository: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    branch: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    sha: Annotated[str, Field(pattern=r"^[0-9a-f]{40}$")] | None = None
    environment: Annotated[str, Field(min_length=1, max_length=2000)] | None = None
    availability: Literal["unknown", "not_applicable", "uncommitted", "local_only", "remote"] = "unknown"


class HandoffDeclared(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    author_declared: PlanningLabel
    scope: DeclaredText
    state: DeclaredText = "Desconocido"
    decisions: DeclaredText = "Desconocido"
    blockers: DeclaredText = "Desconocido"
    pending: DeclaredText = "Desconocido"
    next_step: DeclaredText
    tests: DeclaredText = "Desconocido"
    evidence: DeclaredText = "Desconocido"
    unverified: DeclaredText = "Desconocido"
    code: CodeState = Field(default_factory=CodeState)


class HandoffCreate(HandoffDeclared):
    goal_id: Identifier | None = None
    relevant_note_ids: Annotated[list[Identifier], Field(max_length=100)] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_notes(self):
        if len(set(self.relevant_note_ids)) != len(self.relevant_note_ids):
            raise ValueError("Referencias de notas repetidas")
        return self


def json_snapshot(value):
    # Snapshots retain origin IDs/content and are not live links after import/deletion.
    return {key: item.isoformat() if hasattr(item, "isoformat") else item
            for key, item in value.items()}


def serialize_handoff(db, row):
    return {"id": row.id, "project_id": row.project_id,
            "created_at": row.created_at.replace(tzinfo=timezone.utc),
            "verification": "server_record_only", "declared": row.declared,
            "goal_id": row.goal_id, "goal_snapshot": row.goal_snapshot,
            "relevant_notes": [{"note_id": ref.note_id, "snapshot": ref.snapshot}
                               for ref in db.scalars(select(HandoffNote).where(
                                   HandoffNote.handoff_id == row.id).order_by(HandoffNote.position))]}


def handoffs_router(app, require_auth):
    router = APIRouter(prefix="/api/projects/{project_id}/handoffs", dependencies=[Depends(require_auth)])

    def project_exists(db, project_id):
        if db.get(Project, project_id) is None:
            raise HTTPException(404, "Proyecto no encontrado")

    def records(project_id):
        return select(Handoff).where(Handoff.project_id == project_id).order_by(
            Handoff.created_at.desc(), Handoff.id.desc())

    @router.get("")
    def history(project_id: int):
        with Session(app.state.engine) as db:
            project_exists(db, project_id)
            return [serialize_handoff(db, row) for row in db.scalars(records(project_id))]

    @router.get("/latest")
    def latest(project_id: int):
        with Session(app.state.engine) as db:
            project_exists(db, project_id)
            row = db.scalar(records(project_id).limit(1))
            return serialize_handoff(db, row) if row else None

    @router.get("/{handoff_id}")
    def detail(project_id: int, handoff_id: int):
        with Session(app.state.engine) as db:
            project_exists(db, project_id)
            row = db.scalar(select(Handoff).where(
                Handoff.project_id == project_id, Handoff.id == handoff_id))
            if row is None:
                raise HTTPException(404, "Relevo no encontrado")
            return serialize_handoff(db, row)

    @router.post("", status_code=201)
    def create(project_id: int, body: HandoffCreate):
        with Session(app.state.engine) as db:
            # Keep validation, snapshots and references in one serialized transaction.
            db.execute(text("BEGIN IMMEDIATE"))
            project_exists(db, project_id)
            goal = db.get(Goal, body.goal_id) if body.goal_id is not None else None
            if body.goal_id is not None and (goal is None or goal.project_id != project_id):
                raise HTTPException(404, "Objetivo no encontrado")
            notes = [db.get(Note, id) for id in body.relevant_note_ids]
            if any(note is None or note.project_id != project_id for note in notes):
                raise HTTPException(404, "Nota no encontrada")
            row = Handoff(project_id=project_id, goal_id=body.goal_id,
                          goal_snapshot=json_snapshot(serialize_goal(goal)) if goal else None,
                          declared=body.model_dump(exclude={"goal_id", "relevant_note_ids"}))
            db.add(row)
            db.flush()
            for position, note in enumerate(notes):
                db.add(HandoffNote(handoff_id=row.id, position=position, note_id=note.id,
                                   snapshot=json_snapshot(serialize_note(note))))
            db.commit()
            return serialize_handoff(db, row)

    return router
