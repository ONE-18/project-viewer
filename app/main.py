import os
import asyncio
import re
import secrets
import hmac
import time
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path


from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, delete, event, text
from sqlalchemy.orm import Session

from app.models import LoginSession
from app.backups import backups_router
from app.github import github_router
from app.handoffs import handoffs_router
from app.notes import notes_router
from app.projects import project_router
from app.project_context import context_router
from app.planning import planning_router
from app.sync import SyncManager
from app.security import token_digest, verify_password

ROOT = Path(__file__).resolve().parent.parent


@dataclass
class Settings:
    backups_dir: Path = field(default_factory=lambda: Path(os.getenv("BACKUPS_DIR", "/backups")))
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", "/data")))
    static_dir: Path = field(default_factory=lambda: ROOT / "frontend" / "dist")
    password_hash: str = field(default_factory=lambda: os.getenv("APP_PASSWORD_HASH", ""))
    cookie_secure: bool = field(default_factory=lambda: os.getenv("COOKIE_SECURE", "false").lower() == "true")
    github_token: str = field(default_factory=lambda: os.getenv("GITHUB_TOKEN", ""), repr=False)
    agent_token_hashes: str = field(
        default_factory=lambda: os.getenv("AGENT_TOKEN_HASHES", ""), repr=False)

    sync_interval_seconds: int = field(default_factory=lambda: int(os.getenv("SYNC_INTERVAL_SECONDS", "900")))


class LoginBody(BaseModel):
    password: str = Field(max_length=1024)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    agent_hashes = tuple(settings.agent_token_hashes.split(",")) if settings.agent_token_hashes else ()
    if any(not re.fullmatch(r"[0-9a-f]{64}", value) for value in agent_hashes):
        raise ValueError("AGENT_TOKEN_HASHES debe contener hashes SHA256 en minúsculas separados por comas")
    if settings.password_hash and not re.fullmatch(
        r"scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}", settings.password_hash
    ):
        raise ValueError("APP_PASSWORD_HASH no es un hash scrypt válido")
    login_attempts = deque(maxlen=10)
    if settings.sync_interval_seconds < 10:
        raise ValueError("SYNC_INTERVAL_SECONDS debe ser al menos 10")

    @asynccontextmanager
    async def lifespan(app):
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        (settings.data_dir / "repos").mkdir(exist_ok=True)
        engine = create_engine(
            f"sqlite:///{settings.data_dir / 'project-viewer.sqlite3'}",
            connect_args={"check_same_thread": False},
        )

        @event.listens_for(engine, "connect")
        def sqlite_constraints(connection, _record):
            cursor = connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        from app.database import upgrade_database
        upgrade_database(engine)
        app.state.engine = engine
        from app.git_service import GitService
        from app.github import fetch_push_dates
        app.state.git_service = GitService(settings.data_dir / "repos", settings.github_token)
        manager = SyncManager(engine, app.state.git_service, github_token=settings.github_token,
                              push_dates=lambda urls: fetch_push_dates(settings.github_token, urls))
        app.state.sync_manager = manager

        async def periodically_sync():
            # The first pass runs here so that asking GitHub never delays startup.
            while True:
                await asyncio.to_thread(manager.enqueue_all)
                await asyncio.sleep(settings.sync_interval_seconds)

        task = asyncio.create_task(periodically_sync())
        try:
            yield
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            await asyncio.to_thread(manager.shutdown)
            engine.dispose()

    app = FastAPI(title="Project Viewer", lifespan=lifespan)

    @app.middleware("http")
    async def same_origin(request: Request, call_next):
        # Una credencial explícita nunca hereda permisos de cookies ni del modo abierto.
        if "authorization" in request.headers and not (
            request.method == "GET" and request.scope.get("raw_path") == b"/api/session"
        ):
            try:
                require_auth(request)
            except HTTPException as error:
                return JSONResponse({"detail": error.detail}, status_code=error.status_code)
        origin = request.headers.get("origin")
        expected = f"{request.url.scheme}://{request.url.netloc}"
        if request.method not in {"GET", "HEAD", "OPTIONS"} and (
            (origin and origin != expected)
            or request.headers.get("sec-fetch-site") == "cross-site"
        ):
            return JSONResponse({"detail": "Origen no permitido"}, status_code=403)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "same-origin"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def authenticated(request: Request) -> bool:
        if not settings.password_hash:
            return True
        token = request.cookies.get("pv_session", "")
        with Session(app.state.engine) as db:
            row = db.get(LoginSession, token_digest(token))
            return row is not None and row.expires_at > time.time()

    def require_auth(request: Request):
        authorization = request.headers.get("authorization")
        if authorization is not None:
            scheme, _, secret = authorization.partition(" ")
            paths = {
                "GET": r"/api/projects(?:/[1-9][0-9]*(?:/(?:goals|milestones|notes|goal-order|context|handoffs(?:/(?:latest|[1-9][0-9]*))?))?)?",
                "POST": r"/api/projects/[1-9][0-9]*/(?:goals|milestones|notes|handoffs)",
                "PATCH": r"/api/projects/[1-9][0-9]*/(?:goals|milestones|notes)/[1-9][0-9]*",
                "PUT": r"/api/projects/[1-9][0-9]*/goal-order",
            }
            allowed = (request.scope.get("raw_path") == request.url.path.encode("ascii", "replace")
                       and re.fullmatch(paths.get(request.method, r"(?!)"), request.url.path))
            if (scheme.lower() == "bearer" and secret and allowed
                    and any(hmac.compare_digest(token_digest(secret), expected)
                            for expected in agent_hashes)):
                return
            raise HTTPException(401, "Credencial de agente no válida o acceso no permitido")
        if not authenticated(request):
            raise HTTPException(401, "Inicia sesión para continuar")

    @app.get("/api/health")
    def health():
        with app.state.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok"}

    @app.get("/api/session")
    def session(request: Request):
        return {"authenticated": authenticated(request), "auth_required": bool(settings.password_hash)}

    @app.post("/api/login")
    async def login(body: LoginBody, response: Response):
        if settings.password_hash:
            now = time.time()
            if len(login_attempts) == 10 and now - login_attempts[0] < 60:
                raise HTTPException(429, "Demasiados intentos; espera un minuto")
            login_attempts.append(now)
            if not verify_password(body.password, settings.password_hash):
                raise HTTPException(401, "Contraseña incorrecta")
            token = secrets.token_urlsafe(32)
            with Session(app.state.engine) as db:
                db.execute(delete(LoginSession).where(LoginSession.expires_at < now))
                db.add(LoginSession(digest=token_digest(token), expires_at=now + 86400))
                db.commit()
            response.set_cookie("pv_session", token, max_age=86400, httponly=True,
                                secure=settings.cookie_secure, samesite="strict")
        return {"ok": True}

    @app.post("/api/logout")
    def logout(request: Request, response: Response):
        with Session(app.state.engine) as db:
            db.execute(delete(LoginSession).where(
                LoginSession.digest == token_digest(request.cookies.get("pv_session", ""))))
            db.commit()
        response.delete_cookie("pv_session", secure=settings.cookie_secure,
                               httponly=True, samesite="strict")
        return {"ok": True}

    app.include_router(project_router(app, require_auth))
    app.include_router(github_router(app, require_auth, settings.github_token))
    app.include_router(planning_router(app, require_auth))
    app.include_router(notes_router(app, require_auth))
    app.include_router(handoffs_router(app, require_auth))
    app.include_router(context_router(app, require_auth))
    app.include_router(backups_router(app, require_auth, settings.backups_dir))

    if settings.static_dir.is_dir():
        class ProjectStaticFiles(StaticFiles):
            async def get_response(self, path, scope):
                # Only this UI namespace gets the SPA shell, including invalid names.
                if scope["path"] == "/projects" or scope["path"].startswith("/projects/"):
                    return await super().get_response("index.html", scope)
                return await super().get_response(path, scope)

        app.mount("/", ProjectStaticFiles(directory=settings.static_dir, html=True), name="frontend")
    return app
