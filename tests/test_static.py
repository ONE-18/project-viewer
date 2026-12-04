from fastapi.testclient import TestClient

from app.main import Settings, create_app


def test_static_root_missing_asset_and_api_stay_distinct(tmp_path):
    static = tmp_path / "dist"
    static.mkdir()
    (static / "index.html").write_text("<!doctype html><title>Project Viewer</title>")
    with TestClient(create_app(Settings(data_dir=tmp_path / "data", static_dir=static))) as client:
        assert "Project Viewer" in client.get("/").text
        assert client.get("/missing.js").status_code == 404
        assert client.get("/api/missing").status_code == 404
        assert client.get("/api/health").headers["cache-control"] == "no-store"
        assert client.get("/").headers["x-frame-options"] == "DENY"
        assert client.post("/api/logout", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
