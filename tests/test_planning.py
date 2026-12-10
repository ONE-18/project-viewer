"""Planning router contract, using migrated SQLite and no network access."""
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timezone

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Project


@pytest.fixture
def planning(tmp_path):
    @contextmanager
    def open_client():
        from app.planning import planning_router

        engine = create_engine(f"sqlite:///{tmp_path / 'planning.sqlite3'}",
                               connect_args={"check_same_thread": False})
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        with Session(engine) as db:
            if db.get(Project, 1) is None:
                db.add_all([Project(id=i, name=f"repo{i}",
                                    repo_url=f"https://github.com/test/repo{i}.git")
                            for i in (1, 2)])
                db.commit()
        app = FastAPI()
        app.state.engine = engine

        class NoGit:
            def graph(self, *_args, **_kwargs):
                raise AssertionError("Metadata must not require Git")

        app.state.git_service = NoGit()

        def require_auth(request: Request):
            if request.headers.get("authorization") != "test-session":
                raise HTTPException(401, "Inicia sesión")

        app.include_router(planning_router(app, require_auth))
        try:
            with TestClient(app, headers={"authorization": "test-session"}) as client:
                yield client, app
        finally:
            engine.dispose()

    return open_client


def test_new_goal_has_server_utc_creation_timestamp(planning):
    with planning() as (client, _app):
        before = datetime.now(timezone.utc)
        response = client.post("/api/projects/1/goals", json={"title": "Dated goal"})
        after = datetime.now(timezone.utc)
        assert response.status_code == 201
        created = response.json()["created_at"]
        assert created.endswith("+00:00")
        assert before <= datetime.fromisoformat(created) <= after
        assert client.get("/api/projects/1/goals").json()[0]["created_at"] == created


@pytest.mark.parametrize("value", [None, "2020-01-02T03:04:05+00:00"])
def test_goal_creation_timestamp_is_read_only_and_unchanged(planning, value):
    with planning() as (client, app):
        base = "/api/projects/1/goals"
        assert client.post(base, json={"title": "Spoofed", "created_at": value}).status_code == 422
        assert client.get(base).json() == []
        goal = client.post(base, json={"title": "Original"}).json()
        url = f"{base}/{goal['id']}"
        assert client.patch(url, json={"title": "Spoofed", "created_at": value}).status_code == 422
        assert client.get(base).json() == [goal]
        for change in ({"title": "Edited", "description": "Details"},
                       {"status": "in_progress"}, {"status": "done"}):
            response = client.patch(url, json=change)
            assert response.status_code == 200
            assert response.json()["created_at"] == goal["created_at"]
        with Session(app.state.engine) as db:
            from app.models import Goal
            db.add(Goal(project_id=1, title="Undated legacy goal"))
            db.commit()
        legacy = client.get(base).json()[1]
        assert legacy["created_at"] is None
        response = client.patch(f"{base}/{legacy['id']}", json={"status": "done", "title": "Edited legacy"})
        assert response.status_code == 200
        assert response.json()["created_at"] is None
    with planning() as (client, _app):
        assert [row["created_at"] for row in client.get(base).json()] == [goal["created_at"], None]


def test_goal_crud_defaults_and_persistence(planning):
    with planning() as (client, _app):
        base = "/api/projects/1/goals"
        assert client.get(base).json() == []
        response = client.post(base, json={"title": "  Primera meta  "})
        assert response.status_code == 201
        goal = response.json()
        assert goal == {"id": 1, "project_id": 1, "title": "Primera meta",
                        "description": "", "status": "pending", "target_date": None,
                        "milestone_id": None, "created_at": goal["created_at"]}
        assert client.get(base).json() == [goal]
        response = client.patch(base + "/1", json={"status": "in_progress",
                                                     "description": "Detalle",
                                                     "target_date": "2028-02-29"})
        assert response.status_code == 200
        assert response.json() == {**goal, "status": "in_progress", "description": "Detalle",
                                   "target_date": "2028-02-29"}
    with planning() as (client, _app):
        assert client.get(base).json()[0]["description"] == "Detalle"
        assert client.patch(base + "/1", json={"target_date": None}).json()["target_date"] is None
        response = client.delete(base + "/1")
        assert response.status_code == 204
        assert response.content == b""
        assert client.get(base).json() == []
        assert client.delete(base + "/1").status_code == 404


def test_milestone_crud_progress_links_and_delete(planning):
    with planning() as (client, _app):
        base = "/api/projects/1"
        assert client.get(base + "/milestones").json() == []
        response = client.post(base + "/milestones", json={"version": "  v1.0  "})
        assert response.status_code == 201
        milestone = response.json()
        assert milestone == {"id": 1, "project_id": 1, "version": "v1.0", "description": "",
                             "target_date": None, "tag_name": None, "total_goals": 0,
                             "completed_goals": 0, "progress": 0}
        assert client.post(base + "/milestones", json={"version": "v1.0"}).status_code == 409
        assert client.post(base + "/milestones", json={"version": "V1.0"}).status_code == 201
        for title, status in [("a", "done"), ("b", "pending"), ("c", "in_progress")]:
            assert client.post(base + "/goals", json={"title": title, "status": status,
                                                     "milestone_id": 1}).status_code == 201
        result = client.get(base + "/milestones").json()[0]
        assert result["total_goals"] == 3
        assert result["completed_goals"] == 1
        assert result["progress"] == pytest.approx(100 / 3)
        assert client.patch(base + "/goals/2", json={"status": "done"}).status_code == 200
        assert client.patch(base + "/goals/3", json={"milestone_id": None}).status_code == 200
        result = client.get(base + "/milestones").json()[0]
        assert (result["total_goals"], result["completed_goals"], result["progress"]) == (2, 2, 100)
        assert client.patch(base + "/milestones/1", json={"version": " V1.0 "}).status_code == 409
        result = client.patch(base + "/milestones/1", json={"description": "release",
                                                            "target_date": "2027-04-03"})
        assert result.status_code == 200
        assert result.json()["version"] == "v1.0"
        assert result.json()["target_date"] == "2027-04-03"
    with planning() as (client, _app):
        assert client.get(base + "/milestones").json()[0]["description"] == "release"
        response = client.delete(base + "/milestones/1")
        assert response.status_code == 204
        assert response.content == b""
        goals = client.get(base + "/goals").json()
        assert len(goals) == 3
        assert all(goal["milestone_id"] is None for goal in goals)
        assert client.delete(base + "/milestones/1").status_code == 404


def test_goal_deletion_and_reassignment_recalculate_progress(planning):
    with planning() as (client, _app):
        base = "/api/projects/1"
        for version in ("one", "two"):
            assert client.post(base + "/milestones", json={"version": version}).status_code == 201
        assert client.post(base + "/goals", json={"title": "done", "status": "done",
                                                  "milestone_id": 1}).status_code == 201
        assert client.get(base + "/milestones").json()[0]["progress"] == 100
        assert client.patch(base + "/goals/1", json={"milestone_id": 2}).status_code == 200
        results = client.get(base + "/milestones").json()
        assert results[0]["progress"] == 0
        assert results[0]["total_goals"] == 0
        assert results[1]["progress"] == 100
        assert client.delete(base + "/goals/1").status_code == 204
        assert client.get(base + "/milestones").json()[1]["progress"] == 0


def test_exact_field_limits_and_description_whitespace(planning):
    with planning() as (client, _app):
        for resource, required in [("goals", "title"), ("milestones", "version")]:
            response = client.post(f"/api/projects/1/{resource}", json={
                required: "  " + "x" * 200 + "  ", "description": " " + "d" * 19998 + " "})
            assert response.status_code == 201
            assert response.json()[required] == "x" * 200
            assert response.json()["description"] == " " + "d" * 19998 + " "
            assert client.post(f"/api/projects/1/{resource}", json={}).status_code == 422


@pytest.mark.parametrize("resource,required", [("goals", "title"), ("milestones", "version")])
@pytest.mark.parametrize("field,value", [
    ("required", " "), ("required", "x" * 201), ("required", None), ("required", 123),
    ("description", None), ("description", "x" * 20001), ("description", 1),
    ("target_date", "2027-02-29"), ("target_date", "2028-2-09"),
    ("target_date", "2028-02-29T00:00:00Z"), ("target_date", 0),
    ("target_date", "20280229"), ("unknown", "value"),
])
def test_strict_validation_on_create_and_partial_patch(planning, resource, required, field, value):
    with planning() as (client, _app):
        base = f"/api/projects/1/{resource}"
        assert client.post(base, json={required: "valid"}).status_code == 201
        field = required if field == "required" else field
        assert client.post(base, json={required: "valid2", field: value}).status_code == 422
        assert client.patch(base + "/1", json={field: value}).status_code == 422


@pytest.mark.parametrize("field,value", [("status", None), ("status", "unknown"),
                                        ("milestone_id", "1"), ("milestone_id", True),
                                        ("milestone_id", 1.5)])
def test_goal_validation(planning, field, value):
    with planning() as (client, _app):
        base = "/api/projects/1/goals"
        assert client.post(base, json={"title": "valid"}).status_code == 201
        assert client.post(base, json={"title": "valid2", field: value}).status_code == 422
        assert client.patch(base + "/1", json={field: value}).status_code == 422


def test_project_scoping_for_links_and_nested_ids(planning):
    with planning() as (client, _app):
        for project_id in (1, 2):
            assert client.post(f"/api/projects/{project_id}/milestones",
                               json={"version": "v1"}).status_code == 201
            assert client.post(f"/api/projects/{project_id}/goals",
                               json={"title": "goal", "milestone_id": project_id}).status_code == 201
        for milestone_id in (2, 999):
            response = client.post("/api/projects/1/goals", json={"title": "no",
                                                                  "milestone_id": milestone_id})
            assert response.status_code == 404
            assert client.patch("/api/projects/1/goals/1",
                                json={"milestone_id": milestone_id}).status_code == 404
        for resource in ("goals", "milestones"):
            base = f"/api/projects/1/{resource}"
            assert len(client.get(base).json()) == 1
            for foreign_id in (2, 999):
                assert client.patch(f"{base}/{foreign_id}", json={}).status_code == 404
                assert client.delete(f"{base}/{foreign_id}").status_code == 404
            assert client.get(f"/api/projects/999/{resource}").status_code == 404
            body = {"title": "goal"} if resource == "goals" else {"version": "v1"}
            assert client.post(f"/api/projects/999/{resource}", json=body).status_code == 404
        assert client.patch("/api/projects/1/goals/1", json={}).status_code == 200
        assert client.patch("/api/projects/1/milestones/1", json={}).status_code == 200


def ready(app, status="ready", history=True):
    with Session(app.state.engine) as db:
        project = db.get(Project, 1)
        project.sync_status = status
        project.last_synced_at = datetime.now(timezone.utc) if history else None
        db.commit()


def test_tags_contract_validation_and_removed_tag_survives(planning):
    with planning() as (client, app):
        ready(app)
        calls = []
        tags = [{"name": "v1", "sha": "a" * 40}]

        class TagsGit:
            def graph(self, project_id, *, limit):
                calls.append((project_id, limit))
                return {"tags": tags, "commits": [], "branches": [], "truncated": False}

        app.state.git_service = TagsGit()
        base = "/api/projects/1"
        assert client.get(base + "/tags").json() == tags
        assert calls == [(1, 1)]
        response = client.post(base + "/milestones", json={"version": "v1", "tag_name": "v1"})
        assert response.status_code == 201
        assert response.json()["tag_name"] == "v1"
        assert client.post(base + "/milestones",
                           json={"version": "v2", "tag_name": "absent"}).status_code == 422
        assert client.patch(base + "/milestones/1", json={"tag_name": "absent"}).status_code == 422
        assert client.post(base + "/milestones",
                           json={"version": "v2", "tag_name": " v1 "}).status_code == 422
        tags.clear()
        assert client.get(base + "/milestones").json()[0]["tag_name"] == "v1"
        previous = len(calls)
        assert client.patch(base + "/milestones/1", json={"description": "still here"}).status_code == 200
        assert len(calls) == previous
        response = client.patch(base + "/milestones/1", json={"tag_name": None, "target_date": None})
        assert response.status_code == 200
        assert response.json()["tag_name"] is None
        assert len(calls) == previous
        assert client.get("/api/projects/999/tags").status_code == 404


@pytest.mark.parametrize("status,history", [("pending", False), ("syncing", True),
                                          ("error", False)])
def test_tags_require_available_history_but_metadata_does_not(planning, status, history):
    with planning() as (client, app):
        ready(app, status, history)
        assert client.get("/api/projects/1/tags").status_code == 409
        assert client.post("/api/projects/1/milestones",
                           json={"version": "v1", "tag_name": "v1"}).status_code == 409
        assert client.post("/api/projects/1/milestones", json={"version": "v1"}).status_code == 201
        assert client.patch("/api/projects/1/milestones/1", json={"description": "ok"}).status_code == 200


@pytest.mark.parametrize("error,expected", [("BusyError", 409), ("GitError", 404)])
def test_tag_git_errors_are_safe(planning, error, expected):
    import app.git_service as git

    with planning() as (client, app):
        ready(app, status="error")  # Previous history remains usable after a failed fetch.

        class BrokenGit:
            def graph(self, project_id, *, limit):
                raise getattr(git, error)("PRIVATE_GIT_STDERR")

        app.state.git_service = BrokenGit()
        responses = [client.get("/api/projects/1/tags"),
                     client.post("/api/projects/1/milestones",
                                 json={"version": "v1", "tag_name": "v1"})]
        for response in responses:
            assert response.status_code == expected
            assert "PRIVATE_GIT_STDERR" not in response.text


@pytest.mark.parametrize("method,path,body", [
    ("get", "goals", None), ("post", "goals", {"title": "a"}),
    ("patch", "goals/1", {}), ("delete", "goals/1", None),
    ("get", "milestones", None), ("post", "milestones", {"version": "v1"}),
    ("patch", "milestones/1", {}), ("delete", "milestones/1", None),
    ("get", "tags", None),
])
def test_all_planning_routes_require_auth(planning, method, path, body):
    with planning() as (client, _app):
        client.headers.pop("authorization")
        kwargs = {"json": body} if body is not None else {}
        assert client.request(method, "/api/projects/1/" + path, **kwargs).status_code == 401


def test_migration_preserves_phase_b_and_enforces_constraints(planning):
    with planning() as (_client, app):
        engine = app.state.engine
        with engine.begin() as connection:
            config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
            config.attributes["connection"] = connection
            command.downgrade(config, "0003")
            assert connection.execute(text("SELECT count(*) FROM projects")).scalar() == 2
            assert "goals" not in inspect(connection).get_table_names()
            command.upgrade(config, "head")
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0010"
            assert connection.execute(text("SELECT count(*) FROM projects")).scalar() == 2
            assert inspect(connection).get_check_constraints("goals")
            assert len(inspect(connection).get_foreign_keys("goals")) == 2
            assert len(inspect(connection).get_foreign_keys("milestones")) == 1
        with engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.commit()
            for sql in [
                "INSERT INTO goals (project_id,title,status) VALUES (1,'bad','invalid')",
                "INSERT INTO goals (project_id,title) VALUES (999,'bad')",
                "INSERT INTO milestones (project_id,version) VALUES (999,'bad')",
                "INSERT INTO goals (project_id,title,milestone_id) VALUES (1,'bad',999)",
            ]:
                with pytest.raises(IntegrityError):
                    connection.execute(text(sql))
                connection.rollback()
            connection.execute(text("INSERT INTO milestones (id,project_id,version) VALUES (1,1,'v1')"))
            connection.execute(text("INSERT INTO goals (project_id,title,milestone_id) VALUES (1,'ok',1)"))
            connection.execute(text("DELETE FROM milestones WHERE id=1"))
            assert connection.execute(text("SELECT milestone_id FROM goals")).scalar() is None
            assert connection.execute(text("SELECT count(*) FROM goals")).scalar() == 1
            connection.commit()
