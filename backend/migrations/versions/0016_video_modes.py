"""视频模式共用已保存的端点与密钥，保留原 Wan3 选择。"""

from alembic import op

revision = "0016_video_modes"
down_revision = "0015_remove_admin_totp"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE system_settings SET value = value || jsonb_build_object(
            'video_mode', 'happywan', 'model', 'happywan',
            'video_models', jsonb_build_object(
                'wan3', coalesce(value->>'model', 'wan-3.0-value2'), 'happywan', 'happywan'
            )
        ) WHERE key = 'wan'
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE system_settings SET value = (value - 'video_mode' - 'video_models')
            || jsonb_build_object('model', value->'video_models'->>'wan3')
        WHERE key = 'wan'
    """)
