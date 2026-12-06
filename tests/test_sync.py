import threading
from datetime import datetime, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.models import Base, Project
from app.sync import SyncManager


class BlockingService:
    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
        self.calls = []

    def sync(self, project_id, url):
        self.calls.append(project_id)
        self.started.set()
        assert self.release.wait(5)
        return {"default_branch": "main", "repo_created_at": datetime(2010, 1, 1, tzinfo=timezone.utc),
                "last_commit_at": datetime(2021, 1, 1, tzinfo=timezone.utc)}


def test_sync_queue_coalesces_updates_and_persists_metadata(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Project(name="repo", repo_url="https://github.com/owner/repo.git"))
        db.commit()
    service = BlockingService()
    manager = SyncManager(engine, service)
    try:
        assert manager.enqueue(1)
        assert service.started.wait(5)
        assert not manager.enqueue(1)
        with Session(engine) as db:
            assert db.get(Project, 1).sync_status == "syncing"
    finally:
        service.release.set()
        manager.shutdown()
    with Session(engine) as db:
        project = db.get(Project, 1)
        assert project.sync_status == "ready"
        assert project.default_branch == "main"
        assert project.last_synced_at is not None
        assert project.repo_created_at == datetime(2010, 1, 1)
        assert project.last_commit_at == datetime(2021, 1, 1)
        assert project.sync_error is None
    assert service.calls == [1]
    engine.dispose()


def test_optional_creation_failure_keeps_known_date_and_empty_git_clears_last_commit(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Project(name="repo", repo_url="https://github.com/owner/repo.git",
                       repo_created_at=datetime(2010, 1, 1), last_commit_at=datetime(2020, 1, 1)))
        db.commit()

    class Service:
        def sync(self, *_):
            return {"default_branch": None, "repo_created_at": None, "last_commit_at": None}

    manager = SyncManager(engine, Service())
    manager.enqueue(1)
    manager.shutdown()
    with Session(engine) as db:
        project = db.get(Project, 1)
        assert project.sync_status == "ready"
        assert project.sync_error is None
        assert project.repo_created_at == datetime(2010, 1, 1)
        assert project.last_commit_at is None
    engine.dispose()


def test_sync_failure_is_sanitized_and_keeps_previous_history(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.sqlite3'}")
    Base.metadata.create_all(engine)
    previous = datetime(2020, 1, 1, tzinfo=timezone.utc)
    with Session(engine) as db:
        db.add(Project(name="repo", repo_url="https://github.com/owner/repo.git",
                       sync_status="ready", last_synced_at=previous))
        db.commit()

    class FailingService:
        def sync(self, *_):
            raise RuntimeError("SECRET_TOKEN must not leak")

    manager = SyncManager(engine, FailingService())
    manager.enqueue_all()
    manager.shutdown()
    with Session(engine) as db:
        project = db.get(Project, 1)
        assert project.sync_status == "error"
        assert "SECRET" not in project.sync_error
        assert project.last_synced_at.year == 2020
    engine.dispose()
