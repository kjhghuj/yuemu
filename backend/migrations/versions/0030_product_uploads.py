"""电商作图输入登记和清理标记。"""
from alembic import op

from app.database.models import Base

revision = "0030_product_uploads"
down_revision = "0029_product_submissions"


def upgrade():
    Base.metadata.tables["product_uploads"].create(op.get_bind())


def downgrade():
    op.drop_table("product_uploads")
