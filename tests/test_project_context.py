"""Context export on disposable storage; no Git, external services or original chat."""
from test_handoffs import BODY, HEADERS, client as handoff_client

client = handoff_client


def test_context_selected_sources_and_read_only(client):
    base = "/api/projects/1"
    handoff = client.post(base + "/handoffs", headers=HEADERS,
                          json={**BODY, "goal_id": 1, "relevant_note_ids": [1]}).json()
    before = {suffix: client.get(base + suffix, headers=HEADERS).json()
              for suffix in ["", "/goals", "/notes", "/handoffs", "/goal-order"]}
    response = client.get(base + "/context", headers=HEADERS)
    assert response.status_code == 200, response.text
    packet = response.json()
    assert packet["project"]["id"] == 1
    assert packet["handoff"] == handoff
    assert packet["current_goal"] == before["/goals"][0]
    assert packet["notes"][0]["current"] == before["/notes"][0]
    assert packet["notes"][0]["snapshot"] == handoff["relevant_notes"][0]["snapshot"]
    assert "Note 2" not in packet["markdown"]
    assert "/api/projects/1/handoffs/" + str(handoff["id"]) in packet["markdown"]
    assert "Contrasta rama, SHA y cambios locales" in packet["markdown"]
    assert "no contiene ese código" in packet["markdown"]
    assert "declarado" in packet["markdown"]
    assert {s: client.get(base + s, headers=HEADERS).json() for s in before} == before


def test_fidelity_determinism_changes_and_origin_ids_are_not_live_links(client):
    from sqlalchemy.orm import Session
    from app.models import Handoff, HandoffNote, Note
    from app.project_context import compose_context
    body = "# Unicode ñ 🧪\n\n| Criterio | Valor |\n| --- | --- |\n| íntegro | sí |\n\n```python\nprint('ñ')\n```\n" + "fin🧪" * 10000 + "\n"
    client.post("/api/login", json={"password": "human-only"})
    client.patch("/api/projects/1/notes/1", json={"content": body})
    client.post("/api/projects/1/notes", json={"title": "NO INCLUIR", "content": "secreto no seleccionado"})
    h = client.post("/api/projects/1/handoffs", headers=HEADERS,
                    json={**BODY, "goal_id": 1, "relevant_note_ids": [1]}).json()
    client.patch("/api/projects/1/notes/1", json={"content": "Nueva decisión"})
    client.patch("/api/projects/1/goals/1", json={"description": "Nuevos criterios"})
    with Session(client.app.state.engine) as db:
        a = compose_context(db, 1, "2026-12-11T00:00:00+00:00")
        assert a == compose_context(db, 1, "2026-12-11T00:00:00+00:00")
    assert a["notes"][0]["snapshot"]["content"] == body
    assert a["notes"][0]["current"]["content"] == "Nueva decisión"
    assert a["current_goal"]["description"] == "Nuevos criterios"
    assert a["handoff"]["goal_snapshot"]["description"] == "## Criterios\n- Uno"
    assert "\n".join("> " + line for line in body.split("\n")) in a["markdown"]
    assert "NO INCLUIR" not in a["markdown"]
    # Simulate restore: historical source IDs now point at another project's records.
    with Session(client.app.state.engine) as db:
        row = db.get(Handoff, h["id"])
        row.goal_snapshot = {**row.goal_snapshot, "id": 2, "project_id": 99}
        ref = db.query(HandoffNote).filter_by(handoff_id=h["id"]).one()
        ref.snapshot = {**ref.snapshot, "id": 2, "project_id": 99}
        db.commit()
    a = client.get("/api/projects/1/context", headers=HEADERS).json()
    assert a["current_goal"]["id"] == 1
    assert a["notes"][0]["current"]["id"] == 1
    client.delete("/api/projects/1/goals/1")
    client.delete("/api/projects/1/notes/1")
    with Session(client.app.state.engine) as db:
        db.add(Note(id=100, project_id=1, title="No automático", content="No seleccionado"))
        db.commit()
    a = client.get("/api/projects/1/context", headers=HEADERS).json()
    assert a["current_goal"] is None and a["notes"][0]["current"] is None
    assert a["notes"][0]["snapshot"]["id"] == 2
    assert a["notes"][0]["snapshot"]["content"] == body
    assert "Goal 2" not in a["markdown"] and "Note 2" not in a["markdown"]
    assert a["missing"]


def test_absence_ties_and_clean_authorized_reception(client):
    from datetime import datetime
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import Session
    from app.models import Handoff
    empty = client.get("/api/projects/2/context", headers=HEADERS).json()
    assert empty["project"]["repo_url"] is None
    assert empty["handoff"] is None and empty["current_goal"] is None and empty["notes"] == []
    assert "Sin relevo" in empty["markdown"]
    first = client.post("/api/projects/1/handoffs", headers=HEADERS, json=BODY).json()
    second = client.post("/api/projects/1/handoffs", headers=HEADERS,
                         json={**BODY, "state": "Se quedó en revisión", "next_step": "Comprobar rama y SHA"}).json()
    with Session(client.app.state.engine) as db:
        db.get(Handoff, second["id"]).created_at = db.get(Handoff, first["id"]).created_at
        db.commit()
    # A fresh authenticated client without cookies/chat recovers the stopping point.
    with TestClient(client.app) as receiver:
        assert receiver.get("/api/projects/1/context").status_code == 401
        packet = receiver.get("/api/projects/1/context", headers=HEADERS).json()
        assert packet["handoff"]["id"] == second["id"]
        assert packet["handoff"]["declared"]["scope"] == BODY["scope"]
        assert packet["handoff"]["declared"]["state"] == "Se quedó en revisión"
        assert packet["handoff"]["declared"]["next_step"] == "Comprobar rama y SHA"
        assert "Contrasta rama, SHA y cambios locales" in packet["reception"]
        assert datetime.fromisoformat(packet["generated_at"]).utcoffset().total_seconds() == 0


def test_exact_context_auth_and_isolation(client):
    path = "/api/projects/1/context"
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/api/projects/999/context", headers=HEADERS).status_code == 404
    for p in [path + "/", "/api/projects/01/context", "/api/projects/%31/context",
              "/api/projects/1/%63ontext"]:
        assert client.get(p, headers=HEADERS, follow_redirects=False).status_code == 401
    for method in ["POST", "PUT", "PATCH", "DELETE", "HEAD"]:
        assert client.request(method, path, headers=HEADERS).status_code == 401
    client.post("/api/login", json={"password": "human-only"})
    assert client.get(path).status_code == 200
    assert client.get(path, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post(path).status_code == 405
