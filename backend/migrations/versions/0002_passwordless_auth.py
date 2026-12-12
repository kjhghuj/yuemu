"""创建邮箱验证码与服务端登录会话。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002_passwordless_auth"
down_revision = "0001_users_and_projects"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "email_codes",
        sa.Column("email", sa.Text(), primary_key=True),
        sa.Column("generation", sa.Uuid(), nullable=False),
        sa.Column("code_digest", sa.Text(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True)),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.CheckConstraint("email <> '' AND email = lower(btrim(email))", name="ck_email_codes_normalized_email"),
        sa.CheckConstraint("length(code_digest) = 64", name="ck_email_codes_digest_length"),
        sa.CheckConstraint("attempts >= 0", name="ck_email_codes_nonnegative_attempts"),
        sa.CheckConstraint("expires_at > issued_at", name="ck_email_codes_expiry"),
    )
    op.create_table(
        "email_code_sources",
        sa.Column("source_digest", sa.Text(), primary_key=True),
        sa.Column("recent_sends", postgresql.ARRAY(sa.DateTime(timezone=True)), nullable=False),
        sa.CheckConstraint("length(source_digest) = 64", name="ck_email_code_sources_digest_length"),
    )
    op.create_table(
        "user_sessions",
        sa.Column("token_digest", sa.Text(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("length(token_digest) = 64", name="ck_user_sessions_digest_length"),
        sa.CheckConstraint("expires_at > created_at", name="ck_user_sessions_expiry"),
    )
    op.create_index("ix_user_sessions_user_id", "user_sessions", ["user_id"])


def downgrade() -> None:
    op.drop_table("user_sessions")
    op.drop_table("email_code_sources")
    op.drop_table("email_codes")
