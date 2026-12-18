"""报价绑定模型，已有价格属于原 Wan3 渠道。"""

import sqlalchemy as sa
from alembic import op

revision = "0017_model_prices"
down_revision = "0016_video_modes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("price_rules", "quotes"):
        op.add_column(table, sa.Column("model_id", sa.Text()))
        op.execute(f"""
            UPDATE {table} SET model_id = coalesce(
                (SELECT value->'video_models'->>'wan3' FROM system_settings WHERE key = 'wan'),
                'wan-3.0-value2')
        """)
        op.alter_column(table, "model_id", nullable=False)
    op.add_column("quotes", sa.Column("video_mode", sa.Text(), nullable=False, server_default="wan3"))
    op.alter_column("quotes", "video_mode", server_default=None)
    op.drop_constraint("price_rules_pkey", "price_rules", type_="primary")
    op.create_primary_key("price_rules_pkey", "price_rules", ["model_id", "resolution"])


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(DISTINCT model_id) FROM price_rules")) > 1:
        raise RuntimeError("存在多模型价格，降级前请先归档并保留一套定价。")
    op.drop_constraint("price_rules_pkey", "price_rules", type_="primary")
    op.create_primary_key("price_rules_pkey", "price_rules", ["resolution"])
    op.drop_column("quotes", "video_mode")
    op.drop_column("quotes", "model_id")
    op.drop_column("price_rules", "model_id")
