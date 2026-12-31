import json
import logging
import subprocess

from anyio import CancelScope
from PIL import Image
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi import APIRouter, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert
from starlette.concurrency import iterate_in_threadpool, run_in_threadpool

from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.database.models import ProductUpload
from app.database.session import DatabaseSession
from app.jobs import heavy
from app.media.intake import MIB, media_streams
from app.storage.oss import ASSET_RETENTION, AssetStorage

router = APIRouter(prefix="/canvas-media")
logger = logging.getLogger(__name__)
TYPES = {"image/png", "image/webp", "image/jpeg", "image/gif", "image/avif", "video/mp4",
         "video/quicktime", "video/webm", "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav",
         "audio/ogg", "audio/webm", "audio/mp4", "audio/flac", "audio/aac"}
ALIASES = {"audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "video/quicktime": "video/mp4"}


def object_key(owner, key):
    return f"canvas/{owner}/{sha256(key.encode()).hexdigest()}"


class _ObjectStreamingResponse(StreamingResponse):
    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            # 客户端断开时父任务可能已处于取消作用域，仍需等待 OSS 响应体关闭。
            with CancelScope(shield=True):
                await self.body_iterator.aclose()


async def _stream_object(body):
    try:
        async for block in iterate_in_threadpool(body.iter_bytes(block_size=MIB)):
            yield block
    finally:
        with CancelScope(shield=True):
            try:
                await run_in_threadpool(body.close)
            except Exception:
                logger.warning("关闭 OSS 媒体流失败。")


def _media_type(path: Path, kind: str) -> str:
    if kind == "image":
        with Image.open(path, formats=("JPEG", "PNG", "WEBP", "GIF", "AVIF")) as image:
            image_format = image.format
            image.verify()
        # verify 只检查文件结构，重新打开并解码，拒绝损坏的图像数据。
        with Image.open(path, formats=(image_format,)) as image:
            image.load()
            return Image.MIME[image_format]

    probe = heavy.run([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file",
        "-format_whitelist", "mov,matroska,webm,mp3,wav,flac,ogg,aac",
        "-show_entries", "stream=codec_type,codec_name:stream_disposition=attached_pic"
        ":format=format_name:format_tags=major_brand", "-of", "json", "-i", str(path),
    ], capture_output=True, check=True)
    info = json.loads(probe.stdout)
    streams = media_streams(info)
    if not any(track["codec_type"] == kind and track.get("codec_name") for track in streams):
        raise ValueError("素材没有对应媒体轨道。")
    if kind == "audio" and any(track["codec_type"] == "video" for track in streams):
        raise ValueError("音频文件不能含有视频轨道。")
    container = info["format"]["format_name"].split(",")[0]
    return kind + "/" + {"mov": "mp4", "mp3": "mpeg", "matroska": "webm"}.get(container, container)


def save_output(storage, owner, kind, data: bytes, mime: str):
    key = "output:" + uuid4().hex
    with TemporaryDirectory(prefix="yumu-canvas-output-") as folder:
        path = Path(folder) / "result"
        path.write_bytes(data)
        mime = mime.split(";")[0]
        detected = _media_type(path, kind)
        if ALIASES.get(mime, mime) != detected:
            mime = detected
        if mime not in TYPES or not mime.startswith(kind + "/"):
            raise ValueError("生成结果格式错误。")
        storage.store_verified(object_key(owner, key), path, mime)
    return {"key": key, "mimeType": mime, "collection": "images" if mime.startswith("image/") else "media"}


@router.put("/{key}", status_code=204)
async def put_media(key: str, request: Request, user: CurrentUser, storage: AssetStorage, database: DatabaseSession):
    mime = request.headers.get("content-type", "").split(";")[0]
    if mime not in TYPES or key.startswith("output:"):
        raise ApiError(422, "MEDIA_INPUT", "不支持的素材类型。")
    if key.startswith("product-input:") and mime not in ("image/png", "image/jpeg", "image/webp"):
        raise ApiError(422, "MEDIA_INPUT", "请选择 JPG、PNG 或 WebP 商品图。")
    owner = user.id
    database.rollback()  # 读取上传流和等待校验名额时不占用登录查询的事务。
    with TemporaryDirectory() as folder:
        path = Path(folder) / "upload"
        with path.open("wb") as dest:
            async for block in request.stream():
                dest.write(block)
        if not path.stat().st_size:
            raise ApiError(422, "MEDIA_EMPTY", "文件内容为空。")
        await run_in_threadpool(_store_upload, database, storage, owner, key, path, mime)
    return Response(status_code=204)


def _store_upload(database, storage, owner, key, path, mime):
    with heavy.slot():
        try:
            detected = _media_type(path, mime.partition("/")[0])
        except (FileNotFoundError, PermissionError):
            raise
        except (ValueError, KeyError, OSError, SyntaxError, Image.DecompressionBombError, subprocess.CalledProcessError):
            raise ApiError(422, "MEDIA_INPUT", "无法识别素材内容，请检查文件是否完整。") from None
        if ALIASES.get(mime, mime) != detected:
            raise ApiError(422, "MEDIA_INPUT", "素材内容与声明的文件类型不符。")
    identifier = object_key(owner, key)
    if not key.startswith("product-input:"):
        storage.store_verified(identifier, path, mime)
        return
    # 先登记再写 OSS。即使写入中断，清理命令仍能找到这个对象。
    database.execute(insert(ProductUpload).values(
        id=identifier, owner_id=owner, expires_at=func.now() + ASSET_RETENTION,
    ).on_conflict_do_nothing())
    database.commit()
    upload = database.get(ProductUpload, identifier, with_for_update=True)
    if upload.cleaned_at:
        raise ApiError(409, "PRODUCT_EXPIRED", "素材已清理，请重新选择图片。")
    if not upload.ready:
        storage.store_verified(identifier, path, mime)
        upload.ready = True
        database.commit()


@router.get("/{key}")
def get_media(key: str, user: CurrentUser, storage: AssetStorage):
    try:
        body, mime, length = storage.open_object(object_key(user.id, key))
    except FileNotFoundError:
        raise ApiError(404, "MEDIA_MISSING", "素材不存在。") from None
    headers = {
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment", "Content-Security-Policy": "default-src 'none'",
    }
    if length is not None:
        headers["Content-Length"] = str(length)
    try:
        return _ObjectStreamingResponse(_stream_object(body), media_type=mime, headers=headers)
    except Exception:
        body.close()
        raise
