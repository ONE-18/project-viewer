import threading
import time

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.git_service import GitService
from app.main import Settings, create_app
from app.models import Project
from app.security import hash_password


def test_catalog_sync_requires_auth(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path, password_hash=hash_password("test")))) as client:
        assert client.post("/api/projects/sync").status_code == 401


def test_catalog_sync_empty(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        response = client.post("/api/projects/sync")
        assert response.status_code == 202
        assert response.json() == []


def test_catalog_sync_all_exceeds_queue_capacity_and_coalesces(tmp_path, monkeypatch):
    started, release = threading.Event(), threading.Event()
    calls = []

    def sync(_self, project_id, _url):
        calls.append(project_id)
        started.set()
        assert release.wait(10)
        return {"default_branch": "main"}

    monkeypatch.setattr(GitService, "sync", sync)
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add_all([Project(name=f"repo-{i}", repo_url=f"https://github.com/test/repo-{i}.git",
                                sync_status="error" if i % 2 else "ready", sync_error="previous")
                        for i in range(40)])
            db.commit()
        try:
            response = client.post("/api/projects/sync")
            assert response.status_code == 202
            projects = response.json()
            assert len(projects) == 40
            assert all(p["sync_status"] in {"pending", "syncing"} for p in projects)
            assert all(p["sync_error"] is None for p in projects)
            assert started.wait(5)
            assert client.post("/api/projects/sync").status_code == 202
        finally:
            release.set()
        for _ in range(500):
            if all(p["sync_status"] == "ready" for p in client.get("/api/projects").json()):
                break
            time.sleep(0.02)
        else:
            raise AssertionError("Not all repositories left the persisted queue")
        assert sorted(calls) == list(range(1, 41))
