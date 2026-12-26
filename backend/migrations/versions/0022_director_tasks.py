"""独立的导演分析任务及恢复快照。"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0022_director_tasks"
down_revision = "0021_director_usage"


def upgrade():
    op.create_table(
        "director_tasks",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("project_id", sa.Uuid, sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("node_id", sa.Text, nullable=False),
        sa.Column("inputs", JSONB, nullable=False),
        sa.Column("config", JSONB, nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("stage", sa.Text, nullable=False),
        sa.Column("version", sa.BigInteger, nullable=False),
        sa.Column("parts", JSONB, nullable=False),
        sa.Column("checkpoints", JSONB, nullable=False),
        sa.Column("sending", sa.Text),
        sa.Column("result", JSONB),
        sa.Column("message", sa.Text),
        sa.Column("lease_token", sa.Uuid),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.clock_timestamp(), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_director_tasks_project_id", "director_tasks", ["project_id"])


def downgrade():
    op.drop_table("director_tasks")
