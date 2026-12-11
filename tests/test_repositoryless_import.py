from fastapi.testclient import TestClient
from app.main import Settings, create_app


def test_account_import_does_not_create_ambiguous_idea_route(tmp_path, monkeypatch):
    from app import github
    from app.git_service import GitService
    monkeypatch.setattr(GitService, 'sync', lambda *_: {'default_branch': 'main'})
    monkeypatch.setattr(github, 'account_repositories', lambda *_: [
        {'url': 'https://github.com/owner/idea.git', 'full_name': 'owner/idea', 'private': False},
        {'url': 'https://github.com/owner/other.git', 'full_name': 'owner/other', 'private': False},
    ])
    with TestClient(create_app(Settings(data_dir=tmp_path))) as client:
        idea = client.post('/api/projects', json={'name': 'owner/idea'}).json()
        preview = client.post('/api/github/account-preview', json={'url': 'https://github.com/owner'}).json()
        imported = client.post('/api/github/account-import', json={'confirmation_id': preview['confirmation_id']})
        assert imported.status_code == 200
        assert imported.json()['created'] == 1
        assert imported.json()['skipped'] == 1
        assert client.get(f"/api/projects/{idea['id']}").json() == idea
