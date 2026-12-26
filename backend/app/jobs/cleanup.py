"""清理已到期的 OSS 对象，保留订单、素材和交付记录。"""

import argparse
import logging

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.config import Settings
from app.database.models import Asset, DirectorTask, Order, QuoteAsset, VideoOutput
from app.database.session import create_database_engine
from app.storage.oss import OssStorage, get_oss_storage


def cleanup(database: Session, storage: OssStorage | None) -> tuple[int, int]:
    count = failures = 0
    for model in (Asset, VideoOutput):
        expired = select(model).where(model.expires_at <= func.now(), model.cleaned_at.is_(None))
        with database.begin():
            ids = database.scalars(expired.with_only_columns(model.id)).all()
        for item_id in ids:
            try:
                with database.begin():
                    item = database.scalar(expired.where(model.id == item_id).with_for_update(skip_locked=True))
                    if item is None:
                        continue
                    if isinstance(item, Asset):
                        # 提交订单时对素材持有 KEY SHARE。取得排他锁后另查一次，能看到刚提交的冻结订单。
                        active = select(QuoteAsset).join(Order, Order.quote_id == QuoteAsset.quote_id).where(
                            QuoteAsset.asset_id == item.id, Order.status == "frozen",
                        )
                        analyzing = select(DirectorTask.id).where(
                            DirectorTask.status.in_(("queued", "running")),
                            DirectorTask.inputs["assets"].contains([str(item.id)]),
                        )
                        if database.scalar(select(active.exists() | analyzing.exists())):
                            continue
                        keys = item.staging_key, item.object_key
                    else:
                        keys = item.video_key, item.cover_key
                    if storage is not None:
                        for key in keys:
                            storage.delete_object(key)
                        item.cleaned_at = func.clock_timestamp()
                    count += 1
            except ApiError:
                failures += 1
                logging.error("清理失败，保留记录待重试：%s %s", model.__tablename__, item_id)
    return count, failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="实际删除到期对象，默认只统计")
    args = parser.parse_args()
    engine = create_database_engine(Settings())
    try:
        with Session(engine) as database:
            count, failures = cleanup(database, get_oss_storage() if args.apply else None)
        print(f"{'已清理' if args.apply else '可清理'} {count} 条，失败 {failures} 条。")
        if failures:
            raise SystemExit(1)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
