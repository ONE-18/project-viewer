"""Repository synchronization metadata."""
from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("projects", sa.Column("default_branch", sa.String(255), nullable=True))
    op.add_column("projects", sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("projects", sa.Column("sync_status", sa.String(20), nullable=False,
                                       server_default="pending"))
    op.add_column("projects", sa.Column("sync_error", sa.String(500), nullable=True))


def downgrade():
    with op.batch_alter_table("projects") as batch:
        for column in ("sync_error", "sync_status", "last_synced_at", "default_branch"):
            batch.drop_column(column)
