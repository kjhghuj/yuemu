"""服务器去重导出队列：只有排到本机重型名额才下载、转码和上传。"""
import logging
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from subprocess import CalledProcessError
from tempfile import TemporaryDirectory
from threading import Event, Thread
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.database.models import Order, Quote, VideoExport, VideoJob, VideoOutput
from app.jobs import heavy
from app.media.delivery import export_variant
from app.media.intake import MediaValidationError
from app.storage.oss import OssStorage

logger = logging.getLogger(__name__)
EXPORT_FAILED = "处理失败，请重试或下载原视频。"


class ExportLeaseLost(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class ExportLease:
    export_id: UUID
    token: UUID


def claim_export(database: Session, lease_duration: timedelta) -> ExportLease | None:
    if lease_duration <= timedelta(0):
        raise ValueError("导出任务租约时长须大于零。")
    with database.begin():
        now = database.scalar(select(func.clock_timestamp()))
        export = database.scalar(
            select(VideoExport).join(VideoOutput, VideoOutput.id == VideoExport.output_id)
            .join(VideoJob, VideoJob.id == VideoOutput.job_id).join(Order, Order.id == VideoJob.order_id)
            .where(
                VideoExport.expires_at > now, VideoOutput.expires_at > now,
                Order.status == "settled", VideoOutput.review != "rejected",
                (VideoExport.status == "queued") | (
                    (VideoExport.status == "running") & (
                        VideoExport.lease_expires_at.is_(None) | (VideoExport.lease_expires_at <= now)
                    )
                ),
            ).order_by(VideoExport.created_at, VideoExport.id).limit(1)
            .with_for_update(of=VideoExport, skip_locked=True)
        )
        if export is None:
            return None
        token = uuid4()
        export.status = "running"
        export.lease_token = token
        export.lease_expires_at = now + lease_duration
        if export.started_at is None:
            export.started_at = now
        return ExportLease(export.id, token)


def renew_export_lease(database: Session, lease: ExportLease, lease_duration: timedelta) -> None:
    with database.begin():
        now = database.scalar(select(func.clock_timestamp()))
        export = database.scalar(select(VideoExport).where(VideoExport.id == lease.export_id).with_for_update())
        if (
            export is None or export.status != "running" or export.lease_token != lease.token
            or export.lease_expires_at is None or export.lease_expires_at <= now or export.expires_at <= now
        ):
            raise ExportLeaseLost("导出任务租约已失效。")
        export.lease_expires_at = now + lease_duration


def execute_export(engine, lease: ExportLease, storage: OssStorage) -> None:
    outcome: tuple | None = None
    try:
        with heavy.slot(heavy.PRIORITY_EXPORT):
            with Session(engine) as database, database.begin():
                export = database.scalar(select(VideoExport).where(VideoExport.id == lease.export_id).with_for_update())
                now = database.scalar(select(func.clock_timestamp()))
                if (
                    export is None or export.status != "running" or export.lease_token != lease.token
                    or export.lease_expires_at is None or export.lease_expires_at <= now or export.expires_at <= now
                ):
                    raise ExportLeaseLost("导出任务租约已失效。")
                row = database.execute(
                    select(VideoOutput, Quote.ratio).select_from(VideoOutput)
                    .join(VideoJob, VideoJob.id == VideoOutput.job_id)
                    .join(Order, Order.id == VideoJob.order_id)
                    .join(Quote, Quote.id == Order.quote_id).where(
                        VideoOutput.id == export.output_id, Order.status == "settled",
                        VideoOutput.review != "rejected", VideoOutput.expires_at > now,
                    )
                ).one_or_none()
                if row is None:
                    raise ExportLeaseLost("源成片已失效。")
                output, ratio = row
                resolution = export.resolution
                source_key, result_key = output.video_key, export.object_key
            with TemporaryDirectory(prefix=f"yumu-export-{lease.export_id.hex}-") as temporary:
                source, destination = Path(temporary) / "source.mp4", Path(temporary) / "variant.mp4"
                try:
                    storage.download_object(source_key, source, None)
                    export_variant(source, destination, ratio=ratio, resolution=resolution)
                    source.unlink()
                    storage.store_verified(result_key, destination, "video/mp4")
                    outcome = ("ready", destination.stat().st_size)
                except (CalledProcessError, MediaValidationError, OSError, ValueError, ApiError) as error:
                    logger.warning("导出 %s 失败，类型 %s。", lease.export_id, type(error).__name__)
                    outcome = ("failed", EXPORT_FAILED)
                except Exception as error:
                    logger.warning("导出 %s 异常，类型 %s。", lease.export_id, type(error).__name__)
                    outcome = ("failed", EXPORT_FAILED)
    except (ExportLeaseLost, heavy.HeavySlotLost):
        raise
    except SQLAlchemyError:
        raise
    except Exception as error:
        logger.warning("导出 %s 中断，类型 %s。", lease.export_id, type(error).__name__)
        outcome = ("failed", EXPORT_FAILED)

    if outcome is not None:
        _finish_export(engine, lease, *outcome)


def _finish_export(engine, lease: ExportLease, status: str, value) -> None:
    with Session(engine) as database, database.begin():
        export = database.scalar(select(VideoExport).where(VideoExport.id == lease.export_id).with_for_update())
        now = database.scalar(select(func.clock_timestamp()))
        if (
            export is None or export.status != "running" or export.lease_token != lease.token
            or export.lease_expires_at is None or export.lease_expires_at <= now
        ):
            raise ExportLeaseLost("导出任务租约已失效。")
        if status == "ready":
            export.status, export.result_key, export.result_size, export.error = "ready", export.object_key, value, None
        else:
            export.status, export.error = "failed", value
        export.finished_at = now
        export.lease_token = export.lease_expires_at = None


def _heartbeat(engine, lease: ExportLease, settings, done: Event) -> None:
    while not done.wait(settings.heartbeat_seconds):
        try:
            with Session(engine) as database:
                renew_export_lease(database, lease, timedelta(seconds=settings.lease_seconds))
        except ExportLeaseLost:
            return
        except SQLAlchemyError:
            logger.warning("导出 %s 心跳写入失败。", lease.export_id)


def run_exports(engine, storage, settings, stopped: Event) -> None:
    while not stopped.is_set():
        try:
            with Session(engine) as database:
                lease = claim_export(database, timedelta(seconds=settings.lease_seconds))
            if lease is None:
                stopped.wait(min(1, settings.poll_seconds))
                continue
            done = Event()
            heartbeat = Thread(target=_heartbeat, args=(engine, lease, settings, done), daemon=True)
            heartbeat.start()
            try:
                execute_export(engine, lease, storage)
            except (ExportLeaseLost, heavy.HeavySlotLost):
                logger.info("导出 %s 租约或名额已失效，放弃本次结果。", lease.export_id)
            except SQLAlchemyError:
                logger.error("导出 %s 数据库操作失败。", lease.export_id)
            except Exception as error:
                logger.error("导出 %s 调度异常，类型 %s。", lease.export_id, type(error).__name__)
            finally:
                done.set()
                heartbeat.join()
        except SQLAlchemyError:
            logger.error("导出调度数据库操作失败。")
            stopped.wait(settings.poll_seconds)
