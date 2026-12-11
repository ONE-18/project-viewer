import pytest
from fastapi.testclient import TestClient
from app.main import Settings, create_app


@pytest.mark.parametrize('body', [{}, {'name': ''}, {'name': '  '}, {'name': '.'}, {'name': '..'}, {'name': 'x'*201}, {'name': 'bad\nname'}, {'name': 'Idea', 'url': ''}, {'name': 'Idea', 'description': 'x'*20001}])
def test_invalid_idea_payloads(tmp_path, body):
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        assert client.post('/api/projects', json=body).status_code == 422
        assert client.get('/api/projects').json() == []


def test_name_collisions_and_github_import_with_ideas(tmp_path, monkeypatch):
    from app.git_service import GitService
    monkeypatch.setattr('app.github.account_repositories', lambda *_: [])
    monkeypatch.setattr(GitService, 'sync', lambda *_: {'default_branch': 'main'})
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        assert client.post('/api/projects', json={'name': 'Idea'}).status_code == 201
        assert client.post('/api/projects', json={'name': ' Idea '}).status_code == 409
        assert client.post('/api/projects', json={'url': 'https://github.com/owner/Idea'}).status_code == 409
        assert client.post('/api/projects', json={'url': 'https://github.com/owner/repo'}).status_code == 201
        assert client.post('/api/projects', json={'name': 'repo'}).status_code == 409
        # This handler enumerates local repository URLs even with no token.
        response = client.post('/api/github/account-preview', json={'url': 'https://github.com/owner'})
        assert response.status_code != 500


def test_git_only_actions_reject_without_touching_git(tmp_path, monkeypatch):
    from app.git_service import GitService
    def unexpected(*_args, **_kwargs):
        pytest.fail('Git accessed for a project without a repository')
    monkeypatch.setattr(GitService, 'sync', unexpected)
    monkeypatch.setattr(GitService, 'graph', unexpected)
    monkeypatch.setattr(GitService, 'detail', unexpected)
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        project = client.post('/api/projects', json={'name': 'Idea'}).json()
        base = f"/api/projects/{project['id']}"
        assert client.post(base + '/milestones', json={'version': 'v1', 'tag_name': 'v1'}).status_code == 422
        for kind, target in [('commit', 'a'*40), ('branch', 'main')]:
            assert client.post(base + '/notes', json={'title': 'Git', 'link_type': kind, 'link_target': target}).status_code == 409
        assert client.get(base + '/commits/' + 'a'*40).status_code == 409
        assert client.app.state.sync_manager.enqueue(project['id']) is False
        assert client.get(base).json()['sync_status'] == 'not_configured'
