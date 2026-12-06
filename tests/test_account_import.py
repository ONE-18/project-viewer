from fastapi.testclient import TestClient
from app.main import Settings, create_app


def test_preview_does_not_write_and_confirmation_imports_snapshot(tmp_path, monkeypatch):
    from app import github
    monkeypatch.setattr(github, "account_repositories", lambda *_: [
        {"url": "https://github.com/owner/one.git", "full_name": "owner/one", "private": False},
        {"url": "https://github.com/owner/two.git", "full_name": "owner/two", "private": True},
    ], raising=False)
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        from app.git_service import GitService
        monkeypatch.setattr(GitService, "sync", lambda *_: {"default_branch": "main"})
        response = client.post("/api/github/account-preview", json={"url": "https://github.com/owner/"})
        assert response.status_code == 200
        preview = response.json()
        assert preview["total"] == 2 and preview["private_count"] == 1
        assert client.get("/api/projects").json() == []
        monkeypatch.setattr(github, "account_repositories", lambda *_: (_ for _ in ()).throw(AssertionError("No re-fetch")))
        response = client.post("/api/github/account-import", json={"confirmation_id": preview["confirmation_id"]})
        assert response.status_code == 200
        assert response.json()["created"] == 2
        assert len(client.get("/api/projects").json()) == 2
        assert client.post("/api/github/account-import", json={"confirmation_id": preview["confirmation_id"]}).status_code == 409


def test_enumerates_every_page_includes_private_and_only_requested_owner(monkeypatch):
    from app import github
    calls = []

    def fetch(token, page, private_only, affiliation, account):
        calls.append((page, account))
        if account:
            return ([{"full_name": "owner/public", "url": "https://github.com/owner/public.git", "private": False}], False)
        if page == 1:
            return ([{"full_name": "elsewhere/repo", "url": "https://github.com/elsewhere/repo.git", "private": True}], True)
        return ([{"full_name": "OWNER/private", "url": "https://github.com/OWNER/private.git", "private": True}], False)

    monkeypatch.setattr(github, "fetch_repositories", fetch)
    result = github.account_repositories("fake-test", "owner")
    assert len(result) == 2 and sum(r["private"] for r in result) == 1
    assert calls == [(1, "owner"), (1, None), (2, None)]


def test_confirmation_invalid_expired_duplicate_and_auth(tmp_path, monkeypatch):
    from app import github
    from app.git_service import GitService
    monkeypatch.setattr(GitService, "sync", lambda *_: {"default_branch": "main"})
    monkeypatch.setattr(github, "account_repositories", lambda *_: [
        {"url": "https://github.com/owner/one.git", "full_name": "owner/one", "private": False}
    ])
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        for url in ["https://evil.example/owner", "https://github.com/owner/repo", "https://x:y@github.com/owner", "https://github.com/owner?x=1"]:
            assert client.post("/api/github/account-preview", json={"url": url}).status_code == 422
        assert client.post("/api/github/account-import", json={"confirmation_id": "forged"}).status_code == 409
        first = client.post("/api/github/account-preview", json={"url": "https://github.com/owner"}).json()
        second = client.post("/api/github/account-preview", json={"url": "https://github.com/owner"}).json()
        assert client.post("/api/github/account-import", json={"confirmation_id": first["confirmation_id"]}).json()["created"] == 1
        assert client.post("/api/github/account-import", json={"confirmation_id": second["confirmation_id"]}).json()["skipped"] == 1
        third = client.post("/api/github/account-preview", json={"url": "https://github.com/owner"}).json()
        assert third["already_added"] == 1 and third["to_add"] == 0
        original = github.time.monotonic
        monkeypatch.setattr(github.time, "monotonic", lambda: original() + 700)
        assert client.post("/api/github/account-import", json={"confirmation_id": third["confirmation_id"]}).status_code == 409


def test_account_routes_require_password(tmp_path):
    from app.security import hash_password
    with TestClient(create_app(Settings(data_dir=tmp_path, password_hash=hash_password("test-only")))) as client:
        assert client.post("/api/github/account-preview", json={"url": "https://github.com/owner"}).status_code == 401
        assert client.post("/api/github/account-import", json={"confirmation_id": "x"}).status_code == 401


def test_bulk_queue_drains_more_than_32_projects(tmp_path):
    import threading
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.models import Base, Project
    from app.sync import SyncManager

    engine = create_engine(f"sqlite:///{tmp_path / 'queue.sqlite3'}")
    Base.metadata.create_all(engine)
    release = threading.Event()
    complete = threading.Event()
    calls = []

    class Service:
        def sync(self, project_id, _url):
            assert release.wait(5)
            calls.append(project_id)
            if len(calls) == 40:
                complete.set()
            return {"default_branch": "main"}

    with Session(engine) as db:
        db.add_all([Project(name=str(i), repo_url=f"https://github.com/owner/repo{i}.git") for i in range(40)])
        db.commit()
    manager = SyncManager(engine, Service())
    try:
        manager.enqueue_all()
        release.set()
        assert complete.wait(5), "Los proyectos posteriores a la cola deben sincronizarse sin esperar al temporizador"
    finally:
        release.set()
        manager.shutdown()
        engine.dispose()
