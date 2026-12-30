"""One bounded worker for repository synchronization and persistent status."""
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models import Project


class SyncManager:
    def __init__(self, engine, service, github_token=None):
        self.github_token = github_token
        self.engine = engine
        self.service = service
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="git-sync")
        self.lock = threading.Lock()
        self.pending = set()
        self.closing = False

    def enqueue(self, project_id: int) -> bool:
        with self.lock:
            if self.closing or project_id in self.pending or len(self.pending) >= 32:
                return False
            self.pending.add(project_id)
            with Session(self.engine) as db:
                project = db.get(Project, project_id)
                if project is None or project.repo_url is None:
                    self.pending.remove(project_id)
                    return False
                project.sync_status = "pending"
                project.sync_error = None
                db.commit()
            self.executor.submit(self._sync, project_id)
            return True

    @contextmanager
    def idle(self, project_id: int):
        """Yield whether no job exists, keeping new ones out while the caller works."""
        with self.lock:
            yield project_id not in self.pending

    def delete(self, project_id: int) -> bool:
        """Delete an idle project; refuse while its synchronization is queued or running."""
        with self.lock:
            if project_id in self.pending:
                return False
            # Mirror first: if the database write fails, the next sync clones it again.
            # It must not survive the row, because SQLite can reuse the project ID.
            self.service.remove(project_id)
            with Session(self.engine) as db:
                db.execute(delete(Project).where(Project.id == project_id))
                db.commit()
            return True

    def enqueue_all(self):
        with self.lock:
            if self.closing:
                return False
            with Session(self.engine) as db:
                for project in db.scalars(select(Project).where(Project.repo_url.is_not(None))):
                    if project.id not in self.pending:
                        project.sync_status = "pending"
                        project.sync_error = None
                db.commit()
            self._fill_queue()
            return True

    def _fill_queue(self):
        """Called with the manager lock held; persisted jobs exceed worker capacity."""
        with Session(self.engine) as db:
            waiting = list(db.scalars(select(Project.id).where(
                Project.sync_status == "pending", Project.repo_url.is_not(None)).order_by(Project.id)))
        for project_id in waiting:
            if len(self.pending) >= 32:
                break
            if project_id not in self.pending:
                self.pending.add(project_id)
                self.executor.submit(self._sync, project_id)

    def _sync(self, project_id):
        try:
            with Session(self.engine) as db:
                project = db.get(Project, project_id)
                project.sync_status = "syncing"
                url = project.repo_url
                db.commit()
            try:
                result = self.service.sync(project_id, url)
            except Exception:
                # Never return raw Git output, URLs or credentials in diagnostics.
                with Session(self.engine) as db:
                    project = db.get(Project, project_id)
                    project.sync_status = "error"
                    project.sync_error = (
                        "No se pudo sincronizar. Comprueba el repositorio, la red y los permisos del token."
                    )
                    db.commit()
            else:
                # Git succeeded independently of optional GitHub metadata.
                if self.github_token is not None:
                    from app.pull_requests import refresh_cache
                    refresh_cache(self.engine, project_id, url, self.github_token)
                with Session(self.engine) as db:
                    project = db.get(Project, project_id)
                    project.default_branch = result.get("default_branch")
                    # Missing upstream metadata must not erase a previously known creation date.
                    if result.get("repo_created_at") is not None:
                        project.repo_created_at = result["repo_created_at"]
                    project.last_commit_at = result.get("last_commit_at")
                    project.last_synced_at = datetime.now(timezone.utc)
                    project.sync_status = "ready"
                    project.sync_error = None
                    db.commit()
        finally:
            with self.lock:
                self.pending.discard(project_id)
                if not self.closing:
                    self._fill_queue()

    def shutdown(self):
        with self.lock:
            self.closing = True
        self.executor.shutdown(wait=True, cancel_futures=True)
