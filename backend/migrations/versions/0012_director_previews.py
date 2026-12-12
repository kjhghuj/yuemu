"""保存由导演校验过的分段提示词和参考片编号。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0012_director_previews"
down_revision = "0011_generation_config"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "director_previews",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("project_id", sa.Uuid(), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("inputs", JSONB(), nullable=False),
        sa.Column("plan", JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_director_previews_project_id", "director_previews", ["project_id"])


def downgrade() -> None:
    op.drop_table("director_previews")
