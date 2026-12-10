"""Acceso de agentes con datos aislados; no se consulta GitHub."""
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Goal, Milestone, Note, Project
from app.security import hash_password


SECRET = "agent-test-only"
OTHER_SECRET = "other-agent-test-only"
PASSWORD = "human-test-only"
HEADERS = {"Authorization": f"Bearer {SECRET}"}


def digest(value):
    return sha256(value.encode()).hexdigest()


@pytest.fixture
def settings(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENT_TOKEN_HASHES", digest(SECRET))
    return Settings(data_dir=tmp_path / "data", backups_dir=tmp_path / "backups",
                    static_dir=tmp_path / "static", password_hash=hash_password(PASSWORD),
                    github_token="")


@pytest.fixture
def client(settings):
    app = create_app(settings)
    with TestClient(app) as client:
        # Se siembra después del arranque para no encolar ninguna descarga.
        with Session(app.state.engine) as db:
            db.add(Project(id=1, name="Proyecto", repo_url="https://github.com/test/offline"))
            db.commit()
            db.add_all([
                Milestone(id=1, project_id=1, version="v1", description="Hito completo"),
                Goal(id=1, project_id=1, title="Objetivo", description="Detalle completo"),
                Note(id=1, project_id=1, title="Nota", content="# Texto íntegro\n" + "x" * 5000),
            ])
            db.commit()
        yield client


def test_bearer_reads_with_password_enabled(client):
    response = client.get("/api/projects", headers=HEADERS)
    assert response.status_code == 200
    assert response.json()[0]["name"] == "Proyecto"
    assert client.get("/api/projects/1", headers=HEADERS).json()["id"] == 1
    assert client.get("/api/projects/1/goals", headers=HEADERS).json()[0]["description"] == "Detalle completo"
    assert client.get("/api/projects/1/milestones", headers=HEADERS).json()[0]["description"] == "Hito completo"
    assert client.get("/api/projects/1/notes", headers=HEADERS).json()[0]["content"] == "# Texto íntegro\n" + "x" * 5000


@pytest.mark.parametrize("password_enabled", [True, False])
def test_bearer_cannot_access_administrative_or_delete_routes(settings, password_enabled):
    if not password_enabled:
        settings.password_hash = ""
    with TestClient(create_app(settings)) as client:
        assert client.post("/api/login", json={"password": PASSWORD}).status_code == 200
        for authorization in (HEADERS, {"Authorization": "Bearer wrong"}):
            for method, path, body in [
                ("POST", "/api/projects", {"repo_url": "https://github.com/test/forbidden"}),
                ("DELETE", "/api/projects/1/goals/1", None),
                ("DELETE", "/api/projects/1/notes/1", None),
                ("DELETE", "/api/projects/1/milestones/1", None),
                ("PUT", "/api/projects/1", {}),
                ("POST", "/api/projects/sync", {}),
                ("POST", "/api/projects/1/sync", {}),
                ("POST", "/api/backups/export", {}),
                ("POST", "/api/backups/preview", {}),
                ("POST", "/api/backups/import", {}),
                ("POST", "/api/login", {"password": PASSWORD}),
                ("POST", "/api/logout", {}),
            ]:
                response = client.request(method, path, json=body, headers=authorization)
                assert response.status_code == 401, (method, path, response.status_code)
                assert "set-cookie" not in response.headers


@pytest.mark.parametrize("path", [
    "/api/backups", "/api/github/repos", "/api/projects/1/graph",
    "/api/projects/1/tags", "/api/projects/1/commits/" + "a" * 40,
    "/api/projects/1/notes/1", "/api/projects/0", "/api/projects/-1",
    "/api/projects/01", "/api/projects/+1", "/api/projects/1/",
    "/api/projects/1/notes/", "/api/projects/%31/notes",
    "/api/projects/1%2Fnotes", "/api/projects/1/%6eotes",
    "/api/projects/1/%2e%2e/1/notes", "/api/projects/1%252fnotes",
    "/api/projects/1/notes;anything", "/api/projects//1/notes",
])
def test_exact_path_allowlist(client, path):
    response = client.get(path, headers=HEADERS, follow_redirects=False)
    assert response.status_code in {401, 403, 404, 405}, (path, response.status_code)


def test_head_is_not_authorized(client):
    assert client.head("/api/projects", headers=HEADERS).status_code in {401, 405}


@pytest.mark.parametrize("value", ["raw-secret-not-a-hash", "A" * 64, "a" * 63,
                                       "g" * 64, digest(SECRET) + ",", "," + digest(SECRET),
                                       " " + digest(SECRET), digest(SECRET) + ",,bad"])
def test_malformed_hash_fails_without_echo(settings, value):
    settings.agent_token_hashes = value
    with pytest.raises(ValueError) as error:
        create_app(settings)
    assert "AGENT_TOKEN_HASHES" in str(error.value)
    assert value not in str(error.value)


def test_multiple_hashes_revocation_disabled_and_repr(settings):
    settings.agent_token_hashes = f"{digest(SECRET)},{digest(OTHER_SECRET)}"
    assert settings.agent_token_hashes not in repr(settings)
    assert digest(SECRET) not in repr(settings)
    with TestClient(create_app(settings)) as client:
        for secret in (SECRET, OTHER_SECRET):
            assert client.get("/api/projects", headers={"Authorization": f"Bearer {secret}"}).status_code == 200
    settings.agent_token_hashes = digest(OTHER_SECRET)
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/projects", headers=HEADERS).status_code == 401
        assert client.get("/api/projects", headers={"Authorization": f"Bearer {OTHER_SECRET}"}).status_code == 200
    settings.agent_token_hashes = ""
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/projects", headers=HEADERS).status_code == 401


def test_missing_wrong_and_malformed_credentials(client):
    for value in (None, "Bearer wrong", "Bearer", "Bearer ", "Basic " + SECRET,
                  "Bearer " + SECRET + " extra", "Bearer  " + SECRET):
        headers = {} if value is None else {"Authorization": value}
        assert client.get("/api/projects", headers=headers).status_code == 401
    assert client.get("/api/projects", headers={"Authorization": f"bearer {SECRET}"}).status_code == 200


def test_cookie_session_stays_independent_and_keeps_writes(client):
    assert client.get("/api/session", headers=HEADERS).json() == {
        "authenticated": False, "auth_required": True}
    assert client.post("/api/login", json={"password": PASSWORD}).status_code == 200
    assert client.get("/api/session").json()["authenticated"] is True
    assert client.get("/api/projects", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/api/projects/1/notes", json={"title": "Humano"}).status_code == 201
    assert client.post("/api/logout").status_code == 200
    assert client.get("/api/projects").status_code == 401


def test_no_password_without_bearer_keeps_existing_access(settings):
    settings.password_hash = ""
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/projects").status_code == 200
        assert client.get("/api/projects", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.get("/api/projects", headers=HEADERS).status_code == 200
        assert client.get("/api/session", headers=HEADERS).json() == {
            "authenticated": True, "auth_required": False}


def test_bearer_creates_edits_planning_and_notes_with_password_enabled(client):
    base = "/api/projects/1"
    for resource, fields, patch in [
        ("goals", {"title": "Agent goal"}, {"description": "Updated by agent"}),
        ("milestones", {"version": "agent-v2"}, {"description": "Updated by agent"}),
        ("notes", {"title": "Agent note", "link_type": "goal", "link_target": "1"},
         {"content": "Updated by agent"}),
    ]:
        response = client.post(base + "/" + resource, json=fields, headers=HEADERS)
        assert response.status_code == 201, response.text
        id = response.json()["id"]
        response = client.patch(f"{base}/{resource}/{id}", json=patch, headers=HEADERS)
        assert response.status_code == 200, response.text
        row = next(row for row in client.get(base + "/" + resource, headers=HEADERS).json() if row["id"] == id)
        assert all(row[k] == v for k, v in patch.items())
    order = client.get(base + "/goal-order", headers=HEADERS)
    assert order.status_code == 200
    response = client.put(base + "/goal-order", json={"mode": "manual", "revision": order.json()["revision"]}, headers=HEADERS)
    assert response.status_code == 200
    assert client.get(base + "/goal-order", headers=HEADERS).json() == response.json()
    assert client.get("/api/session").json()["authenticated"] is False
    assert "set-cookie" not in response.headers


def test_write_bearer_respects_origin_and_invalid_token_never_uses_cookie(client):
    url = "/api/projects/1/notes"
    assert client.post(url, json={"title": "No cross origin"},
                       headers={**HEADERS, "Origin": "https://evil.example"}).status_code == 403
    assert client.post(url, json={"title": "No cross site"},
                       headers={**HEADERS, "Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert client.post("/api/login", json={"password": PASSWORD}).status_code == 200
    for method, path, body in [
        ("POST", url, {"title": "No fallback"}),
        ("PATCH", "/api/projects/1/goals/1", {"title": "No fallback"}),
        ("PUT", "/api/projects/1/goal-order", {"mode": "manual", "revision": 0}),
    ]:
        response = client.request(method, path, json=body,
                                  headers={"Authorization": "Bearer wrong"})
        assert response.status_code == 401
    assert len(client.get(url, headers=HEADERS).json()) == 1
    for method, path in [
        ("POST", "/api/projects/01/notes"),
        ("POST", "/api/projects/%31/notes"),
        ("POST", "/api/projects/1/notes/"),
        ("PATCH", "/api/projects/1/notes/01"),
        ("PATCH", "/api/projects/1/%6eotes/1"),
        ("PUT", "/api/projects/1/goal-order/"),
    ]:
        response = client.request(method, path, json={}, headers=HEADERS, follow_redirects=False)
        assert response.status_code in {401, 403, 404, 405}
