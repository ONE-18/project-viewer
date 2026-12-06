"""Upstream repository creation and reachable Git commit dates."""
from alembic import op
import sqlalchemy as sa

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("projects", sa.Column("repo_created_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("projects", sa.Column("last_commit_at", sa.DateTime(timezone=True), nullable=True))


def downgrade():
    with op.batch_alter_table("projects") as batch:
        batch.drop_column("last_commit_at")
        batch.drop_column("repo_created_at")
