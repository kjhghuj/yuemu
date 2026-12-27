"""原片全长无声代理的按项目复用记录。"""
from alembic import op

from app.database.models import Base

revision = "0027_director_proxies"
down_revision = "0026_director_context"


def upgrade():
    Base.metadata.tables["director_proxies"].create(op.get_bind())


def downgrade():
    op.drop_table("director_proxies")
