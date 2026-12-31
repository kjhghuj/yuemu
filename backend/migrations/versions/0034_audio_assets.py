"""允许独立音频素材。"""
from alembic import op

revision = "0034_audio_assets"
down_revision = "0033_direct_video_outputs"


def upgrade():
    op.drop_constraint("ck_assets_kind", "assets", type_="check")
    op.create_check_constraint("ck_assets_kind", "assets", "kind IN ('video', 'image', 'audio')")


def downgrade():
    op.drop_constraint("ck_assets_kind", "assets", type_="check")
    op.create_check_constraint("ck_assets_kind", "assets", "kind IN ('video', 'image')")
