"""记录独立于视频订单的导演调用。"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0021_director_usage"
down_revision = "0020_quote_routes"


def upgrade():
    op.create_table(
        "director_calls",
        sa.Column("id", sa.BigInteger, primary_key=True),
        sa.Column("project_id", sa.Uuid, nullable=False),
        sa.Column("model", sa.Text, nullable=False),
        sa.Column("stage", sa.Text, nullable=False),
        sa.Column("request_id", sa.Text),
        sa.Column("tokens", JSONB),
        sa.Column("estimated_fen", sa.BigInteger),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade():
    op.drop_table("director_calls")
