from fastapi.testclient import TestClient

from app.main import Settings, create_app


def test_sqlite_enforces_foreign_keys_on_every_connection(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app):
        with app.state.engine.connect() as first, app.state.engine.connect() as second:
            assert first.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
            assert second.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
