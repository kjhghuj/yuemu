"""允许 45 秒全片报价和生成。"""

from alembic import op

revision = "0018_full_video"
down_revision = "0017_model_prices"
branch_labels = None
depends_on = None


def _limits(source: int, segment: int) -> None:
    op.drop_constraint("ck_quotes_duration", "quotes", type_="check")
    op.create_check_constraint("ck_quotes_duration", "quotes", f"duration_ms BETWEEN 2000 AND {source}")
    op.drop_constraint("ck_video_segments_span", "video_segments", type_="check")
    op.create_check_constraint("ck_video_segments_span", "video_segments",
                               f"ordinal BETWEEN 1 AND 3 AND start_ms >= 0 AND end_ms - start_ms BETWEEN 2000 AND {segment}")


def upgrade() -> None:
    _limits(45000, 45000)


def downgrade() -> None:
    _limits(44999, 14999)
