import json
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect

from app.main import Settings, create_app

BASE = "/api/projects/1"


def seed(client):
    client.post("/api/projects", json={"name": "P"})
    for version, target in [("v10", "2027-01-01"), ("v2", None), ("V1", "2027-03-01")]:
        client.post(f"{BASE}/milestones", json={"version": version, "target_date": target})


def put(client, mode, revision, ids=None):
    body = {"mode": mode, "revision": revision}
    if ids is not None:
        body["milestone_ids"] = ids
    return client.put(f"{BASE}/milestone-order", json=body)


def test_milestone_order_modes_manual_and_conflicts(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        seed(client)
        assert client.get(f"{BASE}/milestone-order").json() == {
            "mode": "created_asc", "revision": 0, "milestone_ids": [1, 2, 3]}
        expected = {"version_asc": [3, 2, 1], "version_desc": [1, 2, 3],
                    "date_asc": [1, 3, 2], "date_desc": [3, 1, 2]}
        for revision, (mode, ids) in enumerate(expected.items()):
            assert put(client, mode, revision).json()["milestone_ids"] == ids, mode
        assert put(client, "manual", 4, [2, 1, 3]).json()["milestone_ids"] == [2, 1, 3]
        assert put(client, "manual", 4, [1, 2, 3]).status_code == 409
        assert put(client, "manual", 5, [1, 2]).status_code == 409
        assert put(client, "date_asc", 5, [1, 2, 3]).status_code == 422
        # A new milestone goes last; deletion leaves no position for a reused ID.
        client.post(f"{BASE}/milestones", json={"version": "v4"})
        assert client.get(f"{BASE}/milestone-order").json()["milestone_ids"] == [2, 1, 3, 4]
        put(client, "manual", 5, [4, 2, 1, 3])
        assert client.delete(f"{BASE}/milestones/4").status_code == 204
        client.post(f"{BASE}/milestones", json={"version": "v5"})
        state = client.get(f"{BASE}/milestone-order").json()
        assert state["milestone_ids"] == [2, 1, 3, 4] and state["revision"] == 7
        assert client.get("/api/projects/9/milestone-order").status_code == 404


def test_milestone_order_survives_backup_import(tmp_path):
    directory = tmp_path / "backups"
    directory.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / "source", backups_dir=directory))) as source:
        seed(source)
        put(source, "manual", 0, [2, 3, 1])
        name = source.post("/api/backups/export").json()["name"]
    with TestClient(create_app(Settings(data_dir=tmp_path / "dest", backups_dir=directory))) as dest:
        preview = dest.post("/api/backups/preview", json={"name": name}).json()
        assert dest.post("/api/backups/import", json={
            "confirmation_id": preview["confirmation_id"]}).status_code == 200
        assert dest.get(f"{BASE}/milestone-order").json() == {
            "mode": "manual", "revision": 0, "milestone_ids": [2, 3, 1]}
        legacy = json.loads((directory / name).read_text())
        legacy["projects"][0].pop("milestone_order")
        legacy["projects"][0]["name"] = "Legacy"
        (directory / "legacy.json").write_text(json.dumps(legacy))
        assert dest.post("/api/backups/preview", json={"name": "legacy.json"}).status_code == 200


def test_milestone_order_migration_is_additive(tmp_path):
    config = Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))
    engine = create_engine(f"sqlite:///{tmp_path / 'order.sqlite3'}")
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert "milestone_order" in inspect(connection).get_table_names()
        command.downgrade(config, "0014")
        assert "milestone_order" not in inspect(connection).get_table_names()
    engine.dispose()
