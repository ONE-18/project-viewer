"""Additive 0013 upgrade preserves every old column and historical nulls."""
from pathlib import Path
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect
from app.database import upgrade_database


def test_upgrade_0013_preserves_business_data(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.sqlite3'}")
    config = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
    with engine.begin() as db:
        config.attributes['connection'] = db
        command.upgrade(config, '0013')
        db.exec_driver_sql("INSERT INTO projects (id,name,repo_url,created_at) VALUES (10,'Idea',NULL,'2026-01-01')")
        db.exec_driver_sql("INSERT INTO milestones (id,project_id,version) VALUES (20,10,'v1')")
        db.exec_driver_sql("INSERT INTO goals (id,project_id,title,milestone_id) VALUES (30,10,'Original',20)")
        db.exec_driver_sql("INSERT INTO notes (id,project_id,title,content,created_at,updated_at,link_type,link_target) VALUES (40,10,'Human','Keep','2026-01-01','2026-01-01','goal','30')")
        db.exec_driver_sql("INSERT INTO goal_order (project_id,mode,revision,manual_ids) VALUES (10,'manual',7,'[30]')")
        db.exec_driver_sql("INSERT INTO handoffs (id,project_id,created_at,declared,goal_id,goal_snapshot) VALUES (50,10,'2026-01-01','{}',30,'{}')")
        db.exec_driver_sql("INSERT INTO sessions VALUES ('digest',9999999999)")
        tables = {t: [c['name'] for c in inspect(db).get_columns(t)] for t in inspect(db).get_table_names() if t != 'alembic_version'}
        before = {t: db.exec_driver_sql(f"SELECT {','.join(cols)} FROM {t}").all() for t, cols in tables.items()}
    upgrade_database(engine)
    with engine.connect() as db:
        assert db.exec_driver_sql('SELECT version_num FROM alembic_version').scalar() == '0014'
        assert {t: db.exec_driver_sql(f"SELECT {','.join(cols)} FROM {t}").all() for t, cols in tables.items()} == before
        assert db.exec_driver_sql('SELECT completion_commit_sha,created_at FROM goals').one() == (None, None)
        assert db.exec_driver_sql('PRAGMA foreign_key_check').all() == []
        assert db.exec_driver_sql('PRAGMA integrity_check').scalar() == 'ok'
    engine.dispose()
