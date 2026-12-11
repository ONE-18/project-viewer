"""Final commit declarations use isolated storage, never Git/network validation."""
import pytest

from test_handoffs import client as handoff_client, HEADERS

client = handoff_client

SHA = "0123456789abcdef" * 2 + "01234567"


def test_final_commit_create_patch_read_without_git_or_status_changes(client):
    base = "/api/projects/1/goals"
    created = client.post(base, json={"title": "Final", "status": "done",
                          "completion_commit_sha": SHA}, headers=HEADERS)
    assert created.status_code == 201, created.text
    goal = created.json()
    assert goal["completion_commit_sha"] == SHA
    assert goal["status"] == "done"
    path = base + f"/{goal['id']}"
    for patch in [{"status": "done"}, {"status": "pending"}, {"description": "Retained"}]:
        saved = client.patch(path, json=patch, headers=HEADERS).json()
        assert saved["completion_commit_sha"] == SHA
        for key, value in patch.items():
            assert saved[key] == value
        assert next(g for g in client.get(base, headers=HEADERS).json() if g["id"] == goal["id"]) == saved
    cleared = client.patch(path, json={"completion_commit_sha": None}, headers=HEADERS).json()
    assert cleared["completion_commit_sha"] is None and cleared["status"] == "pending"
    reassociated = client.patch(path, json={"status": "done", "completion_commit_sha": SHA}, headers=HEADERS).json()
    assert reassociated["completion_commit_sha"] == SHA and reassociated["status"] == "done"
    assert client.post(base, json={"title": "Optional"}, headers=HEADERS).json()["completion_commit_sha"] is None


@pytest.mark.parametrize("value", ["", "a" * 7, "A" * 40, "g" * 40, " " + SHA, SHA + "\n", "https://github.com/o/r/commit/" + SHA, 123, True])
def test_literal_invalid_commit_rejected_on_create_and_patch(client, value):
    base = "/api/projects/1/goals"
    before = client.get(base, headers=HEADERS).json()
    assert client.post(base, json={"title": "Invalid", "completion_commit_sha": value}, headers=HEADERS).status_code == 422
    assert client.patch(base + "/1", json={"completion_commit_sha": value}, headers=HEADERS).status_code == 422
    assert client.get(base, headers=HEADERS).json() == before


def test_reference_does_not_require_repository_cache_or_sync(client, monkeypatch):
    from sqlalchemy.orm import Session
    from app.models import Project
    with Session(client.app.state.engine) as db:
        project = db.get(Project, 1)
        project.repo_url = "https://github.com/owner/unavailable.git"
        project.sync_status = "error"
        project.last_synced_at = None
        db.commit()
    def forbidden(*args, **kwargs):
        pytest.fail("Goal metadata must not consult Git")
    monkeypatch.setattr(client.app.state.git_service, "detail", forbidden)
    monkeypatch.setattr(client.app.state.git_service, "graph", forbidden)
    response = client.patch("/api/projects/1/goals/1", json={"status": "done", "completion_commit_sha": SHA}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["completion_commit_sha"] == SHA and response.json()["status"] == "done"
    assert client.get("/api/projects/1/goals", headers=HEADERS).json()[0] == response.json()


@pytest.mark.parametrize("status", ["pending", "in_progress"])
def test_final_commit_assignment_requires_effective_done_state(client, status):
    base = "/api/projects/1/goals"
    before = client.get(base, headers=HEADERS).json()
    for payload in [{"title": "Invalid", "status": status, "completion_commit_sha": SHA},
                    *([{"title": "Default pending", "completion_commit_sha": SHA}] if status == "pending" else [])]:
        response = client.post(base, json=payload, headers=HEADERS)
        assert response.status_code == 422, response.text
        assert client.get(base, headers=HEADERS).json() == before
    created = client.post(base, json={"title": "Eligible", "status": status}, headers=HEADERS)
    assert created.status_code == 201
    goal = created.json()
    path = base + f"/{goal['id']}"
    rejected = client.patch(path, json={"completion_commit_sha": SHA}, headers=HEADERS)
    assert rejected.status_code == 422, rejected.text
    assert next(g for g in client.get(base, headers=HEADERS).json() if g["id"] == goal["id"]) == goal
    assigned = client.patch(path, json={"status": "done", "completion_commit_sha": SHA}, headers=HEADERS)
    assert assigned.status_code == 200, assigned.text
    assert assigned.json()["status"] == "done" and assigned.json()["completion_commit_sha"] == SHA
    # Effective PATCH state takes precedence over the stored completed status.
    rejected = client.patch(path, json={"status": status, "completion_commit_sha": "b" * 40}, headers=HEADERS)
    assert rejected.status_code == 422
    assert next(g for g in client.get(base, headers=HEADERS).json() if g["id"] == goal["id"]) == assigned.json()
    reopened = client.patch(path, json={"status": status}, headers=HEADERS)
    assert reopened.status_code == 200
    assert reopened.json()["completion_commit_sha"] == SHA
    edited = client.patch(path, json={"description": "Historical reference retained"}, headers=HEADERS)
    assert edited.json()["completion_commit_sha"] == SHA and edited.json()["status"] == status
    assert client.patch(path, json={"completion_commit_sha": SHA}, headers=HEADERS).status_code == 422
    cleared = client.patch(path, json={"completion_commit_sha": None}, headers=HEADERS)
    assert cleared.status_code == 200
    assert cleared.json()["status"] == status and cleared.json()["completion_commit_sha"] is None
    assert next(g for g in client.get(base, headers=HEADERS).json() if g["id"] == goal["id"]) == cleared.json()
