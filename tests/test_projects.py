import time

from fastapi.testclient import TestClient

from app.main import Settings, create_app


def test_project_api_rejects_unsafe_urls(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        for url in (
            "https://github.com.evil.example/a/b", "file:///etc/passwd",
            "https://user:secret@github.com/a/b", "https://github.com/a/b?token=x",
            "https://github.com:443/a/b", "https://github.com/a/b#x",
        ):
            response = client.post("/api/projects", json={"url": url})
            assert response.status_code == 422
            assert "secret" not in response.text
        assert client.get("/api/projects/999").status_code == 404
        assert client.post("/api/projects/999/sync").status_code == 404
        assert client.get("/api/projects/999/graph").status_code == 404


def wait_sync(client, project_id):
    for _ in range(100):
        response = client.get(f"/api/projects/{project_id}")
        if response.json()["sync_status"] in {"ready", "error"}:
            return response.json()
        time.sleep(0.02)
    raise AssertionError("La sincronización no terminó")


def test_project_creation_duplicate_sync_and_history_contract(tmp_path, monkeypatch):
    from app.git_service import GitService

    calls = []

    def sync(_self, project_id, url):
        calls.append((project_id, url))
        return {"default_branch": "main"}

    monkeypatch.setattr(GitService, "sync", sync)
    monkeypatch.setattr(GitService, "graph", lambda _self, *_args: {
        "commits": [], "branches": ["main"], "tags": [], "truncated": False
    })
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        response = client.post("/api/projects", json={"url": "https://github.com/owner/repo"})
        assert response.status_code == 201
        project_id = response.json()["id"]
        result = wait_sync(client, project_id)
        assert result["repo_url"] == "https://github.com/owner/repo.git"
        assert result["name"] == "repo"
        assert result["sync_status"] == "ready"
        assert result["default_branch"] == "main"
        assert result["last_synced_at"]
        assert client.get("/api/projects").json() == [result]
        assert client.post("/api/projects", json={"url": result["repo_url"]}).status_code == 409
        assert client.get(f"/api/projects/{project_id}/graph").json()["branches"] == ["main"]
        def multiple_graph(_self, _id, branches, _limit):
            assert branches == ["main", "feature/test"]
            return {"commits": [], "branches": branches, "tags": [], "truncated": False}
        monkeypatch.setattr(GitService, "graph", multiple_graph)
        assert client.get(f"/api/projects/{project_id}/graph?branch=main&branch=feature%2Ftest").status_code == 200
        assert client.get(f"/api/projects/{project_id}/graph?limit=501").status_code == 422
        assert client.post(f"/api/projects/{project_id}/sync").status_code == 202
        assert wait_sync(client, project_id)["sync_status"] == "ready"
    assert len(calls) == 2
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        assert wait_sync(client, project_id)["sync_status"] == "ready"
    assert len(calls) == 3


def test_repo_routes_require_password(tmp_path):
    from app.security import hash_password

    with TestClient(create_app(Settings(data_dir=tmp_path, password_hash=hash_password("test")))) as client:
        assert client.post("/api/projects", json={"url": "https://github.com/a/b"}).status_code == 401
        assert client.post("/api/projects/1/sync").status_code == 401
        assert client.get("/api/projects/1/graph").status_code == 401
        assert client.get("/api/projects/1/commits/" + "a" * 40).status_code == 401


def test_periodic_sync_runs_without_manual_request(tmp_path, monkeypatch):
    import threading
    from app.git_service import GitService

    periodic = threading.Event()
    calls = []

    def sync(_self, project_id, _url):
        calls.append(project_id)
        if len(calls) >= 2:
            periodic.set()
        return {"default_branch": "main"}

    monkeypatch.setattr(GitService, "sync", sync)
    with TestClient(create_app(Settings(data_dir=tmp_path, sync_interval_seconds=10))) as client:
        response = client.post("/api/projects", json={"url": "https://github.com/owner/repo"})
        project_id = response.json()["id"]
        assert wait_sync(client, project_id)["sync_status"] == "ready"
        assert periodic.wait(15), "El temporizador no sincronizó automáticamente"
        assert wait_sync(client, project_id)["sync_status"] == "ready"
