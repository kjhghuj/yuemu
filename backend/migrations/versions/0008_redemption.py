"""充值商品、兑换码库存和核销流水关联。"""

import sqlalchemy as sa
from alembic import op

revision = "0008_redemption"
down_revision = "0007_video_segments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    products = op.create_table(
        "recharge_products",
        sa.Column("price_fen", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("purchase_url", sa.Text()),
        sa.CheckConstraint("price_fen IN (1000, 5000, 10000)", name="ck_recharge_products_price"),
        sa.CheckConstraint("purchase_url LIKE 'https://%'", name="ck_recharge_products_url"),
    )
    op.bulk_insert(products, [{"price_fen": price} for price in (1000, 5000, 10000)])
    op.create_table(
        "redemption_batches",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("price_fen", sa.Integer(), sa.ForeignKey("recharge_products.price_fen"), nullable=False),
        sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "redemption_codes",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("batch_id", sa.Uuid(), sa.ForeignKey("redemption_batches.id"), nullable=False),
        sa.Column("code_digest", sa.Text(), nullable=False),
        sa.Column("transaction_id", sa.Uuid(), sa.ForeignKey("wallet_transactions.id")),
        sa.Column("disabled_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("code_digest", name="uq_redemption_codes_digest"),
        sa.UniqueConstraint("transaction_id", name="uq_redemption_codes_transaction"),
        sa.CheckConstraint("length(code_digest) = 64", name="ck_redemption_codes_digest"),
        sa.CheckConstraint("disabled_at IS NULL OR transaction_id IS NULL", name="ck_redemption_codes_state"),
    )
    op.create_index("ix_redemption_codes_batch", "redemption_codes", ["batch_id"])


def downgrade() -> None:
    op.drop_table("redemption_codes")
    op.drop_table("redemption_batches")
    op.drop_table("recharge_products")
