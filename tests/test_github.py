import io
import json
import urllib.error
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import Project


def test_github_discovery_requires_token(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path, github_token=""))) as client:
        response = client.get("/api/github/repos")
        assert response.status_code == 409
        assert "GITHUB_TOKEN" in response.json()["detail"]


def test_discovery_paginates_server_side_without_importing(tmp_path, monkeypatch):
    from app import github

    observed = []

    class Response(io.BytesIO):
        headers = {"Link": '<https://api.github.com/user/repos?page=3>; rel="next"'}

    class Opener:
        def open(self, request, timeout):
            observed.append(request)
            assert request.get_header("Authorization") == "Bearer fake-test-only"
            assert timeout == 15
            return Response(json.dumps([{
                "id": 9, "full_name": "owner/private", "description": "My private repo",
                "private": True, "archived": False, "default_branch": "main",
            }]).encode())

    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    app = create_app(Settings(data_dir=tmp_path, github_token="fake-test-only"))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(Project(name="private", repo_url="https://github.com/owner/private.git"))
            db.commit()
        response = client.get("/api/github/repos?page=2&private_only=true&affiliation=owner")
        assert response.status_code == 200
        result = response.json()
        assert result["page"] == 2 and result["has_more"] is True
        assert result["repositories"][0]["url"] == "https://github.com/owner/private.git"
        assert result["repositories"][0]["added"] is True
        assert "fake-test-only" not in response.text
        assert len(client.get("/api/projects").json()) == 1
        assert "visibility=private" in observed[0].full_url
        assert "affiliation=owner" in observed[0].full_url
        assert client.get("/api/github/repos?page=0").status_code == 422
        assert client.get("/api/github/repos?affiliation=evil").status_code == 422


@pytest.mark.parametrize("status,expected", [(401, 502), (403, 503), (429, 503), (302, 502), (500, 502)])
def test_github_failures_do_not_leak_token_or_upstream_body(tmp_path, monkeypatch, status, expected):
    from app import github

    class Opener:
        def open(self, request, timeout):
            raise urllib.error.HTTPError(request.full_url, status, "fake-test-token", {},
                                         io.BytesIO(b"secret upstream response"))

    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    with TestClient(create_app(Settings(data_dir=tmp_path, github_token="fake-test-token"))) as client:
        response = client.get("/api/github/repos")
        assert response.status_code == expected
        assert "fake-test-token" not in response.text
        assert "upstream" not in response.text
        assert response.headers["cache-control"] == "no-store"


def test_discovery_protected_by_app_password(tmp_path):
    from app.security import hash_password

    with TestClient(create_app(Settings(data_dir=tmp_path, password_hash=hash_password("only-test")))) as client:
        assert client.get("/api/github/repos").status_code == 401


def test_redirect_handler_never_forwards_credentials():
    from app.github import NoRedirect

    assert NoRedirect().redirect_request(None, None, 302, "redirect", {}, "https://evil.example") is None


def test_repository_creation_metadata_is_bounded_authenticated_and_utc(monkeypatch):
    from app import github

    class Response(io.BytesIO):
        def read(self, size=-1):
            assert size == github.MAX_RESPONSE + 1
            return super().read(size)

    class Opener:
        def open(self, request, timeout):
            assert request.full_url == "https://api.github.com/repos/owner/repo"
            assert request.get_header("Authorization") == "Bearer fake-test-token"
            assert timeout == 15
            return Response(b'{"created_at":"2012-01-02T03:04:05+02:00"}')

    def opener(handler):
        assert isinstance(handler, github.NoRedirect)
        return Opener()

    monkeypatch.setattr(github, "build_opener", opener)
    assert github.fetch_repository_created_at("https://github.com/owner/repo.git", "fake-test-token") == (
        datetime(2012, 1, 2, 1, 4, 5, tzinfo=timezone.utc))


@pytest.mark.parametrize("body", [b'{}', b'[]', b'not-json', b'{"created_at":null}',
    b'{"created_at":"bad"}', b'{"created_at":"2020-01-01T00:00:00"}', b'\xff', b'x' * 33])
def test_repository_creation_invalid_metadata_is_optional(monkeypatch, body):
    from app import github

    class Opener:
        def open(self, request, timeout):
            assert request.get_header("Authorization") is None
            return io.BytesIO(body)

    monkeypatch.setattr(github, "MAX_RESPONSE", 32)
    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    assert github.fetch_repository_created_at("https://github.com/owner/repo", "") is None


@pytest.mark.parametrize("failure", [302, 401, 403, 404, 429, 500, "timeout", "network", "incomplete"])
def test_repository_creation_http_failure_is_optional(monkeypatch, failure):
    from app import github

    body = io.BytesIO(b"secret upstream body")

    class Opener:
        def open(self, request, timeout):
            if failure == "timeout":
                raise TimeoutError("secret token")
            if failure == "network":
                raise urllib.error.URLError("secret token")
            if failure == "incomplete":
                from http.client import IncompleteRead
                raise IncompleteRead(b"secret token")
            raise urllib.error.HTTPError(request.full_url, failure, "secret token", {}, body)

    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    assert github.fetch_repository_created_at("https://github.com/owner/repo", "fake-test-token") is None
    if isinstance(failure, int):
        assert body.closed
