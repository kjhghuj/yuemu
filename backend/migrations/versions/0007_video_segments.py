"""持久化导演方案、视频分段与模型调用。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0007_video_segments"
down_revision = "0006_video_outputs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("video_jobs", sa.Column("step_failures", sa.Integer(), server_default="0", nullable=False))
    op.create_table(
        "director_plans",
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("video_jobs.id"), primary_key=True),
        sa.Column("outline", JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "video_segments",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("video_jobs.id"), nullable=False),
        sa.Column("ordinal", sa.Integer(), nullable=False),
        sa.Column("start_ms", sa.Integer(), nullable=False),
        sa.Column("end_ms", sa.Integer(), nullable=False),
        sa.Column("reference_key", sa.Text(), nullable=False),
        sa.Column("prompt", sa.Text()),
        sa.Column("voiceover", sa.Text()),
        sa.Column("edit_spec", JSONB(none_as_null=True)),
        sa.Column("result_key", sa.Text()),
        sa.Column("result_size", sa.Integer()),
        sa.Column("tail_confirmed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.UniqueConstraint("job_id", "ordinal", name="uq_video_segments_job_ordinal"),
        sa.CheckConstraint(
            "ordinal BETWEEN 1 AND 3 AND start_ms >= 0 AND end_ms - start_ms BETWEEN 2000 AND 14999",
            name="ck_video_segments_span",
        ),
        sa.CheckConstraint("(result_key IS NULL) = (result_size IS NULL)", name="ck_video_segments_result"),
    )
    op.create_table(
        "provider_attempts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("segment_id", sa.Uuid(), sa.ForeignKey("video_segments.id"), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("task_id", sa.Text()),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("request", JSONB(), nullable=False),
        sa.Column("review", JSONB(none_as_null=True)),
        sa.Column("duration_ms", sa.Integer()),
        sa.Column("message", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("segment_id", "number", name="uq_provider_attempts_segment_number"),
        sa.UniqueConstraint("provider", "task_id", name="uq_provider_attempts_remote_task"),
        sa.CheckConstraint("number > 0", name="ck_provider_attempts_number"),
        sa.CheckConstraint(
            "status IN ('submitting', 'submitted', 'completed', 'failed', 'unknown')",
            name="ck_provider_attempts_status",
        ),
    )


def downgrade() -> None:
    op.drop_table("provider_attempts")
    op.drop_table("video_segments")
    op.drop_table("director_plans")
    op.drop_column("video_jobs", "step_failures")
