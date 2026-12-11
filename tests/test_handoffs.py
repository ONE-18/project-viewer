"""Structured handoffs: disposable databases, no Git/network checks."""
from datetime import datetime
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Goal, Note, Project
from app.security import hash_password

SECRET = "handoff-test-only"
HEADERS = {"Authorization": f"Bearer {SECRET}"}
BODY = {"author_declared": "Agente ñ", "scope": "**Continuar** criterios", "next_step": "Revisar código",
        "state": "Probado localmente", "decisions": "SQLite por simplicidad", "blockers": "Ninguno",
        "pending": "Revisión", "tests": "uv run pytest: 1 passed", "evidence": "equipo: /logs/test.txt",
        "unverified": "Remoto no comprobado", "code": {"repository": None, "branch": "feat/test",
        "sha": "a" * 40, "environment": "Equipo origen / worktree", "availability": "uncommitted"}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr("app.sync.SyncManager.enqueue_all", lambda *_: True)
    settings = Settings(data_dir=tmp_path / "data", backups_dir=tmp_path / "backups",
                        password_hash=hash_password("human-only"), github_token="",
                        agent_token_hashes=sha256(SECRET.encode()).hexdigest())
    with TestClient(create_app(settings)) as client:
        with Session(client.app.state.engine) as db:
            db.add_all([Project(id=i, name=f"Idea {i}", repo_url=None,
                                sync_status="not_configured") for i in [1, 2]])
            db.commit()
            db.add_all([Goal(id=i, project_id=i, title=f"Goal {i}", description="## Criterios\n- Uno")
                        for i in [1, 2]])
            db.add_all([Note(id=i, project_id=i, title=f"Note {i}", content="Decisión **íntegra**")
                        for i in [1, 2]])
            db.commit()
        yield client


def test_create_read_latest_history_without_mutating_sources(client):
    base = "/api/projects/1/handoffs"
    assert client.get(base + "/latest", headers=HEADERS).json() is None
    goals = client.get("/api/projects/1/goals", headers=HEADERS).json()
    notes = client.get("/api/projects/1/notes", headers=HEADERS).json()
    payload = {**BODY, "goal_id": 1, "relevant_note_ids": [1]}
    response = client.post(base, json=payload, headers=HEADERS)
    assert response.status_code == 201, response.text
    first = response.json()
    assert datetime.fromisoformat(first["created_at"]).utcoffset().total_seconds() == 0
    assert first["declared"] == {k: v for k, v in BODY.items()}
    assert first["goal_id"] == 1 and first["goal_snapshot"]["description"] == goals[0]["description"]
    assert first["relevant_notes"][0]["note_id"] == 1
    assert first["relevant_notes"][0]["snapshot"]["content"] == notes[0]["content"]
    assert first["verification"] == "server_record_only"
    assert client.get(base + f"/{first['id']}", headers=HEADERS).json() == first
    second = client.post(base, json={**BODY, "scope": "Segundo"}, headers=HEADERS).json()
    assert client.get(base + "/latest", headers=HEADERS).json() == second
    assert client.get(base, headers=HEADERS).json() == [second, first]
    assert client.get("/api/projects/1/goals", headers=HEADERS).json() == goals
    assert client.get("/api/projects/1/notes", headers=HEADERS).json() == notes
    assert client.get("/api/projects/2/handoffs/latest", headers=HEADERS).json() is None
    assert client.get(f"/api/projects/2/handoffs/{first['id']}", headers=HEADERS).status_code == 404


@pytest.mark.parametrize("patch", [
    {"created_at": "2020-01-01"}, {"verification": "git_verified"}, {"status": "done"},
    {"author_declared": " "}, {"scope": " "}, {"next_step": ""}, {"state": None},
    {"goal_id": True}, {"goal_id": "1"}, {"goal_id": 0},
    {"relevant_note_ids": [1, 1]}, {"relevant_note_ids": [True]},
    {"relevant_note_ids": ["1"]}, {"relevant_note_ids": list(range(1, 102))},
    {"code": {"sha": "abc"}}, {"code": {"sha": "A" * 40}},
    {"code": {"availability": "verified_remote"}}, {"code": {"verified": True}},
    {"evidence": "x" * 20001},
])
def test_invalid_contract_rejected_without_writes(client, patch):
    result = client.post("/api/projects/1/handoffs", json={**BODY, **patch}, headers=HEADERS)
    assert result.status_code == 422, result.text
    assert client.get("/api/projects/1/handoffs", headers=HEADERS).json() == []


def test_snapshots_immutable_deleted_refs_never_attach_to_reused_ids(client):
    client.post("/api/login", json={"password": "human-only"})
    first = client.post("/api/projects/2/handoffs", json={**BODY, "goal_id": 2,
                        "relevant_note_ids": [2]}, headers=HEADERS).json()
    client.patch("/api/projects/2/goals/2", json={"description": "Changed"})
    client.patch("/api/projects/2/notes/2", json={"content": "Changed"})
    assert client.get(f"/api/projects/2/handoffs/{first['id']}", headers=HEADERS).json() == first
    assert client.delete("/api/projects/2/goals/2").status_code == 204
    assert client.delete("/api/projects/2/notes/2").status_code == 204
    assert client.post("/api/projects/1/goals", json={"title": "Reused"}).json()["id"] == 2
    assert client.post("/api/projects/1/notes", json={"title": "Reused"}).json()["id"] == 2
    restored = client.get(f"/api/projects/2/handoffs/{first['id']}", headers=HEADERS).json()
    assert restored["goal_id"] is None and restored["relevant_notes"][0]["note_id"] is None
    assert restored["goal_snapshot"] == first["goal_snapshot"]
    assert restored["relevant_notes"][0]["snapshot"] == first["relevant_notes"][0]["snapshot"]


def test_unknown_defaults_deterministic_ties_and_restart(client):
    body = {"author_declared": "Agent", "scope": "Idea", "next_step": "Confirmar alcance"}
    first = client.post("/api/projects/1/handoffs", json=body, headers=HEADERS).json()
    second = client.post("/api/projects/1/handoffs", json=body, headers=HEADERS).json()
    from app.models import Handoff
    with Session(client.app.state.engine) as db:
        db.get(Handoff, second["id"]).created_at = db.get(Handoff, first["id"]).created_at
        db.commit()
    assert client.get("/api/projects/1/handoffs/latest", headers=HEADERS).json()["id"] == second["id"]
    assert first["declared"]["tests"] == "Desconocido"
    assert first["declared"]["code"] == {"repository": None, "branch": None, "sha": None,
                                           "environment": None, "availability": "unknown"}
    # A separate app/client on the same disposable storage sees persisted state.
    data_dir = __import__("pathlib").Path(client.app.state.engine.url.database).parent
    with TestClient(create_app(Settings(data_dir=data_dir, agent_token_hashes=sha256(SECRET.encode()).hexdigest()))) as other:
        assert other.get("/api/projects/1/handoffs/latest", headers=HEADERS).json()["id"] == second["id"]


@pytest.mark.parametrize("body", [{"goal_id": 2}, {"goal_id": 999}, {"relevant_note_ids": [2]}, {"relevant_note_ids": [999]}])
def test_cross_project_or_missing_references_rejected(client, body):
    assert client.post("/api/projects/1/handoffs", json={**BODY, **body}, headers=HEADERS).status_code == 404
    assert client.get("/api/projects/1/handoffs", headers=HEADERS).json() == []


def test_exact_auth_allowlist_and_append_only(client):
    base = "/api/projects/1/handoffs"
    for path in [base, base + "/latest", base + "/1"]:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post(base, json=BODY).status_code == 401
    assert client.post(base, json=BODY, headers={**HEADERS, "Origin": "https://evil.invalid"}).status_code == 403
    id = client.post(base, json=BODY, headers=HEADERS).json()["id"]
    for path in [base + "/", base + "/01", base + "/0", base + "/latest/", "/api/projects/%31/handoffs", "/api/projects/1/%68andoffs"]:
        assert client.get(path, headers=HEADERS, follow_redirects=False).status_code == 401
    for method, path in [("PATCH", base + f"/{id}"), ("DELETE", base + f"/{id}"),
                         ("PUT", base + f"/{id}"), ("POST", base + "/latest"), ("HEAD", base)]:
        assert client.request(method, path, headers=HEADERS, json=BODY).status_code == 401
    client.post("/api/login", json={"password": "human-only"})
    for method in ["PATCH", "DELETE", "PUT"]:
        assert client.request(method, base + f"/{id}", json=BODY).status_code == 405
    assert client.post(base, json=BODY).status_code == 201
    assert client.get("/api/projects/999/handoffs", headers=HEADERS).status_code == 404
