from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from app.main import Settings, create_app
from app.models import Project


def test_goal_notes_scoped_and_survive_goal_deletion(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add_all([Project(name=str(i), repo_url=f"https://github.com/owner/repo{i}.git") for i in range(2)])
            db.commit()
        goal = client.post("/api/projects/1/goals", json={"title": "Release"}).json()
        other = client.post("/api/projects/2/goals", json={"title": "Other"}).json()
        response = client.post("/api/projects/1/notes", json={"title": "Decision", "link_type": "goal", "link_target": str(goal["id"])})
        assert response.status_code == 201
        note_id = response.json()["id"]
        assert client.post("/api/projects/1/notes", json={"title": "No", "link_type": "goal", "link_target": str(other["id"])}).status_code == 404
        assert client.post("/api/projects/1/notes", json={"title": "No", "link_type": "goal", "link_target": "invalid"}).status_code == 422
        assert client.delete(f"/api/projects/1/goals/{goal['id']}").status_code == 204
        assert client.patch(f"/api/projects/1/notes/{note_id}", json={"content": "Still here"}).status_code == 200
        assert client.get("/api/projects/1/notes").json()[0]["link_type"] == "goal"
