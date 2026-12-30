"""Read-only account discovery; never follow redirects or return raw GitHub diagnostics."""
import json
from datetime import datetime, timezone
from http.client import HTTPException as HTTPClientError
import re
import socket
import threading
import secrets
import time
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.git_service import validate_github_url
from app.models import Project
from app.projects import serialize

MAX_RESPONSE = 4 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_repository_created_at(url: str, token: str) -> datetime | None:
    """Best-effort upstream creation date; failures never become sync diagnostics."""
    try:
        canonical = validate_github_url(url)
        full_name = canonical.removeprefix("https://github.com/").removesuffix(".git")
        request = Request("https://api.github.com/repos/" + full_name, headers={
            **({"Authorization": "Bearer " + token} if token else {}),
            "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
            "User-Agent": "Project-Viewer/0.1",
        })
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                return None
            record = json.loads(raw)
            if not isinstance(record, dict) or not isinstance(record.get("created_at"), str):
                return None
            created = datetime.fromisoformat(record["created_at"])
            return created.astimezone(timezone.utc) if created.tzinfo is not None else None
    except HTTPError as exc:
        exc.close()
    except (URLError, OSError, HTTPClientError, ValueError, TypeError, OverflowError):
        pass
    return None


def fetch_repositories(token, page, private_only, affiliation, account=None):
    params = urlencode({"page": page, "per_page": 50, "visibility": "private" if private_only else "all",
                        "affiliation": affiliation, "sort": "full_name", "direction": "asc"})
    endpoint = f"/users/{account}/repos" if account else "/user/repos"
    if account:
        params = urlencode({"page": page, "per_page": 50, "type": "owner", "sort": "full_name"})
    request = Request("https://api.github.com" + endpoint + "?" + params, headers={
        **({"Authorization": "Bearer " + token} if token else {}), "Accept": "application/vnd.github+json",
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


def fetch_push_dates(token: str, urls: list[str]) -> dict[str, str]:
    """Best-effort last push per repository; a missing entry means it must be downloaded."""
    wanted = {url.lower(): url for url in urls}
    found: dict[str, str] = {}
    deadline = time.monotonic() + 60
    opener = build_opener(NoRedirect())

    def collect(endpoint, params):
        for page in range(1, 101):
            if time.monotonic() > deadline or len(found) == len(wanted):
                return
            request = Request(f"https://api.github.com{endpoint}?{urlencode({**params, 'per_page': 100, 'page': page})}",
                              headers={**({"Authorization": "Bearer " + token} if token else {}),
                                       "Accept": "application/vnd.github+json",
                                       "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "Project-Viewer/0.1"})
            try:
                with opener.open(request, timeout=15) as response:
                    raw = response.read(MAX_RESPONSE + 1)
                    if len(raw) > MAX_RESPONSE:
                        return
                    for repo in json.loads(raw):
                        key = f"https://github.com/{repo['full_name']}.git".lower()
                        pushed = repo.get("pushed_at")
                        if key in wanted and isinstance(pushed, str) and len(pushed) <= 40:
                            found[key] = pushed
                    if 'rel="next"' not in response.headers.get("Link", ""):
                        return
            except HTTPError as exc:
                exc.close()
                return
            except (URLError, OSError, HTTPClientError, ValueError, KeyError, TypeError, AttributeError):
                return

    if token:
        collect("/user/repos", {"affiliation": "owner,collaborator,organization_member"})
    for owner in sorted({key.split("/")[3] for key in wanted if key not in found}):
        collect(f"/users/{owner}/repos", {"type": "owner"})
    return {wanted[key]: pushed for key, pushed in found.items()}


def account_repositories(token, account):
    result = {}
    deadline = time.monotonic() + 120
    sources = [account] + ([None] if token else [])
    for source in sources:
        for page in range(1, 101):
            if time.monotonic() > deadline:
                raise HTTPException(504, "La enumeración tardó demasiado; no se importó nada")
            records, more = fetch_repositories(token, page, False,
                "owner,collaborator,organization_member", source)
            for record in records:
                if record["full_name"].split("/")[0].lower() == account.lower():
                    result[record["url"].lower()] = record
            if not more:
                break
        else:
            raise HTTPException(422, "La cuenta supera el límite de enumeración; no se importó nada")
    return list(result.values())


class AccountBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(max_length=500)


class ConfirmationBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirmation_id: str = Field(min_length=1, max_length=100)


def github_router(app, require_auth, token):
    router = APIRouter(prefix="/api/github", dependencies=[Depends(require_auth)])
    lock = threading.Lock()
    previews = {}

    @router.post("/account-preview")
    def account_preview(body: AccountBody):
        match = re.fullmatch(r"https://github\.com/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/?", body.url)
        if not match:
            raise HTTPException(422, "Usa https://github.com/cuenta sin parámetros ni credenciales")
        account = match[1]
        if not lock.acquire(blocking=False):
            raise HTTPException(429, "Ya hay una consulta en curso")
        try:
            now = time.monotonic()
            for key in list(previews):
                if previews[key][0] < now:
                    del previews[key]
            records = account_repositories(token, account)
            with Session(app.state.engine) as db:
                existing = {url.lower() for url in db.scalars(select(Project.repo_url)) if url is not None}
            records = [{**r, "added": r["url"].lower() in existing} for r in records]
            confirmation_id = secrets.token_urlsafe(32)
            if len(previews) >= 8:
                del previews[next(iter(previews))]
            previews[confirmation_id] = (time.monotonic() + 600, records)
            already = sum(r["added"] for r in records)
            return {"confirmation_id": confirmation_id, "account": account, "total": len(records),
                    "to_add": len(records) - already, "already_added": already,
                    "private_count": sum(r["private"] for r in records), "repositories": records}
        finally:
            lock.release()

    @router.post("/account-import")
    def account_import(body: ConfirmationBody):
        with lock:
            preview = previews.pop(body.confirmation_id, None)
            if preview is None or preview[0] < time.monotonic():
                raise HTTPException(409, "Confirmación caducada o utilizada; vuelve a analizar la cuenta")
            created = []
            skipped = 0
            with Session(app.state.engine) as db:
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                existing = {url.lower() for url in db.scalars(select(Project.repo_url)) if url is not None}
                idea_names = set(db.scalars(select(Project.name).where(Project.repo_url.is_(None))))
                for repo in preview[1]:
                    if repo["url"].lower() in existing or repo["full_name"] in idea_names:
                        skipped += 1
                        continue
                    project = Project(name=repo["full_name"], repo_url=repo["url"], sync_status="pending")
                    db.add(project)
                    db.flush()
                    created.append(serialize(project))
                    existing.add(repo["url"].lower())
                db.commit()
            for project in created:
                app.state.sync_manager.enqueue(project["id"])
            return {"created": len(created), "skipped": skipped, "projects": created}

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
            existing = {url.lower() for url in db.scalars(select(Project.repo_url)) if url is not None}
        return {"repositories": [{**r, "added": r["url"].lower() in existing} for r in repositories],
                "page": page, "has_more": has_more}

    return router
