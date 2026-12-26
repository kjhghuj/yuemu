"""报价绑定导演和视频模型版本，允许开发环境零价试用。"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0020_quote_routes"
down_revision = "0019_canvas_runs"


def upgrade():
    op.add_column("quotes", sa.Column("routing", JSONB(), nullable=False, server_default="{}"))
    op.drop_constraint("ck_quotes_price", "quotes")
    op.create_check_constraint("ck_quotes_price", "quotes", "unit_price_fen >= 0 AND total_fen >= 0")


def downgrade():
    op.drop_column("quotes", "routing")
    op.drop_constraint("ck_quotes_price", "quotes")
    op.create_check_constraint("ck_quotes_price", "quotes", "unit_price_fen > 0 AND total_fen > 0")
