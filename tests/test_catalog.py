from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from app.main import Settings, create_app
from app.models import Project


def test_catalog_projects_include_actual_creation_date(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="repo", repo_url="https://github.com/example/repo.git"))
            db.commit()
        project = client.get("/api/projects").json()[0]
        assert project["created_at"].endswith("+00:00")
