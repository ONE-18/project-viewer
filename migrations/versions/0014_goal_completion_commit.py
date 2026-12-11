"""Optional declared final commit on goals; no backfill or Git dependency."""
from alembic import op
import sqlalchemy as sa

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("goals", sa.Column("completion_commit_sha", sa.String(40), nullable=True))


def downgrade():
    op.drop_column("goals", "completion_commit_sha")
