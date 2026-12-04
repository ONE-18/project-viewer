import importlib.util


def test_health_and_empty_persistent_database(tmp_path):
    assert importlib.util.find_spec("app") is not None, "Falta implementar la aplicación"
    from fastapi.testclient import TestClient
    from sqlalchemy import inspect

    from app.main import Settings, create_app

    settings = Settings(data_dir=tmp_path)
    app = create_app(settings)
    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/api/session").json() == {
            "authenticated": True, "auth_required": False
        }
        assert client.get("/api/projects").json() == []
        assert client.get("/api/not-found").status_code == 404
        assert "projects" in inspect(app.state.engine).get_table_names()
        assert "alembic_version" in inspect(app.state.engine).get_table_names()
    assert (tmp_path / "project-viewer.sqlite3").exists()
    assert (tmp_path / "repos").is_dir()
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/projects").json() == []
