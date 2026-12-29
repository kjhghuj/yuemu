"""去重副本的目标分辨率，空值表示沿用原片尺寸。"""
from alembic import op

revision = "0031_export_resolution"
down_revision = "0030_product_uploads"


def upgrade():
    # 0025 使用当前模型建表，新库已包含该列。
    op.execute("ALTER TABLE video_exports ADD COLUMN IF NOT EXISTS resolution TEXT")


def downgrade():
    op.drop_column("video_exports", "resolution")
