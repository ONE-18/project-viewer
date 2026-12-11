"""Transactional SQLite migration boundary, including safe parent-table rebuilds."""
from pathlib import Path
from alembic import command
from alembic.config import Config


def upgrade_database(engine):
    config = Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))
    with engine.connect() as connection:
        # PRAGMA is a no-op inside a SQLite transaction. Change it before BEGIN,
        # then use an explicit BEGIN so sqlite3 legacy DDL mode cannot autocommit.
        connection.exec_driver_sql("PRAGMA journal_mode=WAL")
        connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
        connection.commit()
        if connection.exec_driver_sql("PRAGMA foreign_keys").scalar() != 0:
            raise RuntimeError("Could not disable SQLite foreign keys for migration")
        connection.commit()
        try:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
            if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
                raise RuntimeError("Migration produced invalid foreign keys")
            if connection.exec_driver_sql("PRAGMA integrity_check").scalar() != "ok":
                raise RuntimeError("Migration failed SQLite integrity check")
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.commit()
            if connection.exec_driver_sql("PRAGMA foreign_keys").scalar() != 1:
                raise RuntimeError("Could not restore SQLite foreign key enforcement")
