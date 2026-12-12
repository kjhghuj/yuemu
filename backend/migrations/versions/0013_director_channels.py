"""按账号保存导演端点、模型和加密密钥。"""

import sqlalchemy as sa
from alembic import op

revision = "0013_director_channels"
down_revision = "0012_director_previews"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "director_channels",
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("model", sa.Text(), nullable=False),
        sa.Column("encrypted_key", sa.Text(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("director_channels")
