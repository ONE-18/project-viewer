"""Allow notes to reference project goals without losing historical references."""
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("notes") as batch:
        batch.drop_constraint("ck_notes_link", type_="check")
        batch.create_check_constraint("ck_notes_link", "(link_type IS NULL AND link_target IS NULL) OR "
            "(link_type IN ('commit','branch','milestone','goal') AND link_type IS NOT NULL AND link_target IS NOT NULL)")


def downgrade():
    op.execute("UPDATE notes SET link_type=NULL, link_target=NULL WHERE link_type='goal'")
    with op.batch_alter_table("notes") as batch:
        batch.drop_constraint("ck_notes_link", type_="check")
        batch.create_check_constraint("ck_notes_link", "(link_type IS NULL AND link_target IS NULL) OR "
            "(link_type IN ('commit','branch','milestone') AND link_type IS NOT NULL AND link_target IS NOT NULL)")
