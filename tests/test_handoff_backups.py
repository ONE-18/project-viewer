"""Handoff backups only use disposable storage and synthetic projects."""
import json
from datetime import datetime
from sqlalchemy.orm import Session
from app.models import Handoff
from fastapi.testclient import TestClient
from app.main import Settings, create_app
from test_handoffs import BODY


def test_history_roundtrip_remaps_live_links_keeps_snapshots_and_old_format(tmp_path):
    directory = tmp_path / "backups"
    directory.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / "source", backups_dir=directory))) as source:
        project = source.post("/api/projects", json={"name": "Handoff idea"}).json()
        base = f"/api/projects/{project['id']}"
        goal = source.post(base + "/goals", json={"title": "Original", "description": "## Criterios\n- A"}).json()
        note = source.post(base + "/notes", json={"title": "Decisión", "content": "|a|b|\n|-|-|\n|1|2|"}).json()
        first = source.post(base + "/handoffs", json={**BODY, "goal_id": goal["id"], "relevant_note_ids": [note["id"]]}).json()
        assert source.post(base + "/handoffs", json={**BODY, "scope": "Latest"}).status_code == 201
        # Exercise deterministic ties and unordered backup rows as well as ID remapping.
        with Session(source.app.state.engine) as db:
            for row in db.query(Handoff):
                row.created_at = datetime.fromisoformat(first["created_at"])
            db.commit()
        name = source.post("/api/backups/export").json()["name"]
        data = json.loads((directory / name).read_text())
        assert len(data["handoffs"]) == 2
        data["handoffs"].reverse()
        (directory / name).write_text(json.dumps(data))
    with TestClient(create_app(Settings(data_dir=tmp_path / "dest", backups_dir=directory))) as dest:
        existing = dest.post("/api/projects", json={"name": "Unrelated"}).json()
        dest.post(f"/api/projects/{existing['id']}/goals", json={"title": "Collision"})
        dest.post(f"/api/projects/{existing['id']}/notes", json={"title": "Collision"})
        preview = dest.post("/api/backups/preview", json={"name": name})
        assert preview.status_code == 200, preview.text
        assert preview.json()["counts"]["handoffs"] == 2
        with dest.app.state.engine.begin() as db:
            db.exec_driver_sql("CREATE TRIGGER fail_ref BEFORE INSERT ON handoff_notes BEGIN SELECT RAISE(ABORT, 'isolated failure'); END")
        failed = dest.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]})
        assert failed.status_code == 409
        assert len(dest.get("/api/projects").json()) == 1
        assert dest.get("/api/projects/1/handoffs").json() == []
        with dest.app.state.engine.begin() as db:
            db.exec_driver_sql("DROP TRIGGER fail_ref")
        preview = dest.post("/api/backups/preview", json={"name": name})
        result = dest.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]})
        assert result.status_code == 200, result.text
        restored = next(p for p in dest.get("/api/projects").json() if p["name"] == "Handoff idea")
        base = f"/api/projects/{restored['id']}"
        history = dest.get(base + "/handoffs").json()
        assert [h["declared"]["scope"] for h in history] == ["Latest", BODY["scope"]]
        second = history[1]
        assert second["declared"] == first["declared"]
        assert second["created_at"] == first["created_at"]
        assert second["goal_id"] != first["goal_id"]
        assert second["goal_id"] == dest.get(base + "/goals").json()[0]["id"]
        assert second["goal_snapshot"] == first["goal_snapshot"]
        assert second["relevant_notes"][0]["note_id"] != note["id"]
        assert second["relevant_notes"][0]["snapshot"] == first["relevant_notes"][0]["snapshot"]
        assert dest.get("/api/projects/1/handoffs").json() == []
        repeat = dest.post("/api/backups/preview", json={"name": name}).json()
        assert repeat["to_add"]["handoffs"] == 0
        assert dest.post("/api/backups/import", json={"confirmation_id": repeat["confirmation_id"]}).status_code == 200
        assert dest.get(base + "/handoffs").json() == history
        # Legacy v1 without handoffs remains valid and doesn't invent history/dates.
        data.pop("handoffs")
        data["projects"][0]["name"] = "Legacy idea"
        data["goals"][0].pop("created_at")
        (directory / "legacy.json").write_text(json.dumps(data))
        preview = dest.post("/api/backups/preview", json={"name": "legacy.json"})
        assert preview.status_code == 200, preview.text
        assert dest.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]}).status_code == 200
        legacy = next(p for p in dest.get("/api/projects").json() if p["name"] == "Legacy idea")
        assert dest.get(f"/api/projects/{legacy['id']}/handoffs/latest").json() is None
        assert dest.get(f"/api/projects/{legacy['id']}/goals").json()[0]["created_at"] is None



def test_deleted_links_roundtrip_and_cross_project_import_rejected(tmp_path):
    directory = tmp_path / "backups"
    directory.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / "data", backups_dir=directory))) as client:
        project = client.post("/api/projects", json={"name": "Source"}).json()
        base = f"/api/projects/{project['id']}"
        goal = client.post(base + "/goals", json={"title": "Keep snapshot"}).json()
        note = client.post(base + "/notes", json={"title": "Keep note", "content": "Original"}).json()
        handoff = client.post(base + "/handoffs", json={**BODY, "goal_id": goal["id"], "relevant_note_ids": [note["id"]]}).json()
        client.delete(base + f"/goals/{goal['id']}")
        client.delete(base + f"/notes/{note['id']}")
        # Force original IDs to be reused in another project before export.
        other = client.post("/api/projects", json={"name": "Other"}).json()
        other_base = f"/api/projects/{other['id']}"
        assert client.post(other_base + "/goals", json={"title": "Unrelated"}).json()["id"] == goal["id"]
        assert client.post(other_base + "/notes", json={"title": "Unrelated"}).json()["id"] == note["id"]
        name = client.post("/api/backups/export").json()["name"]
        data = json.loads((directory / name).read_text())
        assert data["handoffs"][0]["goal_id"] is None
        assert data["handoffs"][0]["relevant_notes"][0]["note_id"] is None
        data["projects"][0]["name"] = "Restored"
        data["projects"][1]["name"] = "Restored other"
        (directory / "deleted.json").write_text(json.dumps(data))
        preview = client.post("/api/backups/preview", json={"name": "deleted.json"})
        assert preview.status_code == 200, preview.text
        result = client.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]})
        assert result.status_code == 200, result.text
        restored = next(p for p in client.get("/api/projects").json() if p["name"] == "Restored")
        latest = client.get(f"/api/projects/{restored['id']}/handoffs/latest").json()
        assert latest["goal_id"] is None and latest["relevant_notes"][0]["note_id"] is None
        assert latest["goal_snapshot"] == handoff["goal_snapshot"]
        assert latest["relevant_notes"][0]["snapshot"] == handoff["relevant_notes"][0]["snapshot"]
        # Cross-project live references are rejected atomically; origin snapshots are not live links.
        for field in ["goal", "note"]:
            invalid = json.loads(json.dumps(data))
            if field == "goal":
                invalid["handoffs"][0]["goal_id"] = goal["id"]
            else:
                invalid["handoffs"][0]["relevant_notes"][0]["note_id"] = note["id"]
            (directory / "bad.json").write_text(json.dumps(invalid))
            assert client.post("/api/backups/preview", json={"name": "bad.json"}).status_code == 422
        assert len(client.get("/api/projects").json()) == 4
