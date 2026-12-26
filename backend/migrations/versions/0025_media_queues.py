"""异步素材校验与服务器视频导出队列。"""
import sqlalchemy as sa
from alembic import op

from app.database.models import Base

revision = "0025_media_queues"
down_revision = "0024_memberships"


def upgrade():
    op.add_column("assets", sa.Column("failure_reason", sa.Text))
    op.add_column("assets", sa.Column("validation_lease_token", sa.Uuid))
    op.add_column("assets", sa.Column("validation_lease_expires_at", sa.DateTime(timezone=True)))
    op.drop_constraint("ck_assets_status", "assets", type_="check")
    op.create_check_constraint(
        "ck_assets_status", "assets",
        "status IN ('pending', 'uploaded', 'checking', 'ready', 'rejected', 'failed')",
    )
    op.create_check_constraint(
        "ck_assets_validation_lease_pair", "assets",
        "(validation_lease_token IS NULL) = (validation_lease_expires_at IS NULL)",
    )
    Base.metadata.tables["video_exports"].create(op.get_bind())


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM video_exports)")):
        raise RuntimeError("已有视频导出记录，禁止删除队列数据。")
    if op.get_bind().scalar(sa.text(
        "SELECT EXISTS (SELECT 1 FROM assets WHERE status IN ('uploaded', 'checking', 'failed'))"
    )):
        raise RuntimeError("仍有待校验或校验失败的素材，禁止移除校验状态。")
    op.drop_table("video_exports")
    op.drop_constraint("ck_assets_validation_lease_pair", "assets", type_="check")
    op.drop_constraint("ck_assets_status", "assets", type_="check")
    op.create_check_constraint("ck_assets_status", "assets", "status IN ('pending', 'ready', 'rejected')")
    op.drop_column("assets", "validation_lease_expires_at")
    op.drop_column("assets", "validation_lease_token")
    op.drop_column("assets", "failure_reason")
