"""Preserve the exact source tip of each integrated pull request."""
from alembic import op
import sqlalchemy as sa

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("pull_requests", sa.Column("head_sha", sa.String(40), nullable=True))


def downgrade():
    op.drop_column("pull_requests", "head_sha")
