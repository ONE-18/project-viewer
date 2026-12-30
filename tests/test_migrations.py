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
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0016"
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


def test_goal_creation_date_upgrade_preserves_legacy_data_without_backfill(tmp_path):
    root = Path(__file__).resolve().parent.parent
    config = Config(str(root / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'goal-date.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0009")
        connection.execute(text("INSERT INTO projects (id,name,repo_url,created_at) "
                                "VALUES (1,'repo','https://github.com/owner/repo.git','2026-01-01')"))
        connection.execute(text("INSERT INTO milestones (id,project_id,version) VALUES (2,1,'v1')"))
        connection.execute(text("INSERT INTO goals "
            "(id,project_id,title,description,status,target_date,milestone_id) "
            "VALUES (3,1,'Legacy','Details','in_progress','2027-01-01',2)"))
        connection.execute(text("INSERT INTO notes "
            "(id,project_id,title,content,created_at,updated_at,link_type,link_target) "
            "VALUES (4,1,'Note','Body','2026-01-01','2026-01-01','goal','3')"))
        tables = ("projects", "milestones", "goals", "notes")
        before = {table: connection.execute(text(f"SELECT * FROM {table}")).all() for table in tables}
        command.upgrade(config, "head")
        columns = {c["name"]: c for c in inspect(connection).get_columns("goals")}
        assert columns["created_at"]["nullable"]
        assert columns["created_at"]["default"] is None
        assert connection.execute(text("SELECT created_at FROM goals")).scalar() is None
        assert tuple(connection.execute(text("SELECT id,project_id,title,description,status,target_date,milestone_id "
                                             "FROM goals")).one()) == tuple(before["goals"][0])
        for table in ("projects", "milestones", "notes"):
            expected = [tuple(row) + ('', None) for row in before[table]] if table == "projects" else before[table]
            assert connection.execute(text(f"SELECT * FROM {table}")).all() == expected
        command.downgrade(config, "0009")
        assert "created_at" not in {c["name"] for c in inspect(connection).get_columns("goals")}
        for table in tables:
            assert connection.execute(text(f"SELECT * FROM {table}")).all() == before[table]
        command.upgrade(config, "head")
        assert connection.execute(text("SELECT created_at FROM goals")).scalar() is None
    engine.dispose()


def test_pr_head_upgrade_preserves_legacy_cache(tmp_path):
    root = Path(__file__).resolve().parent.parent
    config = Config(str(root / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'pr-head.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0008")
        connection.execute(text("INSERT INTO projects (id,name,repo_url,created_at) "
                                "VALUES (1,'repo','https://github.com/owner/repo.git','2026-01-01')"))
        connection.execute(text("INSERT INTO pull_requests "
            "(project_id,number,merge_commit_sha,title,url,head_ref,base_ref,merged_at) "
            "VALUES (1,7,:sha,'PR','https://github.com/owner/repo/pull/7','feature','main','2026-01-01')"),
            {"sha": "a" * 40})
        command.upgrade(config, "head")
        assert tuple(connection.execute(text("SELECT number,head_sha FROM pull_requests")).one()) == (7, None)
        connection.execute(text("UPDATE pull_requests SET head_sha=:sha"), {"sha": "b" * 40})
        command.downgrade(config, "0008")
        assert connection.execute(text("SELECT number FROM pull_requests")).scalar() == 7
    engine.dispose()


def test_goal_order_upgrade_from_0010_preserves_existing_rows(tmp_path):
    config = Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'goal-order.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0010")
        connection.execute(text("INSERT INTO projects (id,name,repo_url,created_at) "
                                "VALUES (1,'repo','https://github.com/owner/repo.git','2026-01-01')"))
        connection.execute(text("INSERT INTO goals (id,project_id,title,created_at) VALUES "
                                "(1,1,'legacy',NULL),(2,1,'dated','2026-01-02')"))
        before = connection.execute(text("SELECT * FROM goals ORDER BY id")).all()
        command.upgrade(config, "head")
        assert "goal_order" in inspect(connection).get_table_names()
        assert connection.execute(text("SELECT * FROM goal_order")).all() == []
        assert connection.execute(text("SELECT * FROM goals ORDER BY id")).all() == [tuple(row) + (None,) for row in before]
        command.downgrade(config, "0010")
        assert "goal_order" not in inspect(connection).get_table_names()
        assert connection.execute(text("SELECT * FROM goals ORDER BY id")).all() == before
    engine.dispose()
