"""导演视觉上下文摘要。"""
import sqlalchemy as sa
from alembic import op

revision = "0026_director_context"
down_revision = "0025_media_queues"


def upgrade():
    op.add_column("director_calls", sa.Column("chat_context", sa.Text))


def downgrade():
    op.drop_column("director_calls", "chat_context")
