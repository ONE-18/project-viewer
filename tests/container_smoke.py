"""Run inside the built image: python /checks/container_smoke.py."""
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import urllib.error
import urllib.request

import uvicorn

from app.main import Settings, create_app


def main():
    assert os.getuid() == 10001, "El contenedor debe correr como usuario no root"
    assert Path("/app/frontend/dist/index.html").is_file()
    with tempfile.TemporaryDirectory(prefix="smoke-", dir="/data") as directory:
        config = uvicorn.Config(create_app(Settings(data_dir=Path(directory))),
                                host="127.0.0.1", port=18999, log_level="error")
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.1)
            assert server.started, "La API no ha arrancado"
            with urllib.request.urlopen("http://127.0.0.1:18999/") as response:
                assert b"<html" in response.read()
            with urllib.request.urlopen("http://127.0.0.1:18999/api/projects") as response:
                assert response.read() == b"[]"
            with sqlite3.connect(Path(directory) / "project-viewer.sqlite3") as db:
                assert db.execute("SELECT version_num FROM alembic_version").fetchone() == ("0002",)
            assert (Path(directory) / "repos").is_dir()
            print("OK: UID 10001, frontend, API, SQLite, migraciones y volumen escribible")
        finally:
            server.should_exit = True
            thread.join(timeout=10)


if __name__ == "__main__":
    main()
