from datetime import datetime, timezone
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Project, PullRequestCache
from app.security import hash_password


@pytest.mark.parametrize("repository", [None, "https://github.com/test/offline.git"])
def test_edit_project_metadata_preserves_identity_and_linked_data(tmp_path, repository):
    app = create_app(Settings(data_dir=tmp_path, github_token=""))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="Original", description="Antes", repo_url=repository,
                           sync_status="error" if repository else "not_configured"))
            db.commit()
        original = client.get("/api/projects/1").json()
        goal = client.post("/api/projects/1/goals", json={"title": "Conservar tarea"}).json()
        note = client.post("/api/projects/1/notes", json={"title": "Conservar nota",
                           "link_type": "goal", "link_target": str(goal["id"])}).json()
        response = client.patch("/api/projects/1", json={"name": "  Nombre nuevo ñ  ",
                                                       "description": "Descripción nueva"})
        assert response.status_code == 200
        expected = {**original, "name": "Nombre nuevo ñ", "description": "Descripción nueva"}
        assert response.json() == expected
        assert client.get("/api/projects/1").json() == expected
        assert client.get("/api/projects").json() == [expected]
        assert client.get("/api/projects/1/goals").json() == [goal]
        assert client.get("/api/projects/1/notes").json() == [note]
        assert client.patch("/api/projects/1", json={"description": ""}).json() == {
            **expected, "description": ""}
        with Session(app.state.engine) as db:
            stored = db.get(Project, 1)
            assert (stored.name, stored.description, stored.repo_url) == (
                "Nombre nuevo ñ", "", repository)


def test_edit_project_rejects_invalid_names_conflicts_and_uneditable_fields(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        original = client.post("/api/projects", json={"name": "Original", "description": "Antes"}).json()
        client.post("/api/projects", json={"name": "Ocupado"})
        for name in ["", "   ", ".", "..", "nombre\ninválido", "x" * 201, None]:
            assert client.patch("/api/projects/1", json={"name": name, "description": "No guardar"}).status_code == 422
        for body in [{"description": None}, {"repo_url": None}, {"repo_url": ""},
                     {"repo_url": "https://example.com/other/repo"},
                     {"url": "https://github.com/other/repo"}, {"sync_status": "ready"},
                     {"id": 99}]:
            assert client.patch("/api/projects/1", json=body).status_code == 422
        assert client.patch("/api/projects/1", json={"name": "Ocupado"}).status_code == 409
        assert client.patch("/api/projects/999", json={"name": "No existe"}).status_code == 404
        assert client.patch("/api/projects/1", json={}).json() == original
        assert client.get("/api/projects/1").json() == original


def test_edit_project_requires_human_session_not_agent_bearer(tmp_path):
    secret = "project-edit-agent-fixture"
    settings = Settings(data_dir=tmp_path, password_hash=hash_password("human-fixture"),
                        agent_token_hashes=sha256(secret.encode()).hexdigest())
    with TestClient(create_app(settings)) as client:
        assert client.patch("/api/projects/1", json={"name": "No"}).status_code == 401
        assert client.patch("/api/projects/1", json={"name": "No"}, headers={
            "Authorization": f"Bearer {secret}"}).status_code == 401
        assert client.post("/api/login", json={"password": "human-fixture"}).status_code == 200
        project = client.post("/api/projects", json={"name": "Original"}).json()
        assert client.patch(f"/api/projects/{project['id']}", json={"description": "Editado"}).status_code == 200
        assert client.patch(f"/api/projects/{project['id']}", json={"name": "No"}, headers={
            "Authorization": f"Bearer {secret}"}).status_code == 401


def test_edit_repository_url_adds_replaces_and_discards_old_git_data(tmp_path, monkeypatch):
    with TestClient(create_app(Settings(data_dir=tmp_path, github_token=""))) as client:
        app = client.app
        queued = []
        monkeypatch.setattr(app.state.sync_manager, "enqueue", queued.append)
        client.post("/api/projects", json={"name": "Idea"})
        added = client.patch("/api/projects/1", json={"repo_url": "https://github.com/test/first"})
        assert added.status_code == 200
        assert (added.json()["name"], added.json()["repo_url"], added.json()["sync_status"]) == (
            "Idea", "https://github.com/test/first.git", "pending")
        assert queued == [1]

        mirror = app.state.git_service.repos_dir / "1.git"
        mirror.mkdir(parents=True)
        with Session(app.state.engine) as db:
            project = db.get(Project, 1)
            project.sync_status, project.default_branch = "ready", "main"
            project.last_synced_at = project.last_commit_at = datetime.now(timezone.utc)
            db.add(PullRequestCache(project_id=1, stale=False))
            project.remote_pushed_at = "2026-01-01T00:00:00Z"
            db.commit()

        same = client.patch("/api/projects/1", json={"repo_url": "https://github.com/test/first.git"})
        assert same.json()["sync_status"] == "ready" and mirror.exists() and queued == [1]

        app.state.sync_manager.pending.add(1)
        busy = client.patch("/api/projects/1", json={"repo_url": "https://github.com/test/second"})
        assert busy.status_code == 409 and mirror.exists()
        app.state.sync_manager.pending.clear()

        changed = client.patch("/api/projects/1", json={"repo_url": "https://github.com/test/second"}).json()
        assert changed["repo_url"] == "https://github.com/test/second.git"
        assert [changed[key] for key in ("default_branch", "last_synced_at", "last_commit_at")] == [None] * 3
        assert not mirror.exists() and queued == [1, 1]
        with Session(app.state.engine) as db:
            assert db.get(Project, 1).remote_pushed_at is None
            assert db.get(PullRequestCache, 1) is None

        client.post("/api/projects", json={"name": "Otra"})
        taken = client.patch("/api/projects/2", json={"repo_url": "https://github.com/test/second"})
        assert taken.status_code == 409
        assert client.get("/api/projects/2").json()["repo_url"] is None
