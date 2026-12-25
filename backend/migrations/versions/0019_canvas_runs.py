"""画布独立生成任务及报价、渠道快照。"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0019_canvas_runs"
down_revision = "0018_full_video"


def upgrade():
    op.create_table("canvas_runs",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("owner_id", sa.UUID(), sa.ForeignKey("users.id"), nullable=False, index=True),
        sa.Column("target", JSONB(), nullable=False),
        sa.Column("config", JSONB(), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("amount", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("upstream_id", sa.Text()),
        sa.Column("result", JSONB()),
        sa.Column("message", sa.Text()),
        *(sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())
          for name in ("created_at", "updated_at", "available_at")),
    )


def downgrade():
    op.drop_table("canvas_runs")
