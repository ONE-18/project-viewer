"""Project goals and milestones."""
from alembic import op
import sqlalchemy as sa

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "milestones",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("version", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("target_date", sa.Date(), nullable=True),
        sa.Column("tag_name", sa.String(255), nullable=True),
        sa.UniqueConstraint("project_id", "version", name="uq_milestones_version"),
    )
    op.create_table(
        "goals",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("target_date", sa.Date(), nullable=True),
        sa.Column("milestone_id", sa.Integer(),
                  sa.ForeignKey("milestones.id", ondelete="SET NULL"), nullable=True),
        sa.CheckConstraint("status IN ('pending', 'in_progress', 'done')", name="ck_goals_status"),
    )


def downgrade():
    op.drop_table("goals")
    op.drop_table("milestones")
