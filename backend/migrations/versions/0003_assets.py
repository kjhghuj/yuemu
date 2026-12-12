"""创建私人云端素材表。"""

import sqlalchemy as sa
from alembic import op

revision = "0003_assets"
down_revision = "0002_passwordless_auth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "assets",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("filename", sa.Text(), nullable=False),
        sa.Column("content_type", sa.Text(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("width", sa.Integer()),
        sa.Column("height", sa.Integer()),
        sa.Column("duration_ms", sa.Integer()),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("reject_reason", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("kind IN ('video', 'image')", name="ck_assets_kind"),
        sa.CheckConstraint("status IN ('pending', 'ready', 'rejected')", name="ck_assets_status"),
        sa.CheckConstraint("size > 0", name="ck_assets_size"),
        sa.CheckConstraint("expires_at > created_at", name="ck_assets_expiry"),
    )
    op.create_index("ix_assets_owner_created", "assets", ["owner_id", "created_at", "id"])
    op.create_index("ix_assets_expires_at", "assets", ["expires_at"])


def downgrade() -> None:
    op.drop_table("assets")
