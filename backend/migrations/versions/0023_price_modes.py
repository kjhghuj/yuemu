"""按公共模型和计费规格保护手动价及主动停用状态。"""
import sqlalchemy as sa
from alembic import op

revision = "0023_price_modes"
down_revision = "0022_director_tasks"


def upgrade():
    op.add_column("price_rules", sa.Column("mode", sa.Text(), nullable=False, server_default="manual"))
    op.alter_column("price_rules", "unit_price_fen", nullable=True)
    op.create_check_constraint(
        "ck_price_rules_mode", "price_rules",
        "mode = 'auto' OR (mode = 'manual' AND unit_price_fen IS NOT NULL) "
        "OR (mode = 'disabled' AND unit_price_fen IS NULL)",
    )


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM price_rules WHERE mode <> 'manual')")):
        raise RuntimeError("旧版本无法表示自动定价或停用状态，请先归档并处理这些规格。")
    op.drop_constraint("ck_price_rules_mode", "price_rules", type_="check")
    op.alter_column("price_rules", "unit_price_fen", nullable=False)
    op.drop_column("price_rules", "mode")
