from datetime import datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text


def test_upgrade_from_phase_a_preserves_projects(tmp_path):
    root = Path(__file__).resolve().parent.parent
    config = Config(str(root / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'upgrade.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0002")
        connection.execute(text(
            "INSERT INTO projects (name, repo_url, created_at) VALUES (:name, :url, :date)"
        ), {"name": "existing", "url": "https://github.com/owner/existing.git",
            "date": datetime.now().isoformat()})
        command.upgrade(config, "head")
        row = connection.execute(text("SELECT name, sync_status FROM projects")).one()
        assert tuple(row) == ("existing", "pending")
        assert "last_synced_at" in {c["name"] for c in inspect(connection).get_columns("projects")}
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0008"
        columns = {c["name"]: c for c in inspect(connection).get_columns("projects")}
        assert columns["repo_created_at"]["nullable"]
        assert columns["last_commit_at"]["nullable"]
        assert tuple(connection.execute(text("SELECT repo_created_at, last_commit_at FROM projects")).one()) == (None, None)
        assert {"goals", "milestones", "pull_requests", "pull_request_cache"} <= set(inspect(connection).get_table_names())
        connection.exec_driver_sql("PRAGMA foreign_keys=ON")
        connection.execute(text("INSERT INTO pull_request_cache (project_id, stale) VALUES (1, 1)"))
        command.downgrade(config, "0007")
        assert "pull_requests" not in inspect(connection).get_table_names()
        assert connection.execute(text("SELECT name FROM projects")).scalar() == "existing"
        command.upgrade(config, "head")
        command.downgrade(config, "0006")
        assert "repo_created_at" not in {c["name"] for c in inspect(connection).get_columns("projects")}
        assert connection.execute(text("SELECT name FROM projects")).scalar() == "existing"
        command.upgrade(config, "head")
    engine.dispose()
