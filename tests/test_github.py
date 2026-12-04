import io
import json
import urllib.error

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
