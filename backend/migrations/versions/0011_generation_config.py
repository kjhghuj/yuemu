"""固定任务接单时的导演要求和加密渠道配置。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0011_generation_config"
down_revision = "0010_operations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("video_jobs", sa.Column("generation_config", JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("video_jobs", "generation_config")
