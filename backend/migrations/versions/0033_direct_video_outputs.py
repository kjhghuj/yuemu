"""直接生成视频的交付记录和清理期限。"""
from alembic import op

from app.database.models import DirectVideoOutput

revision = "0033_direct_video_outputs"
down_revision = "0032_director_quotas"


def upgrade():
    DirectVideoOutput.__table__.create(op.get_bind())


def downgrade():
    op.drop_table("direct_video_outputs")
