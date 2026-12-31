"""清理已到期的 OSS 对象，保留订单、素材和交付记录。"""

import argparse
import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.config import Settings
from app.database.models import (
    Asset, CanvasRun, DirectorPreview, DirectorProxy, DirectorTask, DirectVideoOutput, Order, ProductSubmission, ProductUpload,
    QuoteAsset, VideoExport, VideoJob, VideoOutput, VideoSegment,
)
from app.database.session import create_database_engine
from app.storage.oss import OssStorage, get_oss_storage

JOB_WORK_GRACE = timedelta(hours=24)


def cleanup(
    database: Session, storage: OssStorage | None, *, apply: bool = True, details: list[str] | None = None,
) -> tuple[int, int]:
    count = failures = 0
    for model in (Asset, VideoOutput, DirectVideoOutput, VideoExport, ProductUpload):
        expired = select(model).where(model.expires_at <= func.now(), model.cleaned_at.is_(None))
        if model is ProductUpload:
            expired = expired.where(ProductUpload.ordered.is_(False))
        if model is VideoExport:
            # 上传完成后可能还没写回 ready，或在核验 OSS 回执时失败。
            expired = expired.where(
                VideoExport.started_at.is_not(None),
                VideoExport.lease_expires_at.is_(None) | (VideoExport.lease_expires_at <= func.now()),
            )
        with database.begin():
            ids = database.scalars(expired.with_only_columns(model.id)).all()
        for item_id in ids:
            try:
                with database.begin():
                    item = database.scalar(expired.where(model.id == item_id).with_for_update(skip_locked=True))
                    if item is None:
                        continue
                    if isinstance(item, Asset):
                        now = database.scalar(select(func.clock_timestamp()))
                        if item.status == "checking" and (
                            item.validation_lease_expires_at is None or item.validation_lease_expires_at > now
                        ):
                            continue
                        # 提交订单时对素材持有 KEY SHARE。取得排他锁后另查一次，能看到刚提交的冻结订单。
                        active = select(QuoteAsset).join(Order, Order.quote_id == QuoteAsset.quote_id).where(
                            QuoteAsset.asset_id == item.id, Order.status == "frozen",
                        )
                        analyzing = select(DirectorTask.id).where(
                            DirectorTask.status.in_(("queued", "running")),
                            DirectorTask.inputs["assets"].contains([str(item.id)]),
                        )
                        generating = select(CanvasRun.id).where(
                            CanvasRun.owner_id == item.owner_id, CanvasRun.status.in_(("queued", "submitting", "waiting", "review")),
                            CanvasRun.config["asset_keys"].has_key(f"asset:{item.id}"),
                        )
                        if database.scalar(select(active.exists() | analyzing.exists() | generating.exists())):
                            continue
                        keys = item.staging_key, item.object_key
                    elif isinstance(item, ProductUpload):
                        pending = select(ProductSubmission.task_id).where(
                            ProductSubmission.owner_id == item.owner_id,
                            ProductSubmission.images.any(item.id),
                        )
                        if database.scalar(select(pending.exists())):
                            continue
                        keys = (item.id,)
                    elif isinstance(item, (VideoOutput, DirectVideoOutput)):
                        keys = item.video_key, item.cover_key
                        if isinstance(item, DirectVideoOutput):
                            keys += (f"outputs/direct/{item.id}/source",)
                    else:
                        keys = (item.object_key,)
                    if details is not None:
                        details.extend(keys)
                    if apply and storage is not None:
                        for key in keys:
                            storage.delete_object(key)
                        item.cleaned_at = func.clock_timestamp()
                    count += 1
            except ApiError:
                failures += 1
                logging.error("清理失败，保留记录待重试：%s %s", model.__tablename__, item_id)
    if storage is not None:
        work_count, work_failures = _cleanup_job_work(database, storage, apply=apply, details=details)
        count += work_count
        failures += work_failures
    return count, failures


def _cleanup_job_work(
    database: Session, storage: OssStorage, *, apply: bool, details: list[str] | None,
) -> tuple[int, int]:
    """删除已失去任务或预览引用，并超过任务最长存活期的 job-work 对象。"""
    with database.begin():
        now = database.scalar(select(func.clock_timestamp()))
        protected, active_projects = _job_work_references(database, now)

    candidates = []
    try:
        for key, size, modified in storage.list_objects("job-work/"):
            if key in protected:
                continue
            parts = key.split("/", 3)
            if len(parts) == 4 and parts[0] == "job-work" and parts[1] in active_projects:
                continue
            if modified is None:
                continue
            if modified.tzinfo is None:
                modified = modified.replace(tzinfo=timezone.utc)
            if modified > now - JOB_WORK_GRACE:
                continue
            candidates.append((key, size))
    except ApiError:
        logging.error("列出 job-work 对象失败，保留对象待重试。")
        return 0, 1

    if details is not None:
        details.extend(key for key, _ in candidates)
    if not apply:
        return len(candidates), 0

    count = failures = 0
    for key, _ in candidates:
        try:
            if key.endswith("/chat-proxy.mp4"):
                with database.begin():
                    if database.scalar(select(DirectorProxy.asset_id).join(Asset).where(
                        DirectorProxy.object_key == key, DirectorProxy.status.in_(("ready", "building")),
                        Asset.expires_at > func.clock_timestamp(), Asset.status == "ready",
                    )):
                        continue
            storage.delete_object(key)
            count += 1
        except ApiError:
            failures += 1
            logging.error("清理失败，保留对象待重试：%s", key)
    return count, failures


def _job_work_references(database: Session, now: datetime) -> tuple[set[str], set[str]]:
    protected = set(database.scalars(select(DirectorProxy.object_key).join(
        Asset, Asset.id == DirectorProxy.asset_id,
    ).where(
        DirectorProxy.status.in_(("ready", "building")), DirectorProxy.object_key.is_not(None),
        Asset.expires_at > now, Asset.status == "ready",
    )))
    active_projects = {
        str(project_id) for project_id in database.scalars(
            select(DirectorTask.project_id).where(DirectorTask.status.in_(("queued", "running", "review")))
        )
    }
    for reference_key, result_key in database.execute(
        select(VideoSegment.reference_key, VideoSegment.result_key).join(VideoJob).join(Order).where(Order.status == "frozen")
    ):
        protected.add(reference_key)
        if result_key:
            protected.add(result_key)

    previews = list(database.execute(select(DirectorPreview.inputs, DirectorPreview.plan)))
    asset_ids: set[UUID] = set()
    for inputs, _ in previews:
        for asset_id in inputs.get("assets", ()) if isinstance(inputs, dict) else ():
            try:
                asset_ids.add(UUID(str(asset_id)))
            except ValueError:
                continue
    valid_assets = set(database.scalars(select(Asset.id).where(
        Asset.id.in_(asset_ids), Asset.status == "ready", Asset.expires_at > now,
    ))) if asset_ids else set()
    for inputs, plan in previews:
        ids = []
        for asset_id in inputs.get("assets", ()) if isinstance(inputs, dict) else ():
            try:
                ids.append(UUID(str(asset_id)))
            except ValueError:
                ids = []
                break
        if ids and all(asset_id in valid_assets for asset_id in ids):
            for segment in plan.get("segments", ()) if isinstance(plan, dict) else ():
                key = segment.get("reference_key") if isinstance(segment, dict) else None
                if key:
                    protected.add(key)
    return protected, active_projects


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="实际删除到期对象，默认只统计")
    parser.add_argument("--details", action="store_true", help="同时列出候选对象或记录编号")
    args = parser.parse_args()
    engine = create_database_engine(Settings())
    try:
        with Session(engine) as database:
            details: list[str] | None = [] if args.details else None
            count, failures = cleanup(database, get_oss_storage(), apply=args.apply, details=details)
        print(f"{'已清理' if args.apply else '可清理'} {count} 条，失败 {failures} 条。")
        if details:
            print("候选对象：")
            for item in details:
                print(f"  {item}")
        if failures:
            raise SystemExit(1)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
