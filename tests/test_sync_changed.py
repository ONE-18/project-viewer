import io
import json
from datetime import datetime, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import github
from app.git_service import GitService
from app.github import fetch_push_dates
from app.models import Base, Project
from app.sync import SyncManager

SYNCED = datetime(2026, 1, 1, tzinfo=timezone.utc)
OLD, NEW, NEWEST = "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z"


def url(name):
    return f"https://github.com/owner/{name}.git"


class Service:
    def __init__(self, missing=()):
        self.calls = []
        self.missing = set(missing)

    def has_mirror(self, project_id):
        return project_id not in self.missing

    def sync(self, project_id, _url):
        self.calls.append(project_id)
        return {"default_branch": "main"}


def database(tmp_path, *projects):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        for name, status, seen in projects:
            db.add(Project(name=name, repo_url=url(name), sync_status=status,
                           last_synced_at=SYNCED, remote_pushed_at=seen))
        db.commit()
    return engine


def run(engine, service, dates, action=lambda manager: manager.enqueue_all()):
    manager = SyncManager(engine, service, push_dates=lambda urls: dates)
    # Hold the worker until everything is queued, so the order is observable.
    with manager.lock:
        pass
    action(manager)
    manager.executor.shutdown(wait=True)


def test_bulk_sync_skips_unchanged_and_starts_with_latest_push(tmp_path):
    engine = database(tmp_path, ("same", "ready", OLD), ("changed", "ready", OLD),
                      ("latest", "ready", OLD), ("failed", "error", OLD),
                      ("unknown", "ready", OLD), ("lost", "ready", OLD))
    service = Service(missing={6})
    run(engine, service, {url("same"): OLD, url("changed"): NEW, url("latest"): NEWEST,
                          url("failed"): OLD, url("lost"): OLD})
    assert service.calls == [3, 2, 4, 6, 5]
    with Session(engine) as db:
        assert db.get(Project, 1).sync_status == "ready"
        assert db.get(Project, 3).remote_pushed_at == NEWEST
        assert db.get(Project, 5).remote_pushed_at == OLD
    engine.dispose()


def test_single_project_sync_always_downloads(tmp_path):
    engine = database(tmp_path, ("same", "ready", OLD))
    service = Service()
    run(engine, service, {url("same"): OLD}, lambda manager: manager.enqueue(1))
    assert service.calls == [1]
    engine.dispose()


def test_push_dates_use_one_listing_and_owner_fallback(monkeypatch):
    requested = []

    def record(name, pushed):
        return {"full_name": name, "pushed_at": pushed}

    class Opener:
        def open(self, request, timeout):
            requested.append(request.full_url.split("?")[0])
            rows = ([record("Me/Mine", OLD)] if "/user/repos" in request.full_url
                    else [record("other/public", NEW)])
            response = io.BytesIO(json.dumps(rows).encode())
            response.headers = {}
            return response

    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    wanted = ["https://github.com/me/mine.git", "https://github.com/other/public.git"]
    assert fetch_push_dates("token", wanted) == {wanted[0]: OLD, wanted[1]: NEW}
    assert requested == ["https://api.github.com/user/repos",
                         "https://api.github.com/users/other/repos"]


def test_downloading_does_not_block_history_reads(tmp_path):
    service = GitService(tmp_path)
    with service._locked(1, "sync"):
        with service._locked(1):
            pass
