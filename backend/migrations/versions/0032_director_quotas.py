"""免费导演账号配额及当日采购估算索引。"""
from alembic import op

from app.database.models import DirectorQuota

revision = "0032_director_quotas"
down_revision = "0031_export_resolution"


def upgrade():
    DirectorQuota.__table__.create(op.get_bind())
    op.create_index("ix_director_calls_created_at", "director_calls", ["created_at"])


def downgrade():
    op.drop_index("ix_director_calls_created_at", table_name="director_calls")
    op.drop_table("director_quotas")
