from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Project


def test_planning_routes_mounted_on_real_application(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="offline", repo_url="https://github.com/example/offline.git"))
            db.commit()
        response = client.post("/api/projects/1/milestones", json={"version": "v1.0"})
        assert response.status_code == 201
        milestone_id = response.json()["id"]
        response = client.post("/api/projects/1/goals", json={
            "title": "Primera entrega", "milestone_id": milestone_id
        })
        assert response.status_code == 201
        goal_id = response.json()["id"]
        assert client.patch(f"/api/projects/1/goals/{goal_id}", json={"status": "done"}).status_code == 200
        milestones = client.get("/api/projects/1/milestones").json()
        assert milestones[0]["progress"] == 100
        assert client.delete(f"/api/projects/1/milestones/{milestone_id}").status_code == 204
        goals = client.get("/api/projects/1/goals").json()
        assert len(goals) == 1
        assert goals[0]["milestone_id"] is None
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        assert client.get("/api/projects/1/goals").json()[0]["status"] == "done"
