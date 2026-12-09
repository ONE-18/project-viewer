"""Bounded read-only PR metadata. Git remains the only source of graph edges."""
import json
import re
import time
from datetime import datetime, timezone
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from app.git_service import validate_github_url

MAX_RESPONSE = 4 * 1024 * 1024
MAX_PAGES = 100
TOTAL_SECONDS = 60


class PullRequestError(Exception):
    """Sanitized upstream failure; never carry response bodies or tokens."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_merged_pull_requests(url: str, token: str) -> list[dict]:
    """Replace a cache only after this complete, validated enumeration succeeds."""
    try:
        canonical = validate_github_url(url).removesuffix(".git")
        name = canonical.removeprefix("https://github.com/")
        deadline = time.monotonic() + TOTAL_SECONDS
        result = {}
        opener = build_opener(NoRedirect())
        for page in range(1, MAX_PAGES + 1):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError("deadline")
            params = urlencode({"state": "closed", "sort": "created", "direction": "asc",
                                "per_page": 100, "page": page})
            request = Request(f"https://api.github.com/repos/{name}/pulls?{params}", headers={
                **({"Authorization": "Bearer " + token} if token else {}),
                # This schema includes merge_commit_sha, required for exact association.
                "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "Project-Viewer/0.1",
            })
            with opener.open(request, timeout=min(15, remaining)) as response:
                raw = bytearray()
                while True:
                    if time.monotonic() > deadline:
                        raise ValueError("response deadline")
                    # read1 performs at most one buffered/raw read, so a peer
                    # cannot reset the wall-clock budget by trickling a full body.
                    chunk = response.read1(min(65536, MAX_RESPONSE + 1 - len(raw)))
                    raw.extend(chunk)
                    if len(raw) > MAX_RESPONSE or time.monotonic() > deadline:
                        raise ValueError("response limit")
                    if not chunk:
                        break
                records = json.loads(raw)
                if not isinstance(records, list) or len(records) > 100:
                    raise ValueError("collection")
                for record in records:
                    if not isinstance(record, dict) or "merged_at" not in record:
                        raise ValueError("record")
                    if record["merged_at"] is None:
                        continue
                    number = record["number"]
                    sha = record["merge_commit_sha"]
                    head_sha = record["head"]["sha"]
                    title = record["title"]
                    head, base = record["head"]["ref"], record["base"]["ref"]
                    if (type(number) is not int or not 1 <= number <= 9223372036854775807
                            or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha)
                            or not isinstance(head_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", head_sha)
                            or not isinstance(title, str) or not 1 <= len(title) <= 1000
                            or any(not isinstance(ref, str) or not 1 <= len(ref) <= 255
                                   for ref in (head, base))
                            or record["html_url"] != f"{canonical}/pull/{number}"):
                        raise ValueError("metadata")
                    merged = datetime.fromisoformat(record["merged_at"])
                    if merged.tzinfo is None:
                        raise ValueError("timestamp")
                    parsed = {"number": number, "title": title, "merge_commit_sha": sha,
                              "head_sha": head_sha,
                              "url": record["html_url"], "head_ref": head, "base_ref": base,
                              "merged_at": merged.astimezone(timezone.utc)}
                    if number in result and result[number] != parsed:
                        raise ValueError("inconsistent pagination")
                    result[number] = parsed
                more = any(re.search(r'rel="?next"?', part) for part in
                           response.headers.get("Link", "").split(","))
                if not more:
                    return list(result.values())
        raise ValueError("pagination limit")
    except HTTPError as exc:
        exc.close()
    except (URLError, OSError, HTTPException, ValueError, KeyError, TypeError,
            OverflowError, RecursionError):
        pass
    raise PullRequestError("PR desactualizadas: no se pudo consultar GitHub. "
                           "Revisa la red, los límites y el permiso Pull requests de lectura.") from None


def refresh_cache(engine, project_id, url, token):
    from sqlalchemy import delete
    from sqlalchemy.orm import Session

    from app.models import Project, PullRequest, PullRequestCache

    try:
        records = fetch_merged_pull_requests(url, token)
    except PullRequestError:
        records = None
    with Session(engine) as db:
        # A project may have disappeared while the network request was running.
        if db.get(Project, project_id) is None:
            return
        state = db.get(PullRequestCache, project_id)
        if state is None:
            state = PullRequestCache(project_id=project_id)
            db.add(state)
        if records is None:
            state.stale = True
            state.error = ("PR desactualizadas: no se pudo consultar GitHub. "
                           "Revisa la red, los límites y el permiso Pull requests de lectura.")
        else:
            db.execute(delete(PullRequest).where(PullRequest.project_id == project_id))
            db.add_all(PullRequest(project_id=project_id, **record) for record in records)
            state.updated_at = datetime.now(timezone.utc)
            state.stale = False
            state.error = None
        db.commit()


def enrich_history(engine, project_id, history):
    """One SQLite lookup for the visible SHAs, never extra Git nodes or edges."""
    from sqlalchemy import select
    from sqlalchemy.orm import Session

    from app.models import PullRequest, PullRequestCache

    def utc(value):
        if value is None:
            return None
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)

    commits = history.get("commits", [history])
    shas = [commit["sha"] for commit in commits]
    with Session(engine) as db:
        cache = db.get(PullRequestCache, project_id)
        history["pull_request_cache"] = {
            "updated_at": utc(cache.updated_at) if cache else None,
            "stale": cache.stale if cache else True,
            "error": cache.error if cache else "PR pendientes de sincronización.",
        }
        grouped = {}
        if shas:
            rows = db.scalars(select(PullRequest).where(
                PullRequest.project_id == project_id, PullRequest.merge_commit_sha.in_(shas)
            ).order_by(PullRequest.number))
            for row in rows:
                grouped.setdefault(row.merge_commit_sha, []).append({
                    "number": row.number, "title": row.title, "url": row.url,
                    "head_ref": row.head_ref, "base_ref": row.base_ref,
                    "head_sha": row.head_sha,
                    "merged_at": utc(row.merged_at),
                })
        for commit in commits:
            commit["pull_requests"] = grouped.get(commit["sha"], [])
    return history
