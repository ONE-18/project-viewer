import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import Settings, create_app
from app.models import LoginSession
from app.security import hash_password, token_digest, verify_password


def test_hash_validation_and_password_verification(tmp_path):
    encoded = hash_password("example-only")
    assert verify_password("example-only", encoded)
    assert not verify_password("wrong", encoded)
    assert not verify_password("wrong", "broken")
    assert hash_password("example-only") != encoded
    with pytest.raises(ValueError):
        create_app(Settings(data_dir=tmp_path, password_hash="scrypt$" + "z" * 32 + "$" + "z" * 128))


def test_expired_and_forged_sessions_and_login_throttle(tmp_path):
    settings = Settings(data_dir=tmp_path, password_hash=hash_password("example-only"))
    app = create_app(settings)
    with TestClient(app) as client:
        with Session(app.state.engine) as db:
            db.add(LoginSession(digest=token_digest("expired"), expires_at=time.time() - 1))
            db.commit()
        for token in ("expired", "forged"):
            client.cookies.set("pv_session", token)
            assert client.get("/api/projects").status_code == 401
        for _ in range(10):
            assert client.post("/api/login", json={"password": "wrong"}).status_code == 401
        assert client.post("/api/login", json={"password": "wrong"}).status_code == 429
