"""Read-only account discovery; never follow redirects or return raw GitHub diagnostics."""
import json
import re
import socket
import threading
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.git_service import validate_github_url
from app.models import Project

MAX_RESPONSE = 4 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_repositories(token, page, private_only, affiliation):
    params = urlencode({"page": page, "per_page": 50, "visibility": "private" if private_only else "all",
                        "affiliation": affiliation, "sort": "full_name", "direction": "asc"})
    request = Request("https://api.github.com/user/repos?" + params, headers={
        "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "Project-Viewer/0.1",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise ValueError("Oversized response")
            records = json.loads(raw)
            if not isinstance(records, list) or len(records) > 50:
                raise ValueError("Invalid collection")
            result = []
            for repo in records:
                full_name = repo["full_name"]
                url = validate_github_url("https://github.com/" + full_name)
                if type(repo["id"]) is not int or type(repo["private"]) is not bool:
                    raise ValueError("Invalid repository")
                result.append({"id": repo["id"], "full_name": full_name,
                               "description": repo.get("description"), "private": repo["private"],
                               "archived": bool(repo.get("archived", False)),
                               "default_branch": repo.get("default_branch"), "url": url})
            has_more = any(re.search(r'rel="?next"?', part) for part in
                           response.headers.get("Link", "").split(","))
            return result, has_more
    except HTTPError as exc:
        status = exc.code
        exc.close()
        if status == 401:
            raise HTTPException(502, "GitHub rechazó el token. Comprueba su validez y caducidad.") from None
        if status in (403, 429):
            raise HTTPException(503, "GitHub limitó o denegó el acceso. Revisa permisos, SSO y límites de API.") from None
        raise HTTPException(502, "No se pudo consultar GitHub; no se siguen redirecciones.") from None
    except (URLError, socket.timeout, OSError, ValueError, KeyError, TypeError):
        raise HTTPException(502, "No se pudo obtener una respuesta válida de GitHub.") from None


def github_router(app, require_auth, token):
    router = APIRouter(prefix="/api/github", dependencies=[Depends(require_auth)])
    lock = threading.Lock()

    @router.get("/repos")
    def repositories(page: int = Query(1, ge=1, le=100000), private_only: bool = True,
                     affiliation: Literal["owner", "owner,collaborator,organization_member"] = "owner"):
        if not token:
            raise HTTPException(409, "Configura GITHUB_TOKEN en el servidor para explorar tu cuenta")
        if not lock.acquire(blocking=False):
            raise HTTPException(429, "Ya hay una consulta GitHub en curso; inténtalo de nuevo")
        try:
            repositories, has_more = fetch_repositories(token, page, private_only, affiliation)
        finally:
            lock.release()
        with Session(app.state.engine) as db:
            existing = {url.lower() for url in db.scalars(select(Project.repo_url))}
        return {"repositories": [{**r, "added": r["url"].lower() in existing} for r in repositories],
                "page": page, "has_more": has_more}

    return router
