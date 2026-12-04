from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Project
import pytest


def test_notes_crud_and_persistence(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="offline", repo_url="https://github.com/example/offline.git"))
            db.commit()
        response = client.post("/api/projects/1/notes", json={"title": " Idea ", "content": "# Hola\n\n**Markdown**"})
        assert response.status_code == 201
        note = response.json()
        assert note["title"] == "Idea"
        assert note["created_at"].endswith("+00:00")
        assert note["link_type"] is None
        response = client.patch(f"/api/projects/1/notes/{note['id']}", json={"content": "Actualizada"})
        assert response.status_code == 200
        assert response.json()["title"] == "Idea"
        assert response.json()["updated_at"] >= note["updated_at"]
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        notes = client.get("/api/projects/1/notes").json()
        assert notes[0]["content"] == "Actualizada"
        assert client.delete(f"/api/projects/1/notes/{note['id']}").status_code == 204
        assert client.get("/api/projects/1/notes").json() == []


@pytest.mark.parametrize("body", [
    {"title": " "}, {"title": "x", "content": None}, {"title": "x", "unknown": 1},
    {"title": "x", "link_type": "branch"}, {"title": "x", "link_target": "main"},
    {"title": "x", "link_type": "commit", "link_target": "bad"},
    {"title": "x", "content": "a" * 100001},
])
def test_note_validation(tmp_path, body):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="offline", repo_url="https://github.com/example/offline.git"))
            db.commit()
        assert client.post("/api/projects/1/notes", json=body).status_code == 422


def test_note_links_and_project_isolation(tmp_path, monkeypatch):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            from datetime import datetime, timezone
            db.add_all([Project(name=str(i), repo_url=f"https://github.com/example/repo{i}.git",
                               sync_status="ready", last_synced_at=datetime.now(timezone.utc))
                        for i in range(2)])
            db.commit()
        monkeypatch.setattr(app.state.git_service, "graph", lambda *_a, **_k: {"branches": ["main"]})
        monkeypatch.setattr(app.state.git_service, "detail", lambda *_a: {"sha": "a" * 40})
        milestone = client.post("/api/projects/1/milestones", json={"version": "v1"}).json()
        other = client.post("/api/projects/2/milestones", json={"version": "v2"}).json()
        for kind, target in [("milestone", str(milestone["id"])), ("branch", "main"), ("commit", "a" * 40)]:
            response = client.post("/api/projects/1/notes", json={"title": kind, "link_type": kind, "link_target": target})
            assert response.status_code == 201
        assert client.post("/api/projects/1/notes", json={"title": "no", "link_type": "milestone", "link_target": str(other["id"])}).status_code == 404
        assert client.post("/api/projects/1/notes", json={"title": "no", "link_type": "branch", "link_target": "missing"}).status_code == 422
        notes = client.get("/api/projects/1/notes").json()
        note_id = notes[0]["id"]
        assert client.get("/api/projects/2/notes").json() == []
        assert client.patch(f"/api/projects/2/notes/{note_id}", json={"title": "bad"}).status_code == 404
        assert client.delete(f"/api/projects/2/notes/{note_id}").status_code == 404
        assert client.patch(f"/api/projects/1/notes/{note_id}", json={"link_type": None}).json()["link_target"] is None
        client.delete(f"/api/projects/1/milestones/{milestone['id']}")
        assert len(client.get("/api/projects/1/notes").json()) == 3


def test_notes_require_auth_and_unknown_project(tmp_path):
    from app.security import hash_password

    with TestClient(create_app(Settings(data_dir=tmp_path, password_hash=hash_password("only-test")))) as client:
        assert client.get("/api/projects/1/notes").status_code == 401
        assert client.post("/api/projects/1/notes", json={"title": "x"}).status_code == 401
        assert client.patch("/api/projects/1/notes/1", json={"title": "x"}).status_code == 401
        assert client.delete("/api/projects/1/notes/1").status_code == 401
        client.post("/api/login", json={"password": "only-test"})
        assert client.get("/api/projects/999/notes").status_code == 404


def test_upgrade_keeps_planning_rows(tmp_path):
    from pathlib import Path
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    engine = create_engine(f"sqlite:///{tmp_path / 'upgrade.sqlite3'}")
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0004")
        connection.execute(text("INSERT INTO projects (id,name,repo_url,created_at) VALUES (1,'x','https://github.com/a/b','2026-01-01')"))
        connection.execute(text("INSERT INTO milestones (id,project_id,version) VALUES (1,1,'v1')"))
        connection.execute(text("INSERT INTO goals (project_id,title,status,milestone_id) VALUES (1,'keep','done',1)"))
        command.upgrade(config, "head")
        assert connection.execute(text("SELECT title,status,milestone_id FROM goals")).one() == ("keep", "done", 1)
        assert connection.execute(text("SELECT version FROM milestones")).scalar() == "v1"
        assert connection.execute(text("SELECT COUNT(*) FROM notes")).scalar() == 0
    engine.dispose()
