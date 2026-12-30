"""Remember the last GitHub push already downloaded for each repository."""
from alembic import op
import sqlalchemy as sa

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("projects", sa.Column("remote_pushed_at", sa.String(40), nullable=True))


def downgrade():
    op.drop_column("projects", "remote_pushed_at")
