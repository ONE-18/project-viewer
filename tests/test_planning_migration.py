from datetime import datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text


def test_upgrade_from_phase_b_preserves_repository_metadata(tmp_path):
    root = Path(__file__).resolve().parent.parent
    config = Config(str(root / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'phase-b.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0003")
        connection.execute(text(
            "INSERT INTO projects (name, repo_url, created_at, default_branch, sync_status, last_synced_at) "
            "VALUES (:name, :url, :date, 'main', 'ready', :date)"
        ), {"name": "existing", "url": "https://github.com/owner/existing.git",
            "date": datetime.now().isoformat()})
        connection.execute(text("INSERT INTO sessions VALUES ('session-hash', 9999999999)"))
        command.upgrade(config, "head")
        assert tuple(connection.execute(text(
            "SELECT name, default_branch, sync_status FROM projects"
        )).one()) == ("existing", "main", "ready")
        assert connection.execute(text("SELECT COUNT(*) FROM sessions")).scalar() == 1
        assert {"goals", "milestones"} <= set(inspect(connection).get_table_names())
        assert connection.execute(text("SELECT COUNT(*) FROM goals")).scalar() == 0
        assert connection.execute(text("SELECT COUNT(*) FROM milestones")).scalar() == 0
    engine.dispose()
