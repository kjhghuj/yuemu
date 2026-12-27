"""电商作图提交核实。"""
from alembic import op

from app.database.models import Base

revision = "0029_product_submissions"
down_revision = "0028_member_subscription"


def upgrade():
    Base.metadata.tables["product_submissions"].create(op.get_bind())


def downgrade():
    op.drop_table("product_submissions")
