"""Exercise the image's actual Uvicorn arguments through an HTTP socket."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

import pytest

from app.security import hash_password


@pytest.mark.parametrize("trusted", [True, False])
def test_image_command_preserves_https_origin_only_for_trusted_proxy(tmp_path, trusted):
    root = Path(__file__).resolve().parents[1]
    command = next(line[4:] for line in (root / "Dockerfile").read_text().splitlines()
                   if line.startswith("CMD "))
    args = json.loads(command)
    assert args[0] == "uvicorn"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    args[args.index("--port") + 1] = str(port)
    args[args.index("--host") + 1] = "127.0.0.1"
    env = dict(os.environ, DATA_DIR=str(tmp_path / "data"),
               BACKUPS_DIR=str(tmp_path / "backups"),
               APP_PASSWORD_HASH=hash_password("proxy-test-only"), COOKIE_SECURE="true",
               GITHUB_TOKEN="", SYNC_INTERVAL_SECONDS="900",
               FORWARDED_ALLOW_IPS="127.0.0.1" if trusted else "192.0.2.1")
    base = f"http://127.0.0.1:{port}"
    public = "https://project-viewer.example"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(path, payload=None, origin=public, cookie=None):
        headers = {"Host": "project-viewer.example", "Origin": origin,
                   "X-Forwarded-Proto": "https", "Content-Type": "application/json"}
        if cookie:
            headers["Cookie"] = cookie
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(base + path, data=data, headers=headers)
        try:
            return opener.open(req, timeout=3)
        except urllib.error.HTTPError as error:
            return error

    with (tmp_path / "server.log").open("w+") as log:
        process = subprocess.Popen([sys.executable, "-m", *args], cwd=root, env=env,
                                   stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if process.poll() is not None:
                    log.seek(0)
                    pytest.fail(log.read())
                try:
                    with request("/api/health") as response:
                        if response.status == 200:
                            break
                except OSError:
                    pass
                time.sleep(0.1)
            else:
                pytest.fail("Uvicorn did not become ready")
            with request("/api/login", {"password": "proxy-test-only"}) as response:
                assert response.status == (200 if trusted else 403)
                if trusted:
                    cookie_header = response.headers["Set-Cookie"]
                    assert "secure" in cookie_header.lower()
                    assert "httponly" in cookie_header.lower()
                    cookie = cookie_header.split(";", 1)[0]
            if trusted:
                with request("/api/session", cookie=cookie) as response:
                    assert json.load(response)["authenticated"] is True
                with request("/api/login", {}, origin="https://evil.example") as response:
                    assert response.status == 403
        finally:
            process.terminate()
            process.wait(timeout=10)
