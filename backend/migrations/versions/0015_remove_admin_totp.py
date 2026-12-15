"""移除管理员动态码验证状态，保留邮箱登录会话和操作审计。"""

import sqlalchemy as sa
from alembic import op

revision = "0015_remove_admin_totp"
down_revision = "0014_media_cleanup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column("user_sessions", "admin_key_digest")
    op.drop_column("user_sessions", "admin_verified_until")
    op.drop_column("users", "admin_last_counter")
    op.drop_column("users", "admin_locked_until")
    op.drop_column("users", "admin_failed_attempts")


def downgrade() -> None:
    op.add_column("users", sa.Column("admin_failed_attempts", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("users", sa.Column("admin_locked_until", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("admin_last_counter", sa.BigInteger()))
    op.add_column("user_sessions", sa.Column("admin_verified_until", sa.DateTime(timezone=True)))
    op.add_column("user_sessions", sa.Column("admin_key_digest", sa.Text()))
