"""创建报价、钱包、订单与视频任务。"""

import sqlalchemy as sa
from alembic import op

revision = "0004_generation_orders"
down_revision = "0003_assets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("assets", sa.Column("sha256", sa.Text()))
    op.create_table(
        "wallets",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("available_fen", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("frozen_fen", sa.BigInteger(), server_default="0", nullable=False),
        sa.CheckConstraint("available_fen >= 0 AND frozen_fen >= 0", name="ck_wallets_balances"),
    )
    prices = op.create_table(
        "price_rules",
        sa.Column("resolution", sa.Text(), primary_key=True),
        sa.Column("unit_price_fen", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("unit_price_fen > 0", name="ck_price_rules_unit_price"),
    )
    op.bulk_insert(prices, [
        {"resolution": "480p", "unit_price_fen": 16},
        {"resolution": "720p", "unit_price_fen": 20},
        {"resolution": "1080p", "unit_price_fen": 22},
    ])
    op.create_table(
        "quotes",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("project_id", sa.Uuid(), sa.ForeignKey("projects.id", ondelete="SET NULL")),
        sa.Column("market", sa.Text(), nullable=False),
        sa.Column("language", sa.Text(), nullable=False),
        sa.Column("resolution", sa.Text(), nullable=False),
        sa.Column("ratio", sa.Text(), nullable=False),
        sa.Column("brief", sa.Text(), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("unit_price_fen", sa.BigInteger(), nullable=False),
        sa.Column("total_fen", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("duration_ms >= 2000 AND duration_ms < 45000", name="ck_quotes_duration"),
        sa.CheckConstraint("unit_price_fen > 0 AND total_fen > 0", name="ck_quotes_price"),
        sa.CheckConstraint("expires_at > created_at", name="ck_quotes_expiry"),
    )
    op.create_index("ix_quotes_project_id", "quotes", ["project_id"])
    op.create_table(
        "quote_assets",
        sa.Column("quote_id", sa.Uuid(), sa.ForeignKey("quotes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("asset_id", sa.Uuid(), sa.ForeignKey("assets.id"), nullable=False),
        sa.UniqueConstraint("quote_id", "asset_id", name="uq_quote_assets_asset"),
        sa.CheckConstraint("position >= 0", name="ck_quote_assets_position"),
    )
    op.create_index("ix_quote_assets_asset_id", "quote_assets", ["asset_id"])
    op.create_table(
        "orders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("wallets.user_id"), nullable=False),
        sa.Column("quote_id", sa.Uuid(), sa.ForeignKey("quotes.id"), nullable=False),
        sa.Column("idempotency_digest", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("quote_id", name="uq_orders_quote"),
        sa.UniqueConstraint("owner_id", "idempotency_digest", name="uq_orders_owner_request"),
        sa.CheckConstraint("status IN ('frozen', 'settled', 'released')", name="ck_orders_status"),
    )
    op.create_table(
        "video_jobs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("order_id", sa.Uuid(), sa.ForeignKey("orders.id"), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("stage", sa.Text()),
        sa.Column("current_segment", sa.Integer()),
        sa.Column("total_segments", sa.Integer(), nullable=False),
        sa.Column("message", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("order_id", name="uq_video_jobs_order"),
        sa.CheckConstraint(
            "status IN ('queued', 'generating', 'review', 'completed', 'failed', 'closed')",
            name="ck_video_jobs_status",
        ),
        sa.CheckConstraint("progress BETWEEN 0 AND 100", name="ck_video_jobs_progress"),
        sa.CheckConstraint("total_segments BETWEEN 1 AND 3", name="ck_video_jobs_segments"),
    )
    op.create_index("ix_video_jobs_status_created", "video_jobs", ["status", "created_at", "id"])
    op.create_table(
        "wallet_transactions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("wallets.user_id"), nullable=False),
        sa.Column("order_id", sa.Uuid(), sa.ForeignKey("orders.id")),
        sa.Column("type", sa.Text(), nullable=False),
        sa.Column("amount_fen", sa.BigInteger(), nullable=False),
        sa.Column("available_after_fen", sa.BigInteger(), nullable=False),
        sa.Column("frozen_after_fen", sa.BigInteger(), nullable=False),
        sa.Column("note", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("order_id", "type", name="uq_wallet_transactions_order_type"),
        sa.CheckConstraint(
            "type IN ('recharge', 'freeze', 'consume', 'refund', 'unfreeze')", name="ck_wallet_transactions_type",
        ),
        sa.CheckConstraint(
            "amount_fen > 0 AND available_after_fen >= 0 AND frozen_after_fen >= 0",
            name="ck_wallet_transactions_amounts",
        ),
    )
    op.create_index(
        "ix_wallet_transactions_user_created", "wallet_transactions", ["user_id", "created_at", "id"],
    )


def downgrade() -> None:
    for table in ("wallet_transactions", "video_jobs", "orders", "quote_assets", "quotes", "price_rules", "wallets"):
        op.drop_table(table)
    op.drop_column("assets", "sha256")
