from hashlib import sha256

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Goal, GoalOrder, Milestone, Note
from app.security import hash_password


def test_delete_project_removes_its_data_and_mirror_only(tmp_path):
    app = create_app(Settings(data_dir=tmp_path, github_token=""))
    with TestClient(app) as client:
        for name in ("Borrar", "Conservar"):
            project = client.post("/api/projects", json={"name": name}).json()
            base = f"/api/projects/{project['id']}"
            milestone = client.post(f"{base}/milestones", json={"version": "v1"}).json()
            goal = client.post(f"{base}/goals", json={"title": "T", "milestone_id": milestone["id"]}).json()
            client.post(f"{base}/notes", json={"title": "N", "link_type": "goal",
                                               "link_target": str(goal["id"])})
            client.put(f"{base}/goal-order", json={"mode": "title_asc", "revision": 0})
            assert client.post(f"{base}/handoffs", json={"goal_id": goal["id"]}).status_code in {201, 422}
            mirror = tmp_path / "repos" / f"{project['id']}.git"
            mirror.mkdir()
            (mirror / "HEAD").write_text("ref: refs/heads/main")

        response = client.delete("/api/projects/1")

        assert response.status_code == 204
        assert client.get("/api/projects/1").status_code == 404
        assert client.delete("/api/projects/1").status_code == 404
        assert [p["name"] for p in client.get("/api/projects").json()] == ["Conservar"]
        assert not (tmp_path / "repos" / "1.git").exists()
        assert (tmp_path / "repos" / "2.git" / "HEAD").exists()
        with Session(app.state.engine) as db:
            for model in (Goal, Milestone, Note, GoalOrder):
                assert list(db.scalars(select(model.project_id))) == [2], model


def test_delete_project_waits_for_pending_synchronization(tmp_path):
    app = create_app(Settings(data_dir=tmp_path, github_token=""))
    with TestClient(app) as client:
        client.post("/api/projects", json={"name": "Ocupado"})
        app.state.sync_manager.pending.add(1)

        assert client.delete("/api/projects/1").status_code == 409
        assert client.get("/api/projects/1").status_code == 200

        app.state.sync_manager.pending.discard(1)
        with app.state.git_service._locked(1):
            assert client.delete("/api/projects/1").status_code == 409
        assert client.delete("/api/projects/1").status_code == 204


def test_delete_project_requires_human_session_not_agent_bearer(tmp_path):
    secret = "project-delete-agent-fixture"
    settings = Settings(data_dir=tmp_path, password_hash=hash_password("human-fixture"),
                        agent_token_hashes=sha256(secret.encode()).hexdigest())
    with TestClient(create_app(settings)) as client:
        bearer = {"Authorization": f"Bearer {secret}"}
        assert client.delete("/api/projects/1").status_code == 401
        assert client.post("/api/login", json={"password": "human-fixture"}).status_code == 200
        client.post("/api/projects", json={"name": "Original"})
        assert client.delete("/api/projects/1", headers=bearer).status_code == 401
        assert client.delete("/api/projects/1", headers={"Origin": "https://evil.test"}).status_code == 403
        assert client.delete("/api/projects/1").status_code == 204
