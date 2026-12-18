from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from app.api.errors import ApiError, ErrorResponse
from app.auth.session import CurrentUser
from app.database.models import Asset
from app.database.session import DatabaseSession
from app.editing.timeline import VideoMode
from app.jobs.policy import read_setting
from app.media.intake import (
    MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, MediaValidationError, validate_product_images, validate_source_video,
)
from app.storage.oss import ASSET_RETENTION, AssetStorage

router = APIRouter(prefix="/assets", tags=["素材"], responses={
    401: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
VideoType = Literal["video/mp4", "video/quicktime"]
ImageType = Literal["image/jpeg", "image/png", "image/webp"]
IMAGE_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


class UploadAssetInput(BaseModel):
    filename: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, pattern=r"^[^\x00-\x1f\x7f]+$")]
    content_type: VideoType | ImageType
    size: int = Field(strict=True, gt=0)


class UploadAssetResponse(BaseModel):
    asset_id: UUID
    upload_url: str
    headers: dict[str, str]


class CompleteAssetInput(BaseModel):
    asset_id: UUID


class AssetResponse(BaseModel):
    id: UUID
    kind: Literal["video", "image"]
    filename: str
    content_type: VideoType | ImageType
    size: int
    width: int
    height: int
    duration_ms: int | None
    status: Literal["ready", "rejected"]
    reject_reason: str | None
    url: str
    created_at: datetime
    expires_at: datetime


@router.post("/upload-url", operation_id="authorizeAssetUpload")
def authorize_upload(
    body: UploadAssetInput, response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
) -> UploadAssetResponse:
    video = body.content_type.startswith("video/")
    if body.size > (MAX_VIDEO_BYTES if video else MAX_IMAGE_BYTES):
        message = "原片不能超过 512 MiB。" if video else "单张商品图片不能超过 30 MiB。"
        raise ApiError(422, "ASSET_SIZE_INVALID", message)

    now = datetime.now(timezone.utc)
    asset = Asset(
        id=uuid4(), owner_id=user.id, kind="video" if video else "image", filename=body.filename,
        content_type=body.content_type, size=body.size, status="pending",
        created_at=now, expires_at=now + ASSET_RETENTION,
    )
    url, headers = storage.sign_upload(asset.staging_key, asset.content_type, asset.size)
    result = UploadAssetResponse(asset_id=asset.id, upload_url=url, headers=headers)
    database.add(asset)
    database.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post("/complete", operation_id="completeAssetUpload", responses={
    404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
})
def complete_upload(
    body: CompleteAssetInput, response: Response, database: DatabaseSession, user: CurrentUser,
    storage: AssetStorage,
) -> AssetResponse:
    asset = database.scalar(
        select(Asset).where(
            Asset.id == body.asset_id, Asset.owner_id == user.id, Asset.expires_at > datetime.now(timezone.utc),
        ).with_for_update()
    )
    if asset is None:
        raise ApiError(404, "ASSET_NOT_FOUND", "素材不存在或已过期。")
    if asset.status == "pending":
        _check_uploaded_asset(asset, storage, read_setting(database, "wan").get("video_mode", "happywan"))
    result = _response(asset, storage, datetime.now(timezone.utc))
    database.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("", operation_id="listAssets")
def list_assets(response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage) -> list[AssetResponse]:
    now = datetime.now(timezone.utc)
    assets = database.scalars(select(Asset).where(
        Asset.owner_id == user.id, Asset.status.in_(("ready", "rejected")), Asset.expires_at > now,
    ).order_by(Asset.created_at.desc(), Asset.id.desc()))
    response.headers["Cache-Control"] = "no-store"
    return [_response(asset, storage, now) for asset in assets]


def _check_uploaded_asset(asset: Asset, storage: AssetStorage, video_mode: VideoMode) -> None:
    with TemporaryDirectory(prefix="yumu-asset-") as temporary:
        path = Path(temporary) / "source"
        try:
            storage.download_upload(asset.staging_key, path, asset.size)
            if asset.kind == "video":
                video = validate_source_video(path, video_mode)
                asset.width, asset.height, asset.duration_ms = video.width, video.height, video.duration_ms
            else:
                image, = validate_product_images((path,))
                asset.width, asset.height, asset.content_type = image.width, image.height, IMAGE_TYPES[image.format]
                asset.sha256 = image.sha256
        except MediaValidationError as error:
            asset.status = "rejected"
            asset.reject_reason = str(error)
            return

        # 将校验过的字节保存到服务端专用对象，暂存上传地址再次使用时也无法修改它。
        storage.store_checked(asset.object_key, path, asset.content_type, asset.size)
        asset.status = "ready"


def _response(asset: Asset, storage: AssetStorage, now: datetime) -> AssetResponse:
    accessible = asset.status == "ready" and asset.expires_at > now
    return AssetResponse(
        id=asset.id, kind=asset.kind, filename=asset.filename, content_type=asset.content_type, size=asset.size,
        width=asset.width or 0, height=asset.height or 0, duration_ms=asset.duration_ms, status=asset.status,
        reject_reason=asset.reject_reason, url=storage.sign_download(asset.object_key, asset.expires_at) if accessible else "",
        created_at=asset.created_at, expires_at=asset.expires_at,
    )
