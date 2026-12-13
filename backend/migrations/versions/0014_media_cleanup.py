"""记录到期素材与成片的清理回执。"""

import sqlalchemy as sa
from alembic import op

revision = "0014_media_cleanup"
down_revision = "0013_director_channels"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("assets", "video_outputs"):
        op.add_column(table, sa.Column("cleaned_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    for table in ("assets", "video_outputs"):
        op.drop_column(table, "cleaned_at")
