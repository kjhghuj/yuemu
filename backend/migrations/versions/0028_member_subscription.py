"""会员退订保留已购期次，停止续费提醒。"""
from alembic import op

revision = "0028_member_subscription"
down_revision = "0027_director_proxies"


def upgrade():
    # 0024 全新建库时直接使用当前模型。已有库保留原审核数据。
    op.execute("ALTER TABLE membership_orders ADD COLUMN IF NOT EXISTS unsubscribed_at TIMESTAMPTZ")


def downgrade():
    op.execute("ALTER TABLE membership_orders ADD COLUMN IF NOT EXISTS refund JSONB")
    op.drop_column("membership_orders", "unsubscribed_at")
