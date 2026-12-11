"""Goal 36: real HTTP/storage behavior, disposable databases only."""
from fastapi.testclient import TestClient
from app.main import Settings, create_app


def test_create_idea_plan_and_restart_without_git(tmp_path, monkeypatch):
    from app.git_service import GitService
    calls = []
    monkeypatch.setattr(GitService, "sync", lambda *args: calls.append(args))
    settings = Settings(data_dir=tmp_path)
    with TestClient(create_app(settings)) as client:
        response = client.post('/api/projects', json={
            'name': '  Idea / alcance  ', 'description': 'Una idea **sin Git**'})
        assert response.status_code == 201, response.text
        project = response.json()
        assert project['name'] == 'Idea / alcance'
        assert project['description'] == 'Una idea **sin Git**'
        assert project['repo_url'] is None
        assert project['sync_status'] == 'not_configured'
        assert project['sync_error'] is None
        base = f"/api/projects/{project['id']}"
        assert client.get(base).json() == project
        milestone = client.post(base + '/milestones', json={'version': 'v1'}).json()
        goal = client.post(base + '/goals', json={'title': 'Acotar idea', 'milestone_id': milestone['id']}).json()
        for kind, target in [(None, None), ('goal', str(goal['id'])), ('milestone', str(milestone['id']))]:
            body = {'title': 'Alcance', 'content': 'Texto', 'link_type': kind, 'link_target': target}
            assert client.post(base + '/notes', json=body).status_code == 201
        assert len(client.get(base + '/notes').json()) == 3
        assert client.get(base + '/tags').json() == []
        assert client.post(base + '/sync').status_code == 409
        assert client.get(base + '/graph').status_code == 409
        assert client.post('/api/projects/sync').status_code == 202
        assert client.get(base).json() == project
    with TestClient(create_app(settings)) as client:
        assert client.get(base).json() == project
        assert len(client.get(base + '/notes').json()) == 3
    assert calls == []
