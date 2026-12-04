"""Project Markdown notes with optional stable reference text."""
from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "notes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("content", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("link_type", sa.String(20), nullable=True),
        sa.Column("link_target", sa.String(255), nullable=True),
        sa.CheckConstraint("(link_type IS NULL AND link_target IS NULL) OR "
                           "(link_type IN ('commit', 'branch', 'milestone') AND link_type IS NOT NULL "
                           "AND link_target IS NOT NULL)", name="ck_notes_link"),
    )
    op.create_index("ix_notes_project_id", "notes", ["project_id"])


def downgrade():
    op.drop_table("notes")
