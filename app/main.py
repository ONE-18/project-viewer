import os
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from app.models import Project

ROOT = Path(__file__).resolve().parent.parent


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", "/data")))
    static_dir: Path = field(default_factory=lambda: ROOT / "frontend" / "dist")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app):
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        (settings.data_dir / "repos").mkdir(exist_ok=True)
        engine = create_engine(
            f"sqlite:///{settings.data_dir / 'project-viewer.sqlite3'}",
            connect_args={"check_same_thread": False},
        )
        config = Config(str(ROOT / "alembic.ini"))
        with engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA journal_mode=WAL")
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        app.state.engine = engine
        yield
        engine.dispose()

    app = FastAPI(title="Project Viewer", lifespan=lifespan)

    @app.get("/api/health")
    def health():
        with app.state.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok"}

    @app.get("/api/session")
    def session():
        return {"authenticated": True, "auth_required": False}

    @app.get("/api/projects")
    def projects():
        with Session(app.state.engine) as db:
            return [
                {"id": p.id, "name": p.name, "repo_url": p.repo_url}
                for p in db.scalars(select(Project).order_by(Project.id))
            ]

    if settings.static_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="frontend")
    return app
