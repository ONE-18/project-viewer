"""PR network calls are opt-in: suites use synthetic metadata, never user tokens."""
import pytest


@pytest.fixture(autouse=True)
def offline_pull_request_metadata(monkeypatch, request):
    if request.node.module.__name__.endswith("test_pull_requests"):
        return
    monkeypatch.setattr("app.pull_requests.fetch_merged_pull_requests", lambda *_: [])
