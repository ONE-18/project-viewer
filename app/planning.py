"""Authenticated project planning; metadata is independent of repository availability."""
from datetime import date, datetime, timezone
import re
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StrictInt
from sqlalchemy import case, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.git_service import BusyError, GitError
from app.models import Goal, GoalOrder, Milestone, MilestoneOrder, Project


def strict_date(value):
    if value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Usa una fecha YYYY-MM-DD")
    return date.fromisoformat(value)


def trim_label(value):
    return value.strip() if isinstance(value, str) else value


CompletionCommitSha = Annotated[str, Field(strict=True, min_length=40, max_length=40, pattern=r"^[0-9a-f]{40}$")]

PlanningDate = Annotated[date | None, BeforeValidator(strict_date)]
PlanningLabel = Annotated[str, BeforeValidator(trim_label), Field(min_length=1, max_length=200)]


class GoalCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: PlanningLabel
    description: str = Field(default="", max_length=20000)
    status: Literal["pending", "in_progress", "done"] = "pending"
    target_date: PlanningDate = None
    milestone_id: StrictInt | None = None
    completion_commit_sha: CompletionCommitSha | None = None


class GoalPatch(GoalCreate):
    title: PlanningLabel = ""


class MilestoneCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: PlanningLabel
    description: str = Field(default="", max_length=20000)
    target_date: PlanningDate = None
    tag_name: str | None = Field(default=None, min_length=1, max_length=255)


class MilestonePatch(MilestoneCreate):
    version: PlanningLabel = ""



OrderMode = Literal["created_desc", "created_asc", "title_asc", "title_desc", "manual"]


class GoalOrderPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: OrderMode
    revision: Annotated[StrictInt, Field(ge=0)]
    goal_ids: list[StrictInt] | None = None


MilestoneOrderMode = Literal["created_asc", "date_asc", "date_desc", "version_asc", "version_desc", "manual"]


class MilestoneOrderPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: MilestoneOrderMode
    revision: Annotated[StrictInt, Field(ge=0)]
    milestone_ids: list[StrictInt] | None = None


def version_key(version):
    # Numbers compare by value, so v2 goes before v10.
    return [(0, int(part), "") if part.isdecimal() else (1, 0, part)
            for part in re.split(r"([0-9]+)", version.casefold()) if part]


def ordered_milestone_ids(milestones, mode, manual_ids=()):
    ordered = sorted(milestones, key=lambda m: m.id)
    if mode == "manual":
        ranks = {id: i for i, id in enumerate(manual_ids)}
        ordered.sort(key=lambda m: ranks.get(m.id, len(ranks)))
    elif mode.startswith("version"):
        ordered.sort(key=lambda m: version_key(m.version), reverse=mode == "version_desc")
    elif mode.startswith("date"):
        # Milestones without a target date stay last in either direction.
        ordered.sort(key=lambda m: m.target_date or date.min, reverse=mode == "date_desc")
        ordered.sort(key=lambda m: m.target_date is None)
    return [m.id for m in ordered]


def serialize_milestone_order(db, project_id):
    order = db.get(MilestoneOrder, project_id)
    mode = order.mode if order else "created_asc"
    milestones = db.scalars(select(Milestone).where(Milestone.project_id == project_id)).all()
    return {"mode": mode, "revision": order.revision if order else 0,
            "milestone_ids": ordered_milestone_ids(milestones, mode, order.manual_ids if order else ())}


def ordered_goal_ids(goals, mode, manual_ids=()):
    if mode == "manual":
        ranks = {id: i for i, id in enumerate(manual_ids)}
        ordered = sorted(goals, key=lambda g: (ranks.get(g.id, len(ranks)), g.id))
    elif mode.startswith("title"):
        ordered = sorted(goals, key=lambda g: (g.title.casefold(), g.id),
                         reverse=mode == "title_desc")
    else:
        # Unknown historical dates stay last in either direction, never backfilled.
        known = [g for g in goals if g.created_at is not None]
        unknown = [g for g in goals if g.created_at is None]
        ordered = sorted(known, key=lambda g: (g.created_at, g.id),
                         reverse=mode == "created_desc")
        ordered += sorted(unknown, key=lambda g: g.id, reverse=mode == "created_desc")
    priority = {"in_progress": 0, "pending": 1, "done": 2}
    return [g.id for g in sorted(ordered, key=lambda g: priority[g.status])]


def serialize_goal_order(db, project_id):
    order = db.get(GoalOrder, project_id)
    mode = order.mode if order else "created_desc"
    goals = db.scalars(select(Goal).where(Goal.project_id == project_id)).all()
    return {"mode": mode, "revision": order.revision if order else 0,
            "goal_ids": ordered_goal_ids(goals, mode, order.manual_ids if order else ())}

def serialize_goal(goal):
    created = goal.created_at
    if created is not None:
        created = (created.replace(tzinfo=timezone.utc) if created.tzinfo is None
                   else created.astimezone(timezone.utc))
    return {**{key: getattr(goal, key) for key in (
        "id", "project_id", "title", "description", "status", "target_date", "milestone_id", "completion_commit_sha"
    )}, "created_at": created}


def serialize_milestone(db, milestone):
    total, completed = db.execute(select(
        func.count(Goal.id), func.sum(case((Goal.status == "done", 1), else_=0))
    ).where(Goal.project_id == milestone.project_id, Goal.milestone_id == milestone.id)).one()
    completed = completed or 0
    return {**{key: getattr(milestone, key) for key in (
        "id", "project_id", "version", "description", "target_date", "tag_name"
    )}, "total_goals": total, "completed_goals": completed,
        "progress": completed * 100 / total if total else 0}


def planning_router(app, require_auth):
    router = APIRouter(prefix="/api/projects/{project_id}", dependencies=[Depends(require_auth)])

    def get_project(db, project_id):
        project = db.get(Project, project_id)
        if project is None:
            raise HTTPException(404, "Proyecto no encontrado")
        return project

    def get_goal(db, project_id, goal_id):
        get_project(db, project_id)
        goal = db.scalar(select(Goal).where(Goal.id == goal_id, Goal.project_id == project_id))
        if goal is None:
            raise HTTPException(404, "Tarea no encontrada")
        return goal

    def commit(db):
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "La versión ya existe en este proyecto") from None

    def read_tags(db, project_id):
        project = get_project(db, project_id)
        if project.repo_url is None:
            return []
        if project.sync_status in {"pending", "syncing"}:
            raise HTTPException(409, "Sincronización en curso")
        if project.last_synced_at is None:
            raise HTTPException(409, "Primero sincroniza el repositorio")
        try:
            return app.state.git_service.graph(project_id, limit=1)["tags"]
        except BusyError:
            raise HTTPException(409, "Repositorio ocupado; inténtalo en unos segundos") from None
        except GitError:
            raise HTTPException(404, "No se pudieron leer las etiquetas del repositorio") from None

    def validate_tag(db, project_id, tag_name):
        if tag_name is not None and not any(
            tag["name"] == tag_name for tag in read_tags(db, project_id)
        ):
            raise HTTPException(422, "La etiqueta no existe en el repositorio")

    @router.get("/tags")
    def list_tags(project_id: int):
        with Session(app.state.engine) as db:
            return read_tags(db, project_id)


    @router.get("/goal-order")
    def read_goal_order(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            return serialize_goal_order(db, project_id)

    @router.put("/goal-order")
    def write_goal_order(project_id: int, body: GoalOrderPut):
        with Session(app.state.engine) as db:
            # Serialize SQLite writers before checking the revision: no lost updates.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            get_project(db, project_id)
            state = serialize_goal_order(db, project_id)
            if body.revision != state["revision"]:
                raise HTTPException(409, "El orden ha cambiado. Recarga antes de reintentar.")
            if body.goal_ids is not None:
                if body.mode != "manual":
                    raise HTTPException(422, "La disposición solo se admite en modo Manual")
                if (len(body.goal_ids) != len(state["goal_ids"])
                        or set(body.goal_ids) != set(state["goal_ids"])):
                    raise HTTPException(409, "Incluye todas las tareas del proyecto, sin duplicados. Recarga antes de reintentar.")
            order = db.get(GoalOrder, project_id)
            if order is None:
                order = GoalOrder(project_id=project_id)
                db.add(order)
            order.manual_ids = (body.goal_ids if body.goal_ids is not None else state["goal_ids"]) if body.mode == "manual" else []
            order.mode = body.mode
            order.revision = state["revision"] + 1
            db.commit()
            return serialize_goal_order(db, project_id)

    @router.get("/milestone-order")
    def read_milestone_order(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            return serialize_milestone_order(db, project_id)

    @router.put("/milestone-order")
    def write_milestone_order(project_id: int, body: MilestoneOrderPut):
        with Session(app.state.engine) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            get_project(db, project_id)
            state = serialize_milestone_order(db, project_id)
            if body.revision != state["revision"]:
                raise HTTPException(409, "El orden ha cambiado. Recarga antes de reintentar.")
            if body.milestone_ids is not None:
                if body.mode != "manual":
                    raise HTTPException(422, "La disposición solo se admite en modo Manual")
                if (len(body.milestone_ids) != len(state["milestone_ids"])
                        or set(body.milestone_ids) != set(state["milestone_ids"])):
                    raise HTTPException(409, "Incluye todos los hitos del proyecto, sin duplicados. Recarga antes de reintentar.")
            order = db.get(MilestoneOrder, project_id)
            if order is None:
                order = MilestoneOrder(project_id=project_id)
                db.add(order)
            order.manual_ids = (body.milestone_ids if body.milestone_ids is not None else state["milestone_ids"]) if body.mode == "manual" else []
            order.mode = body.mode
            order.revision = state["revision"] + 1
            db.commit()
            return serialize_milestone_order(db, project_id)

    @router.get("/goals")
    def list_goals(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            return [serialize_goal(goal) for goal in db.scalars(
                select(Goal).where(Goal.project_id == project_id).order_by(Goal.id))]

    @router.post("/goals", status_code=201)
    def create_goal(project_id: int, body: GoalCreate):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            if body.milestone_id is not None:
                get_milestone(db, project_id, body.milestone_id)
            if body.completion_commit_sha is not None and body.status != "done":
                raise HTTPException(422, "El commit final solo se puede asignar a tareas completadas")
            goal = Goal(project_id=project_id, created_at=datetime.now(timezone.utc),
                        **body.model_dump())
            db.add(goal)
            db.commit()
            return serialize_goal(goal)

    @router.patch("/goals/{goal_id}")
    def update_goal(project_id: int, goal_id: int, body: GoalPatch):
        with Session(app.state.engine) as db:
            goal = get_goal(db, project_id, goal_id)
            if body.milestone_id is not None:
                get_milestone(db, project_id, body.milestone_id)
            changes = body.model_dump(exclude_unset=True)
            if changes.get("completion_commit_sha") is not None and changes.get("status", goal.status) != "done":
                raise HTTPException(422, "El commit final solo se puede asignar a tareas completadas")
            for key, value in changes.items():
                setattr(goal, key, value)
            db.commit()
            return serialize_goal(goal)

    @router.delete("/goals/{goal_id}", status_code=204)
    def delete_goal(project_id: int, goal_id: int):
        with Session(app.state.engine) as db:
            # Keep deletion and order cleanup atomic with concurrent order writers.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            db.delete(get_goal(db, project_id, goal_id))
            order = db.get(GoalOrder, project_id)
            if order is not None:
                order.manual_ids = [id for id in order.manual_ids if id != goal_id]
                order.revision += 1
            db.commit()
        return Response(status_code=204)

    def get_milestone(db, project_id, milestone_id):
        get_project(db, project_id)
        milestone = db.scalar(select(Milestone).where(
            Milestone.id == milestone_id, Milestone.project_id == project_id))
        if milestone is None:
            raise HTTPException(404, "Hito no encontrado")
        return milestone

    @router.get("/milestones")
    def list_milestones(project_id: int):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            return [serialize_milestone(db, milestone) for milestone in db.scalars(
                select(Milestone).where(Milestone.project_id == project_id).order_by(Milestone.id))]

    @router.post("/milestones", status_code=201)
    def create_milestone(project_id: int, body: MilestoneCreate):
        with Session(app.state.engine) as db:
            get_project(db, project_id)
            validate_tag(db, project_id, body.tag_name)
            milestone = Milestone(project_id=project_id, **body.model_dump())
            db.add(milestone)
            commit(db)
            return serialize_milestone(db, milestone)

    @router.patch("/milestones/{milestone_id}")
    def update_milestone(project_id: int, milestone_id: int, body: MilestonePatch):
        with Session(app.state.engine) as db:
            milestone = get_milestone(db, project_id, milestone_id)
            validate_tag(db, project_id, body.tag_name)
            for key, value in body.model_dump(exclude_unset=True).items():
                setattr(milestone, key, value)
            commit(db)
            return serialize_milestone(db, milestone)

    @router.delete("/milestones/{milestone_id}", status_code=204)
    def delete_milestone(project_id: int, milestone_id: int):
        with Session(app.state.engine) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            milestone = get_milestone(db, project_id, milestone_id)
            order = db.get(MilestoneOrder, project_id)
            if order is not None:
                order.manual_ids = [id for id in order.manual_ids if id != milestone_id]
                order.revision += 1
            db.execute(update(Goal).where(Goal.project_id == project_id,
                                          Goal.milestone_id == milestone_id)
                       .values(milestone_id=None))
            db.delete(milestone)
            db.commit()
        return Response(status_code=204)

    return router
