"""Allow projects without a repository; preserve IDs and all referencing rows.

SQLite batch recreation requires foreign keys disabled BEFORE the transaction.
The application's migration runner enforces this and validates before commit.
"""
from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    if connection.dialect.name == "sqlite" and connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
        raise RuntimeError("Use app.database.upgrade_database: SQLite foreign keys must be disabled before BEGIN")
    with op.batch_alter_table("projects") as batch:
        batch.alter_column("repo_url", existing_type=sa.String(500), nullable=True)
        batch.add_column(sa.Column("description", sa.Text(), nullable=False, server_default=""))


def downgrade():
    connection = op.get_bind()
    if connection.execute(sa.text("SELECT 1 FROM projects WHERE repo_url IS NULL LIMIT 1")).first():
        raise RuntimeError("Cannot downgrade while projects without repositories exist")
    if connection.dialect.name == "sqlite" and connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
        raise RuntimeError("Disable SQLite foreign keys before BEGIN for downgrade")
    with op.batch_alter_table("projects") as batch:
        batch.drop_column("description")
        batch.alter_column("repo_url", existing_type=sa.String(500), nullable=False)
