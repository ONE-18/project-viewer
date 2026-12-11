import pytest
import json
from fastapi.testclient import TestClient
from app.main import Settings, create_app


def test_repositoryless_backup_roundtrip_and_repeat_import(tmp_path):
    backup_dir = tmp_path / 'backups'
    backup_dir.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / 'source', backups_dir=backup_dir))) as source:
        project = source.post('/api/projects', json={'name': 'Idea', 'description': '**Alcance**'}).json()
        base = f"/api/projects/{project['id']}"
        goal = source.post(base + '/goals', json={'title': 'Definir'}).json()
        source.post(base + '/notes', json={'title': 'Detalle', 'content': 'Texto', 'link_type': 'goal', 'link_target': str(goal['id'])})
        name = source.post('/api/backups/export').json()['name']
        data = json.loads((backup_dir / name).read_text())
        assert data['projects'][0]['description'] == '**Alcance**'
        assert data['projects'][0]['repo_url'] is None
    with TestClient(create_app(Settings(data_dir=tmp_path / 'destination', backups_dir=backup_dir))) as destination:
        for expected in [1, 0]:
            preview = destination.post('/api/backups/preview', json={'name': name})
            assert preview.status_code == 200, preview.text
            response = destination.post('/api/backups/import', json={'confirmation_id': preview.json()['confirmation_id']})
            assert response.status_code == 200, response.text
            assert response.json()['created']['projects'] == expected
        restored = destination.get('/api/projects').json()[0]
        assert restored['description'] == '**Alcance**'
        assert restored['sync_status'] == 'not_configured'
        assert restored['repo_url'] is None
        notes = destination.get(f"/api/projects/{restored['id']}/notes").json()
        assert notes[0]['content'] == 'Texto'
        goals = destination.get(f"/api/projects/{restored['id']}/goals").json()
        assert notes[0]['link_target'] == str(goals[0]['id'])


@pytest.mark.parametrize('idea_first', [True, False])
def test_same_backup_idea_repository_name_collision_skips_whole_project(tmp_path, monkeypatch, idea_first):
    monkeypatch.setattr('app.sync.SyncManager.enqueue', lambda *_: True)
    directory = tmp_path / 'backups'
    directory.mkdir()
    projects = [
        {'id': 10, 'name': 'Idea', 'repo_url': None, 'created_at': '2026-01-01T00:00:00Z'},
        {'id': 20, 'name': 'Idea', 'repo_url': 'https://github.com/owner/repo.git', 'created_at': '2026-01-01T00:00:00Z'},
    ]
    if not idea_first:
        projects.reverse()
    data = {'version': 1, 'created_at': '2026-01-01T00:00:00Z', 'projects': projects,
            'goals': [{'id': p['id'], 'project_id': p['id'], 'title': str(p['id']),
                       'description': '', 'status': 'pending', 'target_date': None,
                       'milestone_id': None} for p in projects], 'milestones': [], 'notes': []}
    (directory / 'collision.json').write_text(json.dumps(data))
    with TestClient(create_app(Settings(data_dir=tmp_path / 'data', backups_dir=directory))) as client:
        preview = client.post('/api/backups/preview', json={'name': 'collision.json'})
        assert preview.status_code == 200, preview.text
        assert preview.json()['to_add'] == {'projects': 1, 'goals': 1, 'milestones': 0, 'notes': 0, 'handoffs': 0}
        imported = client.post('/api/backups/import', json={'confirmation_id': preview.json()['confirmation_id']})
        assert imported.status_code == 200, imported.text
        assert imported.json()['created'] == preview.json()['to_add']
        restored = client.get('/api/projects').json()
        assert len(restored) == 1
        assert restored[0]['repo_url'] == projects[0]['repo_url']
        goals = client.get(f"/api/projects/{restored[0]['id']}/goals").json()
        assert [g['title'] for g in goals] == [str(projects[0]['id'])]


def test_same_backup_repositories_keep_legacy_duplicate_names(tmp_path, monkeypatch):
    from app.backups import Backup, selection
    from app.models import Base
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy-names.sqlite3'}")
    Base.metadata.create_all(engine)
    backup = Backup.model_validate_json(json.dumps({
        'version': 1, 'created_at': '2026-01-01T00:00:00Z',
        'projects': [{'id': i, 'name': 'repo', 'repo_url': f'https://github.com/owner{i}/repo.git',
                      'created_at': '2026-01-01T00:00:00Z'} for i in [1, 2]],
        'goals': [], 'milestones': [], 'notes': []}))
    with Session(engine) as db:
        ids, _, counts = selection(db, backup)
        assert ids == {1, 2}
        assert counts['projects'] == 2
    engine.dispose()
