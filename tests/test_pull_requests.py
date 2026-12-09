import io
import json
import urllib.error

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.models import Base, Project
from app.sync import SyncManager
from datetime import datetime, timezone


@pytest.mark.parametrize("failure", [302, 401, 403, 429, 500, "timeout", "network", "incomplete"])
def test_fetch_failures_are_sanitized(monkeypatch, failure):
    from app import pull_requests as pr

    body = io.BytesIO(b"SECRET upstream")

    class Opener:
        def open(self, request, timeout):
            if failure == "timeout":
                raise TimeoutError("SECRET")
            if failure == "network":
                raise urllib.error.URLError("SECRET")
            if failure == "incomplete":
                from http.client import IncompleteRead
                raise IncompleteRead(b"SECRET")
            raise urllib.error.HTTPError(request.full_url, failure, "SECRET", {}, body)

    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    with pytest.raises(pr.PullRequestError) as caught:
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "SECRET")
    assert "SECRET" not in str(caught.value)
    if isinstance(failure, int):
        assert body.closed


@pytest.mark.parametrize("change", [
    {"merge_commit_sha": "short"}, {"number": True}, {"number": -1},
    {"html_url": "javascript:alert(1)"}, {"html_url": "https://evil.test/pull/7"},
    {"html_url": "https://github.com/other/repo/pull/7"},
    {"merged_at": "2026-01-01T00:00:00"}, {"head": None}, {"title": "x" * 1001},
    {"head": {"ref": "feature", "sha": "invalid"}},
])
def test_invalid_merged_records_abort_the_whole_fetch(monkeypatch, change):
    from app import pull_requests as pr

    class Response(io.BytesIO):
        headers = {}

    class Opener:
        def open(self, *_args, **_kwargs):
            return Response(json.dumps([record(), record(**change)]).encode())

    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "")


@pytest.mark.parametrize("body", [b'{}', b'null', b'not-json', b'\\xff', b'x' * 257])
def test_invalid_or_oversized_collections_are_rejected(monkeypatch, body):
    from app import pull_requests as pr

    class Response(io.BytesIO):
        headers = {}

    class Opener:
        def open(self, request, timeout):
            assert request.get_header("Authorization") is None
            return Response(body)

    monkeypatch.setattr(pr, "MAX_RESPONSE", 256)
    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "")


def test_pagination_deadline_and_repository_validation(monkeypatch):
    from app import pull_requests as pr

    calls = []

    class Response(io.BytesIO):
        headers = {"Link": '<https://api.github.com/ignored>; rel="next"'}

    class Opener:
        def open(self, *_args, **_kwargs):
            calls.append(1)
            return Response(b'[]')

    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    monkeypatch.setattr(pr, "MAX_PAGES", 2)
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "")
    assert len(calls) == 2
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://user:SECRET@github.com/owner/repo", "")
    assert len(calls) == 2
    times = iter([0, 61])
    monkeypatch.setattr(pr.time, "monotonic", lambda: next(times))
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "")
    assert len(calls) == 2


def test_response_read_deadline_is_checked_between_network_chunks(monkeypatch):
    from app import pull_requests as pr

    clock = [0]

    class Response(io.BytesIO):
        headers = {}

        def read1(self, size=-1):
            assert 0 < size <= 65536
            clock[0] = 61
            return super().read1(size)

    class Opener:
        def open(self, *_args, **_kwargs):
            return Response(b'[]')

    monkeypatch.setattr(pr.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    with pytest.raises(pr.PullRequestError):
        pr.fetch_merged_pull_requests("https://github.com/owner/repo", "")


def record(number=7, **overrides):
    return {"number": number, "title": "Cambio integrado", "merged_at": "2026-01-02T03:04:05Z",
            "merge_commit_sha": "a" * 40, "html_url": f"https://github.com/owner/repo/pull/{number}",
            "head": {"ref": "feature/deleted", "sha": "b" * 40}, "base": {"ref": "main"}, **overrides}


def test_fetches_all_pages_and_only_merged_exact_shas(monkeypatch):
    from app import pull_requests as pr

    calls = []

    class Response(io.BytesIO):
        def __init__(self, records, more):
            super().__init__(json.dumps(records).encode())
            # Never follow upstream Link URLs, even if they name another host.
            self.headers = {"Link": '<https://evil.test/token>; rel="next"' if more else ""}

        def read1(self, size=-1):
            assert 0 < size <= min(65536, pr.MAX_RESPONSE + 1)
            return super().read1(size)

    class Opener:
        def open(self, request, timeout):
            calls.append(request.full_url)
            assert request.get_header("Authorization") == "Bearer test-only"
            assert request.get_header("X-github-api-version") == "2022-11-28"
            assert 0 < timeout <= 15
            return Response([record(), record(8, merged_at=None)], True) if len(calls) == 1 else Response([record(9)], False)

    def opener(handler):
        assert handler.redirect_request(None, None, 302, "", {}, "https://evil.test") is None
        return Opener()

    monkeypatch.setattr(pr, "build_opener", opener)
    result = pr.fetch_merged_pull_requests("https://github.com/owner/repo.git", "test-only")
    assert [r["number"] for r in result] == [7, 9]
    assert result[0]["merge_commit_sha"] == "a" * 40
    assert result[0]["head_sha"] == "b" * 40
    assert result[0]["head_ref"] == "feature/deleted"
    assert result[0]["base_ref"] == "main"
    assert result[0]["merged_at"] == datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    assert all(url.startswith("https://api.github.com/repos/owner/repo/pulls?") for url in calls)
    assert "page=2" in calls[1]
    assert "state=closed" in calls[0]


def test_sync_persists_cache_and_preserves_it_on_github_failure(tmp_path, monkeypatch):
    from app import pull_requests as pr
    from app.models import PullRequest, PullRequestCache

    engine = create_engine(f"sqlite:///{tmp_path / 'cache.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Project(name="repo", repo_url="https://github.com/owner/repo.git"))
        db.commit()

    class Service:
        def sync(self, *_):
            return {"default_branch": "main"}

    rows = [{"number": 7, "title": "Cambio", "merge_commit_sha": "a" * 40,
             "url": "https://github.com/owner/repo/pull/7", "head_ref": "gone", "base_ref": "main",
             "merged_at": datetime(2026, 1, 1, tzinfo=timezone.utc)}]
    monkeypatch.setattr(pr, "fetch_merged_pull_requests", lambda *_: rows)
    manager = SyncManager(engine, Service(), github_token="test-only")
    manager.enqueue(1)
    manager.shutdown()
    with Session(engine) as db:
        assert db.get(Project, 1).sync_status == "ready"
        assert db.get(PullRequest, (1, 7)).title == "Cambio"
        state = db.get(PullRequestCache, 1)
        checked_at = state.updated_at
        assert checked_at and not state.stale and state.error is None

    def failure(*_):
        raise pr.PullRequestError("SECRET upstream diagnostics")

    monkeypatch.setattr(pr, "fetch_merged_pull_requests", failure)
    manager = SyncManager(engine, Service(), github_token="test-only")
    manager.enqueue(1)
    manager.shutdown()
    with Session(engine) as db:
        assert db.get(Project, 1).sync_status == "ready"
        assert db.get(Project, 1).sync_error is None
        assert db.get(PullRequest, (1, 7)).title == "Cambio"
        state = db.get(PullRequestCache, 1)
        assert state.stale and state.updated_at == checked_at
        assert "SECRET" not in state.error

    monkeypatch.setattr(pr, "fetch_merged_pull_requests", lambda *_: [])
    manager = SyncManager(engine, Service(), github_token="test-only")
    manager.enqueue(1)
    manager.shutdown()
    with Session(engine) as db:
        assert list(db.scalars(select(PullRequest))) == []
        assert not db.get(PullRequestCache, 1).stale
    engine.dispose()
    reopened = create_engine(f"sqlite:///{tmp_path / 'cache.sqlite3'}")
    with Session(reopened) as db:
        assert db.get(PullRequestCache, 1).updated_at is not None
        assert not db.get(PullRequestCache, 1).stale
    reopened.dispose()


def test_partial_fetch_failure_keeps_persistent_rows(tmp_path, monkeypatch):
    from app import pull_requests as pr
    from app.models import PullRequest, PullRequestCache

    engine = create_engine(f"sqlite:///{tmp_path / 'partial.sqlite3'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Project(id=1, name="repo", repo_url="https://github.com/owner/repo.git"))
        db.commit()
        db.add(PullRequest(project_id=1, number=99, title="Anterior", merge_commit_sha="f" * 40,
                           url="https://github.com/owner/repo/pull/99", head_ref="old",
                           base_ref="main", merged_at=datetime(2025, 1, 1)))
        db.commit()

    class Response(io.BytesIO):
        headers = {"Link": '<https://evil.test>; rel="next"'}

    class Opener:
        def open(self, request, timeout):
            if "page=2" in request.full_url:
                raise TimeoutError("SECRET")
            return Response(json.dumps([record()]).encode())

    monkeypatch.setattr(pr, "build_opener", lambda *_: Opener())
    pr.refresh_cache(engine, 1, "https://github.com/owner/repo", "")
    with Session(engine) as db:
        assert db.get(PullRequest, (1, 99)).title == "Anterior"
        assert db.get(PullRequest, (1, 7)) is None
        assert db.get(PullRequestCache, 1).stale
    engine.dispose()


def test_api_enriches_only_matching_commits_and_isolates_projects(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import Settings, create_app
    from app.git_service import GitService
    from app.models import PullRequest, PullRequestCache

    monkeypatch.setattr(GitService, "graph", lambda *_: {
        "commits": [{"sha": "a" * 40, "parents": ["b" * 40]},
                    {"sha": "b" * 40, "parents": []}],
        "branches": ["main"], "tags": [], "truncated": False})
    monkeypatch.setattr(GitService, "detail", lambda *_: {
        "sha": "a" * 40, "parents": ["b" * 40], "files": []})
    app = create_app(Settings(data_dir=tmp_path, github_token=""))
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            for i in [1, 2]:
                db.add(Project(id=i, name=f"repo{i}", repo_url=f"https://github.com/owner/repo{i}.git",
                               sync_status="ready", last_synced_at=datetime.now(timezone.utc)))
            db.commit()
            db.add(PullRequest(project_id=1, number=7, merge_commit_sha="a" * 40,
                               title="Cambio", url="https://github.com/owner/repo1/pull/7",
                               head_ref="deleted", head_sha="b" * 40, base_ref="main", merged_at=datetime(2026, 1, 1)))
            db.add(PullRequestCache(project_id=1, stale=True, error="PR desactualizadas",
                                    updated_at=datetime(2026, 1, 2)))
            db.commit()
        first = client.get("/api/projects/1/graph").json()
        assert len(first["commits"]) == 2
        assert first["commits"][0]["parents"] == ["b" * 40]
        assert first["commits"][0]["pull_requests"][0]["number"] == 7
        assert first["commits"][1]["pull_requests"] == []
        assert first["pull_request_cache"]["stale"]
        assert first["pull_request_cache"]["updated_at"].endswith("+00:00")
        detail = client.get("/api/projects/1/commits/" + "a" * 40).json()
        assert detail["pull_requests"] == first["commits"][0]["pull_requests"]
        assert detail["pull_requests"][0]["head_ref"] == "deleted"
        assert detail["pull_requests"][0]["head_sha"] == "b" * 40
        assert detail["pull_requests"][0]["merged_at"] == "2026-01-01T00:00:00+00:00"
        second = client.get("/api/projects/2/graph").json()
        assert second["commits"][0]["pull_requests"] == []
        assert second["pull_request_cache"]["stale"]
        assert client.get("/api/projects/999/graph").status_code == 404
        with Session(app.state.engine) as db:
            db.delete(db.get(Project, 1))
            db.commit()
            assert db.get(PullRequest, (1, 7)) is None
            assert db.get(PullRequestCache, 1) is None
