"""Logical backup compatibility for goal final-commit declarations and snapshots."""
import json
from fastapi.testclient import TestClient
from app.main import Settings, create_app

SHA = "b" * 40


def test_commit_roundtrip_and_legacy_missing_fields(tmp_path):
    directory = tmp_path / "backups"
    directory.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / "source", backups_dir=directory))) as source:
        project = source.post("/api/projects", json={"name": "Source"}).json()
        base = f"/api/projects/{project['id']}"
        goal = source.post(base + "/goals", json={"title": "Original", "status": "done", "completion_commit_sha": SHA}).json()
        handoff = source.post(base + "/handoffs", json={"author_declared": "Agent", "scope": "Scope", "next_step": "Review", "goal_id": goal["id"]}).json()
        assert handoff["goal_snapshot"]["completion_commit_sha"] == SHA
        source.patch(base + f"/goals/{goal['id']}", json={"completion_commit_sha": "c" * 40})
        source.patch(base + f"/goals/{goal['id']}", json={"status": "pending"})
        context = source.get(base + "/context").json()
        assert context["current_goal"]["completion_commit_sha"] == "c" * 40
        assert context["handoff"]["goal_snapshot"]["completion_commit_sha"] == SHA
        assert SHA in context["markdown"] and "c" * 40 in context["markdown"]
        name = source.post("/api/backups/export").json()["name"]
        data = json.loads((directory / name).read_text())
        assert data["goals"][0]["completion_commit_sha"] == "c" * 40
    with TestClient(create_app(Settings(data_dir=tmp_path / "dest", backups_dir=directory))) as dest:
        preview = dest.post("/api/backups/preview", json={"name": name})
        assert preview.status_code == 200, preview.text
        result = dest.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]})
        assert result.status_code == 200, result.text
        base = "/api/projects/1"
        assert dest.get(base + "/goals").json()[0]["completion_commit_sha"] == "c" * 40
        assert dest.get(base + "/goals").json()[0]["status"] == "pending"
        assert dest.get(base + "/handoffs/latest").json()["goal_snapshot"]["completion_commit_sha"] == SHA
        # Old goals AND historical snapshots are accepted, with unknown/null references.
        data["projects"][0]["name"] = "Legacy"
        data["goals"][0].pop("completion_commit_sha")
        data["goals"][0].pop("created_at")
        data["handoffs"][0]["goal_snapshot"].pop("completion_commit_sha")
        (directory / "legacy.json").write_text(json.dumps(data))
        preview = dest.post("/api/backups/preview", json={"name": "legacy.json"})
        assert preview.status_code == 200, preview.text
        assert dest.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]}).status_code == 200
        legacy = dest.get("/api/projects/2/goals").json()[0]
        assert legacy["completion_commit_sha"] is None and legacy["created_at"] is None
        snapshot = dest.get("/api/projects/2/handoffs/latest").json()["goal_snapshot"]
        assert snapshot["completion_commit_sha"] is None
