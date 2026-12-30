"""Optional repository migration exercises the production transaction boundary."""
from pathlib import Path
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, event, inspect, text
from app.database import upgrade_database


def legacy_engine(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.sqlite3'}")
    @event.listens_for(engine, 'connect')
    def foreign_keys(db, _):
        db.execute('PRAGMA foreign_keys=ON')
    config = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
    with engine.begin() as db:
        config.attributes['connection'] = db
        command.upgrade(config, '0011')
        db.exec_driver_sql("INSERT INTO projects (id,name,repo_url,created_at,sync_status) VALUES (1,'Legacy','https://github.com/a/b.git','2026-01-01','ready')")
        db.exec_driver_sql("INSERT INTO milestones (id,project_id,version) VALUES (2,1,'v1')")
        db.exec_driver_sql("INSERT INTO goals (id,project_id,title,milestone_id) VALUES (3,1,'Goal',2)")
        db.exec_driver_sql("INSERT INTO notes (id,project_id,title,content,created_at,updated_at,link_type,link_target) VALUES (4,1,'Note','Body','2026-01-01','2026-01-01','goal','3')")
        db.exec_driver_sql("INSERT INTO goal_order (project_id,mode,revision,manual_ids) VALUES (1,'manual',7,'[3]')")
        db.exec_driver_sql("INSERT INTO pull_request_cache (project_id,stale) VALUES (1,0)")
        db.execute(text("INSERT INTO pull_requests (project_id,number,merge_commit_sha,title,url,head_ref,base_ref,merged_at) VALUES (1,1,:sha,'PR','https://github.com/a/b/pull/1','feature','main','2026-01-01')"), {'sha': 'a'*40})
        db.exec_driver_sql("INSERT INTO sessions (digest,expires_at) VALUES ('digest',9999999999)")
        db.exec_driver_sql("CREATE INDEX ix_project_name_preserved ON projects (name)")
    return engine


def snapshot(engine):
    with engine.connect() as db:
        tables = [t for t in inspect(db).get_table_names() if t != 'alembic_version']
        return {t: db.exec_driver_sql(f'SELECT * FROM {t}').all() for t in tables}


def test_upgrade_preserves_all_rows_indexes_foreign_keys_and_unique_url(tmp_path):
    engine = legacy_engine(tmp_path)
    before = snapshot(engine)
    with engine.connect() as db:
        foreign_keys = {t: inspect(db).get_foreign_keys(t) for t in before}
    upgrade_database(engine)
    after = snapshot(engine)
    assert after['projects'] == [tuple(before['projects'][0]) + ('', None)]
    for table in before.keys() - {'projects'}:
        expected = [tuple(row) + (None,) for row in before[table]] if table == 'goals' else before[table]
        assert after[table] == expected
    with engine.begin() as db:
        assert db.exec_driver_sql('PRAGMA foreign_keys').scalar() == 1
        assert db.exec_driver_sql('PRAGMA foreign_key_check').all() == []
        assert db.exec_driver_sql('PRAGMA integrity_check').scalar() == 'ok'
        assert db.exec_driver_sql('SELECT version_num FROM alembic_version').scalar() == '0016'
        assert {t: inspect(db).get_foreign_keys(t) for t in before} == foreign_keys
        assert 'ix_project_name_preserved' in {i['name'] for i in inspect(db).get_indexes('projects')}
        assert inspect(db).get_unique_constraints('projects')[0]['column_names'] == ['repo_url']
        db.exec_driver_sql("INSERT INTO projects (name,repo_url,created_at) VALUES ('Idea',NULL,'2026-01-01'),('Idea2',NULL,'2026-01-01')")
    engine.dispose()


def test_failed_migration_rolls_back_ddl_data_and_revision(tmp_path, monkeypatch):
    engine = legacy_engine(tmp_path)
    before = snapshot(engine)
    original = command.upgrade
    def fail_after_ddl(*args, **kwargs):
        original(*args, **kwargs)
        raise RuntimeError('injected after DDL')
    monkeypatch.setattr(command, 'upgrade', fail_after_ddl)
    with pytest.raises(RuntimeError, match='injected'):
        upgrade_database(engine)
    assert snapshot(engine) == before
    with engine.connect() as db:
        assert db.exec_driver_sql('SELECT version_num FROM alembic_version').scalar() == '0011'
        assert db.exec_driver_sql('PRAGMA foreign_keys').scalar() == 1
        assert db.exec_driver_sql('PRAGMA foreign_key_check').all() == []
    engine.dispose()
