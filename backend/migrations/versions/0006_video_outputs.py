"""创建视频成片表。"""

import sqlalchemy as sa
from alembic import op

revision = "0006_video_outputs"
down_revision = "0005_video_job_leases"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "video_outputs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("video_jobs.id"), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("job_id", name="uq_video_outputs_job"),
        sa.CheckConstraint("duration_ms BETWEEN 2000 AND 45000", name="ck_video_outputs_duration"),
        sa.CheckConstraint("expires_at > created_at", name="ck_video_outputs_expiry"),
    )
    op.create_index("ix_video_outputs_expires_at", "video_outputs", ["expires_at"])


def downgrade() -> None:
    op.drop_table("video_outputs")
