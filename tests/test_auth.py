from fastapi.testclient import TestClient


def test_password_login_logout_and_restart(tmp_path):
    from app.main import Settings, create_app
    from app.security import hash_password

    settings = Settings(data_dir=tmp_path, password_hash=hash_password("test-password-only"))
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/projects").status_code == 401
        assert client.get("/api/session").json() == {
            "authenticated": False, "auth_required": True
        }
        assert client.post("/api/login", json={"password": "wrong"}).status_code == 401
        assert client.post("/api/login", json={"password": "test-password-only"},
                           headers={"Origin": "https://evil.example"}).status_code == 403
        response = client.post("/api/login", json={"password": "test-password-only"})
        assert response.status_code == 200
        cookie = client.cookies.get("pv_session")
        assert "httponly" in response.headers["set-cookie"].lower()
        assert "samesite=strict" in response.headers["set-cookie"].lower()
        assert client.get("/api/projects").status_code == 200
    with TestClient(create_app(settings)) as client:
        client.cookies.set("pv_session", cookie)
        assert client.get("/api/projects").status_code == 200
        assert client.post("/api/logout").status_code == 200
        client.cookies.set("pv_session", cookie)
        assert client.get("/api/projects").status_code == 401
