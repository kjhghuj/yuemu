"""后台二次验证、操作审计和站点配置。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0009_admin"
down_revision = "0008_redemption"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("admin_failed_attempts", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("users", sa.Column("admin_locked_until", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("admin_last_counter", sa.BigInteger()))
    op.add_column("user_sessions", sa.Column("admin_verified_until", sa.DateTime(timezone=True)))
    op.add_column("user_sessions", sa.Column("admin_key_digest", sa.Text()))
    op.create_table(
        "audit_logs",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("admin_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("target", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.clock_timestamp(), nullable=False),
    )
    op.create_table(
        "system_settings",
        sa.Column("key", sa.Text(), primary_key=True),
        sa.Column("value", JSONB(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("system_settings")
    op.drop_table("audit_logs")
    op.drop_column("user_sessions", "admin_key_digest")
    op.drop_column("user_sessions", "admin_verified_until")
    op.drop_column("users", "admin_last_counter")
    op.drop_column("users", "admin_locked_until")
    op.drop_column("users", "admin_failed_attempts")
