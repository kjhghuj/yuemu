"""公告、收件箱与会员账务。"""
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from alembic import op

from app.database.models import Base

revision = "0024_memberships"
down_revision = "0023_price_modes"
tables = ("announcements", "messages", "message_states", "membership_plans",
          "membership_codes", "membership_orders", "membership_entries")


def upgrade():
    op.add_column("quotes", sa.Column("pricing", JSONB))
    for name in tables:
        Base.metadata.tables[name].create(op.get_bind())


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM membership_orders)")):
        raise RuntimeError("已有会员订单，禁止删除账务记录。")
    for name in reversed(tables):
        op.drop_table(name)
    op.drop_column("quotes", "pricing")
