"""创建视频任务租约与调度时间。"""

import sqlalchemy as sa
from alembic import op

revision = "0005_video_job_leases"
down_revision = "0004_generation_orders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("video_jobs", sa.Column("available_at", sa.DateTime(timezone=True),
                                          server_default=sa.func.now(), nullable=False))
    op.add_column("video_jobs", sa.Column("lease_token", sa.Uuid()))
    op.add_column("video_jobs", sa.Column("lease_expires_at", sa.DateTime(timezone=True)))
    op.create_check_constraint(
        "ck_video_jobs_lease_pair", "video_jobs", "(lease_token IS NULL) = (lease_expires_at IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_video_jobs_lease_pair", "video_jobs")
    op.drop_column("video_jobs", "lease_expires_at")
    op.drop_column("video_jobs", "lease_token")
    op.drop_column("video_jobs", "available_at")
