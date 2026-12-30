"""Backups use disposable SQLite databases and server directories only."""
import json
import stat
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Goal, Milestone, Note, Project


@pytest.fixture
def backup_client(tmp_path, monkeypatch):
    from app.sync import SyncManager
    monkeypatch.setattr(SyncManager, "enqueue_all", lambda self: True)
    monkeypatch.setattr(SyncManager, "enqueue", lambda self, project_id: True)
    directory = tmp_path / "backups"
    directory.mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    settings.backups_dir = directory
    with TestClient(create_app(settings)) as client:
        yield client, directory


def seed(client):
    now = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    with Session(client.app.state.engine) as db:
        project = Project(id=40, name="Proyecto", repo_url="https://github.com/owner/one.git",
                          created_at=now, sync_status="ready", sync_error="PRIVATE ERROR")
        db.add(project)
        db.flush()
        db.add(Milestone(id=50, project_id=40, version="v1", description="Hito"))
        db.flush()
        db.add(Goal(id=60, project_id=40, milestone_id=50, title="Objetivo", status="done"))
        db.flush()
        for index, (kind, target) in enumerate([
            (None, None), ("goal", "60"), ("milestone", "50"),
            ("commit", "a" * 40), ("branch", "main"), ("goal", "999"),
        ]):
            db.add(Note(id=70 + index, project_id=40, title=f"Nota {index}", content="**texto**",
                        link_type=kind, link_target=target, created_at=now, updated_at=now))
        db.commit()


def test_export_all_logical_data_and_metadata_only(backup_client):
    client, directory = backup_client
    seed(client)
    response = client.post("/api/backups/export")
    assert response.status_code == 201
    metadata = response.json()
    assert set(metadata) == {"name", "size", "created_at"}
    path = directory / metadata["name"]
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert metadata["size"] == path.stat().st_size
    data = json.loads(path.read_text())
    assert data["version"] == 1
    assert len(data["projects"]) == 1 and len(data["notes"]) == 6
    assert data["notes"][3]["link_target"] == "a" * 40
    assert data["notes"][0]["created_at"].startswith("2026-01-02T03:04:05")
    assert set(data["projects"][0]) == {"id", "name", "repo_url", "created_at", "goal_order", "milestone_order", "description"}
    assert data["projects"][0]["goal_order"] == {"mode": "created_desc", "manual_ids": []}
    assert set(data["goals"][0]) == {"id", "project_id", "title", "description", "status",
                                     "target_date", "milestone_id", "created_at", "completion_commit_sha"}
    assert not any(secret in path.read_text() for secret in ["PRIVATE ERROR", "password", "sessions", "github_token", "sync_status"])
    assert client.get("/api/backups").json() == {"files": [metadata]}
    second = client.post("/api/backups/export").json()
    assert second["name"] != metadata["name"]


@pytest.mark.parametrize("date_mode", ["dated", "null", "missing"])
def test_goal_creation_date_backup_roundtrip(backup_client, date_mode):
    client, directory = backup_client
    seed(client)
    response = client.post("/api/projects/40/goals", json={"title": "New dated goal"})
    assert response.status_code == 201
    created = response.json()["created_at"]
    name = client.post("/api/backups/export").json()["name"]
    data = json.loads((directory / name).read_text())
    assert data["version"] == 1
    assert data["goals"][0]["created_at"] is None
    assert data["goals"][1]["created_at"] == created
    data["projects"][0]["repo_url"] = "https://github.com/owner/restored.git"
    if date_mode != "dated":
        for goal in data["goals"]:
            if date_mode == "missing":
                del goal["created_at"]
            else:
                goal["created_at"] = None
    (directory / "dates.json").write_text(json.dumps(data))
    response = client.post("/api/backups/preview", json={"name": "dates.json"})
    assert response.status_code == 200
    token = response.json()["confirmation_id"]
    assert client.post("/api/backups/import", json={"confirmation_id": token}).status_code == 200
    with Session(client.app.state.engine) as db:
        project = db.query(Project).filter(Project.id != 40).one()
        goals = db.query(Goal).filter_by(project_id=project.id).order_by(Goal.id).all()
        assert goals[0].created_at is None
        expected = datetime.fromisoformat(created).replace(tzinfo=None) if date_mode == "dated" else None
        assert goals[1].created_at == expected
    restored = client.get(f"/api/projects/{project.id}/goals").json()
    assert [goal["created_at"] for goal in restored] == [None, created if date_mode == "dated" else None]


def test_preview_roundtrip_remaps_links_and_skips_whole_duplicates(backup_client):
    client, directory = backup_client
    seed(client)
    name = client.post("/api/backups/export").json()["name"]
    response = client.post("/api/backups/preview", json={"name": name})
    assert response.status_code == 200
    preview = response.json()
    counts = {"projects": 1, "milestones": 1, "goals": 1, "notes": 6, "handoffs": 0}
    assert preview["counts"] == counts
    assert preview["to_add"] == dict.fromkeys(counts, 0)
    assert preview["skipped_projects"] == 1
    assert len(client.get("/api/projects").json()) == 1
    # Import a different repository with the same source IDs into a nonempty DB.
    data = json.loads((directory / name).read_text())
    data["projects"][0]["repo_url"] = "https://github.com/owner/two.git"
    (directory / "incoming.json").write_text(json.dumps(data))
    preview = client.post("/api/backups/preview", json={"name": "incoming.json"}).json()
    assert preview["to_add"] == counts
    assert len(client.get("/api/projects").json()) == 1
    response = client.post("/api/backups/import", json={"confirmation_id": preview["confirmation_id"]})
    assert response.status_code == 200
    assert response.json() == {"created": counts, "skipped_projects": 0}
    with Session(client.app.state.engine) as db:
        imported = db.query(Project).filter(Project.id != 40).one()
        assert imported.id != 40 and imported.sync_status == "pending"
        assert imported.last_synced_at is None and imported.sync_error is None
        milestone = db.query(Milestone).filter_by(project_id=imported.id).one()
        goal = db.query(Goal).filter_by(project_id=imported.id).one()
        assert milestone.id != 50 and goal.id != 60 and goal.milestone_id == milestone.id
        notes = db.query(Note).filter_by(project_id=imported.id).order_by(Note.id).all()
        assert notes[1].link_target == str(goal.id)
        assert notes[2].link_target == str(milestone.id)
        assert notes[3].link_target == "a" * 40
        assert notes[4].link_target == "main"
        assert notes[5].link_type is None and notes[5].link_target is None
        assert notes[0].created_at == datetime(2026, 1, 2, 3, 4, 5)
    assert client.post("/api/backups/import", json={"confirmation_id": preview["confirmation_id"]}).status_code == 409
    # Case-insensitive canonical repository detection skips children without merging.
    data["projects"][0]["repo_url"] = "https://github.com/OWNER/ONE"
    (directory / "incoming.json").write_text(json.dumps(data))
    preview = client.post("/api/backups/preview", json={"name": "incoming.json"}).json()
    assert preview["skipped_projects"] == 1
    response = client.post("/api/backups/import", json={"confirmation_id": preview["confirmation_id"]})
    assert response.json() == {"created": dict.fromkeys(counts, 0), "skipped_projects": 1}
    with Session(client.app.state.engine) as db:
        assert db.query(Note).count() == 12


def incoming(client, directory):
    seed(client)
    name = client.post("/api/backups/export").json()["name"]
    data = json.loads((directory / name).read_text())
    data["projects"][0]["repo_url"] = "https://github.com/owner/new.git"
    (directory / "incoming.json").write_text(json.dumps(data))
    return data


def test_confirmations_expire_change_and_recheck_duplicates(backup_client, monkeypatch):
    from app import backups
    client, directory = backup_client
    data = incoming(client, directory)
    def preview():
        return client.post("/api/backups/preview", json={"name": "incoming.json"}).json()["confirmation_id"]
    first = preview()
    (directory / "incoming.json").write_text(json.dumps(data) + " ")
    assert client.post("/api/backups/import", json={"confirmation_id": first}).status_code == 409
    assert client.post("/api/backups/import", json={"confirmation_id": first}).status_code == 409
    expired = preview()
    original = backups.time.monotonic
    with monkeypatch.context() as patch:
        patch.setattr(backups.time, "monotonic", lambda: original() + 700)
        assert client.post("/api/backups/import", json={"confirmation_id": expired}).status_code == 409
    token = preview()
    with Session(client.app.state.engine) as db:
        db.add(Project(name="Race", repo_url="https://github.com/OWNER/new.git", sync_status="ready"))
        db.commit()
    calls = []
    monkeypatch.setattr(client.app.state.sync_manager, "enqueue", lambda pid: calls.append(pid))
    result = client.post("/api/backups/import", json={"confirmation_id": token})
    assert result.json() == {"created": {"projects": 0, "milestones": 0, "goals": 0, "notes": 0, "handoffs": 0}, "skipped_projects": 1}
    assert calls == []
    with Session(client.app.state.engine) as db:
        assert db.query(Project).count() == 2 and db.query(Note).count() == 6


@pytest.mark.parametrize("name", ["../evil.json", "/etc/passwd", "sub/file.json", "bad.txt", ".hidden.json", "a\\b.json"])
def test_hostile_names_rejected(backup_client, name):
    client, _ = backup_client
    assert client.post("/api/backups/preview", json={"name": name}).status_code == 422


def test_unsafe_files_rejected(backup_client):
    import os
    from app.backups import MAX_BYTES
    client, directory = backup_client
    (directory / "safe.json").write_text("{}")
    (directory / "symlink.json").symlink_to(directory / "safe.json")
    os.link(directory / "safe.json", directory / "hardlink.json")
    (directory / "folder.json").mkdir()
    os.mkfifo(directory / "fifo.json")
    with (directory / "oversize.json").open("wb") as stream:
        stream.truncate(MAX_BYTES + 1)
    for name in ["safe.json", "symlink.json", "hardlink.json", "folder.json", "fifo.json", "oversize.json", "missing.json"]:
        assert client.post("/api/backups/preview", json={"name": name}).status_code == 422
    assert client.get("/api/backups").json() == {"files": []}


@pytest.mark.parametrize("mutation", [
    lambda d: d.update(version=2),
    lambda d: d.update(version=True),
    lambda d: d.update(secret="no"),
    lambda d: d["projects"][0].update(repo_url="file:///etc/passwd"),
    lambda d: d["projects"][0].update(repo_url="https://user:pass@github.com/owner/repo"),
    lambda d: d["projects"][0].update(id=True),
    lambda d: d["projects"][0].update(name="x" * 201),
    lambda d: d["projects"][0].update(created_at=123),
    lambda d: d["goals"][0].update(status="broken"),
    lambda d: d["goals"][0].update(created_at=123),
    lambda d: d["goals"][0].update(created_at="not-a-date"),
    lambda d: d["goals"][0].update(project_id=500),
    lambda d: d["goals"][0].update(milestone_id=500),
    lambda d: d["milestones"][0].update(target_date="2026-02-30"),
    lambda d: d["notes"][0].update(link_type="goal"),
    lambda d: d["notes"][3].update(link_target="bad-sha"),
    lambda d: d["notes"].append(d["notes"][0].copy()),
    lambda d: d["milestones"].append({**d["milestones"][0], "id": 51}),
    lambda d: d["projects"].append({**d["projects"][0], "id": 41}),
])
def test_invalid_schema_has_no_writes(backup_client, mutation):
    client, directory = backup_client
    data = incoming(client, directory)
    mutation(data)
    (directory / "incoming.json").write_text(json.dumps(data))
    assert client.post("/api/backups/preview", json={"name": "incoming.json"}).status_code == 422
    with Session(client.app.state.engine) as db:
        assert db.query(Project).count() == 1 and db.query(Note).count() == 6


def test_cross_project_references_rejected(backup_client):
    client, directory = backup_client
    data = incoming(client, directory)
    data["projects"].append({**data["projects"][0], "id": 41, "repo_url": "https://github.com/owner/other.git"})
    for table in ["goals", "notes"]:
        invalid = json.loads(json.dumps(data))
        invalid[table][1 if table == "notes" else 0]["project_id"] = 41
        (directory / "incoming.json").write_text(json.dumps(invalid))
        assert client.post("/api/backups/preview", json={"name": "incoming.json"}).status_code == 422


def test_import_rolls_back_on_late_database_failure(backup_client):
    from sqlalchemy import text
    client, directory = backup_client
    incoming(client, directory)
    token = client.post("/api/backups/preview", json={"name": "incoming.json"}).json()["confirmation_id"]
    with client.app.state.engine.begin() as connection:
        connection.execute(text("CREATE TRIGGER fail_note BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT, 'failure'); END"))
    assert client.post("/api/backups/import", json={"confirmation_id": token}).status_code == 409
    with Session(client.app.state.engine) as db:
        assert db.query(Project).count() == 1
        assert db.query(Milestone).count() == 1
        assert db.query(Goal).count() == 1
        assert db.query(Note).count() == 6


def test_dates_normalize_utc_and_only_new_projects_are_enqueued(backup_client, monkeypatch):
    client, directory = backup_client
    data = incoming(client, directory)
    data["projects"][0]["created_at"] = "2026-01-02T03:04:05+02:00"
    data["goals"][0]["created_at"] = "2026-01-02T03:04:05+02:00"
    data["notes"][0]["created_at"] = "2026-01-02T03:04:05+02:00"
    (directory / "incoming.json").write_text(json.dumps(data))
    calls = []
    monkeypatch.setattr(client.app.state.sync_manager, "enqueue", lambda pid: calls.append(pid))
    token = client.post("/api/backups/preview", json={"name": "incoming.json"}).json()["confirmation_id"]
    assert calls == []
    assert client.post("/api/backups/import", json={"confirmation_id": token}).status_code == 200
    with Session(client.app.state.engine) as db:
        project = db.query(Project).filter(Project.id != 40).one()
        assert calls == [project.id]
        assert project.created_at == datetime(2026, 1, 2, 1, 4, 5)
        goal = db.query(Goal).filter_by(project_id=project.id).one()
        assert goal.created_at == datetime(2026, 1, 2, 1, 4, 5)
        note = db.query(Note).filter_by(project_id=project.id, title="Nota 0").one()
        assert note.created_at == datetime(2026, 1, 2, 1, 4, 5)


def test_unwritable_export_is_sanitized(backup_client, monkeypatch):
    import errno
    from app import backups
    client, directory = backup_client
    original = backups.os.open
    def denied(path, flags, *args, **kwargs):
        if flags & backups.os.O_WRONLY:
            raise PermissionError(errno.EACCES, "private path and detail")
        return original(path, flags, *args, **kwargs)
    monkeypatch.setattr(backups.os, "open", denied)
    response = client.post("/api/backups/export")
    assert response.status_code == 503
    assert "private" not in response.text and str(directory) not in response.text
    assert list(directory.iterdir()) == []


@pytest.mark.parametrize("raw", [b'{"version":1,"version":1}', b'[]', b'not json', b'\xff'])
def test_invalid_json_is_sanitized(backup_client, raw):
    client, directory = backup_client
    (directory / "invalid.json").write_bytes(raw)
    assert client.post("/api/backups/preview", json={"name": "invalid.json"}).status_code == 422


def test_all_routes_require_auth_and_missing_directory_is_not_startup_failure(tmp_path):
    from app.security import hash_password
    settings = Settings(data_dir=tmp_path / "data", backups_dir=tmp_path / "missing", password_hash=hash_password("test-only"))
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/backups").status_code == 401
        for endpoint, body in [("export", None), ("preview", {"name": "test.json"}), ("import", {"confirmation_id": "x"})]:
            assert client.post(f"/api/backups/{endpoint}", json=body).status_code == 401
        assert client.post("/api/login", json={"password": "test-only"}).status_code == 200
        for method, endpoint, body in [("get", "", None), ("post", "/export", None), ("post", "/preview", {"name": "test.json"})]:
            response = getattr(client, method)(f"/api/backups{endpoint}", **({"json": body} if method == "post" else {}))
            assert response.status_code == 503
            assert str(tmp_path) not in response.text


@pytest.mark.parametrize("mode", ["manual", "created_asc", "created_desc", "title_asc", "title_desc"])
def test_goal_order_backup_roundtrip(backup_client, mode):
    from app.models import GoalOrder
    client, directory = backup_client
    seed(client)
    with Session(client.app.state.engine) as db:
        db.add(Goal(id=61, project_id=40, title="Segundo", status="done"))
        db.add(GoalOrder(project_id=40, mode=mode, revision=9,
                         manual_ids=[61, 60] if mode == "manual" else []))
        db.commit()
    name = client.post("/api/backups/export").json()["name"]
    data = json.loads((directory / name).read_text())
    assert data["projects"][0]["goal_order"] == {
        "mode": mode, "manual_ids": [61, 60] if mode == "manual" else []}
    data["projects"][0]["repo_url"] = "https://github.com/owner/restored.git"
    (directory / "ordered.json").write_text(json.dumps(data))
    preview = client.post("/api/backups/preview", json={"name": "ordered.json"})
    assert preview.status_code == 200
    result = client.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]})
    assert result.status_code == 200
    with Session(client.app.state.engine) as db:
        project = db.query(Project).filter(Project.id != 40).one()
        order = db.get(GoalOrder, project.id)
        assert order.mode == mode
        assert order.revision == 0
        goals = {g.title: g.id for g in db.query(Goal).filter_by(project_id=project.id)}
        assert order.manual_ids == ([goals["Segundo"], goals["Objetivo"]] if mode == "manual" else [])
        assert db.get(GoalOrder, 40).revision == 9


@pytest.mark.parametrize("order", [
    {"mode": "manual", "manual_ids": [60, 60]},
    {"mode": "manual", "manual_ids": [999]},
    {"mode": "manual", "manual_ids": []},
    {"mode": "title_asc", "manual_ids": [60]},
    {"mode": "unknown", "manual_ids": []},
])
def test_backup_rejects_invalid_goal_order(backup_client, order):
    client, directory = backup_client
    seed(client)
    name = client.post("/api/backups/export").json()["name"]
    data = json.loads((directory / name).read_text())
    data["projects"][0]["goal_order"] = order
    (directory / "invalid-order.json").write_text(json.dumps(data))
    assert client.post("/api/backups/preview", json={"name": "invalid-order.json"}).status_code == 422


def test_legacy_backup_without_goal_order_uses_default(backup_client):
    client, directory = backup_client
    seed(client)
    name = client.post("/api/backups/export").json()["name"]
    data = json.loads((directory / name).read_text())
    data["projects"][0].pop("goal_order")
    data["projects"][0]["repo_url"] = "https://github.com/owner/legacy.git"
    (directory / "legacy-order.json").write_text(json.dumps(data))
    preview = client.post("/api/backups/preview", json={"name": "legacy-order.json"})
    assert preview.status_code == 200
    assert client.post("/api/backups/import", json={"confirmation_id": preview.json()["confirmation_id"]}).status_code == 200
    with Session(client.app.state.engine) as db:
        project = db.query(Project).filter(Project.id != 40).one()
        id = project.id
    result = client.get(f"/api/projects/{id}/goal-order").json()
    assert result["mode"] == "created_desc"
