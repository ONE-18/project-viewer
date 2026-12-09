"""Derived, project-scoped pull request cache; no Git history duplication."""
from alembic import op
import sqlalchemy as sa

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("pull_request_cache",
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stale", sa.Boolean(), nullable=False),
        sa.Column("error", sa.String(500), nullable=True))
    op.create_table("pull_requests",
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("number", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("merge_commit_sha", sa.String(40), nullable=False),
        sa.Column("title", sa.String(1000), nullable=False),
        sa.Column("url", sa.String(600), nullable=False),
        sa.Column("head_ref", sa.String(255), nullable=False),
        sa.Column("base_ref", sa.String(255), nullable=False),
        sa.Column("merged_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_pull_requests_merge_commit_sha", "pull_requests", ["merge_commit_sha"])


def downgrade():
    op.drop_table("pull_requests")
    op.drop_table("pull_request_cache")
