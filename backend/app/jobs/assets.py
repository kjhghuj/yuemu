"""后台校验已上传素材，并在校验成功后才对下单接口可见。"""
import logging
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.database.models import Asset
from app.jobs import heavy
from app.media.intake import MediaValidationError, validate_audio, validate_product_images, validate_source_video
from app.storage.oss import OssStorage

logger = logging.getLogger(__name__)
IMAGE_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


class AssetLeaseLost(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class AssetLease:
    asset_id: UUID
    token: UUID


def claim_asset(database: Session, lease_duration: timedelta) -> AssetLease | None:
    if lease_duration <= timedelta(0):
        raise ValueError("素材校验租约时长须大于零。")
    with database.begin():
        now = database.scalar(select(func.clock_timestamp()))
        asset = database.scalar(
            select(Asset).where(
                Asset.expires_at > now,
                (Asset.status == "uploaded") | (
                    (Asset.status == "checking") & (
                        Asset.validation_lease_expires_at.is_(None) | (Asset.validation_lease_expires_at <= now)
                    )
                ),
            ).order_by(Asset.created_at, Asset.id).limit(1).with_for_update(skip_locked=True)
        )
        if asset is None:
            return None
        token = uuid4()
        asset.status = "checking"
        asset.validation_lease_token = token
        asset.validation_lease_expires_at = now + lease_duration
        return AssetLease(asset.id, token)


def renew_asset_lease(database: Session, lease: AssetLease, lease_duration: timedelta) -> None:
    with database.begin():
        now = database.scalar(select(func.clock_timestamp()))
        asset = database.scalar(select(Asset).where(Asset.id == lease.asset_id).with_for_update())
        if (
            asset is None or asset.status != "checking" or asset.validation_lease_token != lease.token
            or asset.validation_lease_expires_at is None or asset.validation_lease_expires_at <= now
            or asset.expires_at <= now
        ):
            raise AssetLeaseLost("素材校验租约已失效。")
        asset.validation_lease_expires_at = now + lease_duration


def validate_leased_asset(engine, lease: AssetLease, storage: OssStorage) -> None:
    outcome: tuple | None = None
    try:
        with heavy.slot(heavy.PRIORITY_PAID):
            with Session(engine) as database, database.begin():
                asset = database.scalar(select(Asset).where(Asset.id == lease.asset_id).with_for_update())
                now = database.scalar(select(func.clock_timestamp()))
                if (
                    asset is None or asset.status != "checking" or asset.validation_lease_token != lease.token
                    or asset.validation_lease_expires_at is None or asset.validation_lease_expires_at <= now
                ):
                    raise AssetLeaseLost("素材校验租约已失效。")
                snapshot = {
                    "kind": asset.kind, "content_type": asset.content_type, "staging_key": asset.staging_key,
                    "object_key": asset.object_key, "size": asset.size,
                }
            with TemporaryDirectory(prefix=f"yumu-asset-{lease.asset_id.hex}-") as temporary:
                path = Path(temporary) / "source"
                try:
                    storage.download_upload(snapshot["staging_key"], path, snapshot["size"])
                    if snapshot["kind"] == "video":
                        video = validate_source_video(path, "happywan")
                        fields = {
                            "width": video.width, "height": video.height, "duration_ms": video.duration_ms,
                        }
                        content_type = snapshot["content_type"]
                    elif snapshot["kind"] == "audio":
                        content_type = snapshot["content_type"]
                        fields = {"duration_ms": validate_audio(path, content_type)}
                    else:
                        image, = validate_product_images((path,))
                        fields = {"width": image.width, "height": image.height, "sha256": image.sha256}
                        content_type = IMAGE_TYPES[image.format]
                    storage.store_checked(snapshot["object_key"], path, content_type, snapshot["size"])
                    outcome = ("ready", {**fields, "content_type": content_type})
                except MediaValidationError as error:
                    outcome = ("rejected", str(error))
                except ApiError as error:
                    message = error.detail.message if error.detail.code == "ASSET_UPLOAD_MISSING" else "素材校验失败，请重新上传。"
                    outcome = ("failed", message)
                except Exception as error:
                    logger.warning("素材 %s 校验异常，类型 %s。", lease.asset_id, type(error).__name__)
                    outcome = ("failed", "素材校验失败，请重新上传。")
    except (AssetLeaseLost, heavy.HeavySlotLost):
        raise
    except SQLAlchemyError:
        raise
    except Exception as error:
        logger.warning("素材 %s 校验中断，类型 %s。", lease.asset_id, type(error).__name__)
        outcome = ("failed", "素材校验失败，请重新上传。")

    if outcome is not None:
        _finish_asset(engine, lease, *outcome)


def _finish_asset(engine, lease: AssetLease, status: str, value) -> None:
    with Session(engine) as database, database.begin():
        asset = database.scalar(select(Asset).where(Asset.id == lease.asset_id).with_for_update())
        now = database.scalar(select(func.clock_timestamp()))
        if (
            asset is None or asset.status != "checking" or asset.validation_lease_token != lease.token
            or asset.validation_lease_expires_at is None or asset.validation_lease_expires_at <= now
        ):
            raise AssetLeaseLost("素材校验租约已失效。")
        if status == "ready":
            for name, field in value.items():
                setattr(asset, name, field)
            asset.status, asset.reject_reason, asset.failure_reason = "ready", None, None
        elif status == "rejected":
            asset.status, asset.reject_reason, asset.failure_reason = "rejected", value, None
        else:
            asset.status, asset.reject_reason, asset.failure_reason = "failed", None, value
        asset.validation_lease_token = asset.validation_lease_expires_at = None


def _heartbeat(engine, lease: AssetLease, settings, done: Event) -> None:
    while not done.wait(settings.heartbeat_seconds):
        try:
            with Session(engine) as database:
                renew_asset_lease(database, lease, timedelta(seconds=settings.lease_seconds))
        except AssetLeaseLost:
            return
        except SQLAlchemyError:
            logger.warning("素材 %s 校验心跳写入失败。", lease.asset_id)


def run_asset_validations(engine, storage, settings, stopped: Event) -> None:
    while not stopped.is_set():
        try:
            with Session(engine) as database:
                lease = claim_asset(database, timedelta(seconds=settings.lease_seconds))
            if lease is None:
                stopped.wait(min(1, settings.poll_seconds))
                continue
            done = Event()
            heartbeat = Thread(target=_heartbeat, args=(engine, lease, settings, done), daemon=True)
            heartbeat.start()
            try:
                validate_leased_asset(engine, lease, storage)
            except (AssetLeaseLost, heavy.HeavySlotLost):
                logger.info("素材 %s 校验租约或名额已失效，放弃本次结果。", lease.asset_id)
            except SQLAlchemyError:
                logger.error("素材 %s 校验数据库操作失败。", lease.asset_id)
            except Exception as error:
                logger.error("素材 %s 校验调度异常，类型 %s。", lease.asset_id, type(error).__name__)
            finally:
                done.set()
                heartbeat.join()
        except SQLAlchemyError:
            logger.error("素材校验调度数据库操作失败。")
            stopped.wait(settings.poll_seconds)
