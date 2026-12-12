"""分段采购费用、订单成本与成片复核。"""

import sqlalchemy as sa
from alembic import op

revision = "0010_operations"
down_revision = "0009_admin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("provider_attempts", sa.Column("cost_fen", sa.BigInteger()))
    op.create_check_constraint("ck_provider_cost", "provider_attempts", "cost_fen >= 0")
    op.add_column("video_outputs", sa.Column("review", sa.Text(), nullable=False, server_default="pending"))
    op.create_check_constraint("ck_video_outputs_review", "video_outputs", "review IN ('pending', 'approved', 'rejected')")
    op.create_table(
        "cost_records",
        sa.Column("order_id", sa.Uuid(), sa.ForeignKey("orders.id"), primary_key=True),
        sa.Column("director_fen", sa.BigInteger(), nullable=False),
        sa.Column("storage_fen", sa.BigInteger(), nullable=False),
        sa.Column("platform_fen", sa.BigInteger(), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("director_fen >= 0 AND storage_fen >= 0 AND platform_fen >= 0", name="ck_cost_amounts"),
    )


def downgrade() -> None:
    op.drop_table("cost_records")
    op.drop_column("video_outputs", "review")
    op.drop_column("provider_attempts", "cost_fen")
