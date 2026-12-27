import json
import logging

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
from app.media.intake import MIB
from app.storage.oss import ASSET_RETENTION, AssetStorage

router = APIRouter(prefix="/canvas-media")
logger = logging.getLogger(__name__)
TYPES = {"image/png", "image/webp", "image/jpeg", "image/gif", "image/avif", "video/mp4",
         "video/quicktime", "video/webm", "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav",
         "audio/ogg", "audio/webm", "audio/mp4", "audio/flac", "audio/aac"}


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


def save_output(storage, owner, kind, data: bytes, mime: str):
    key = "output:" + uuid4().hex
    with TemporaryDirectory(prefix="yumu-canvas-output-") as folder:
        path = Path(folder) / "result"
        path.write_bytes(data)
        mime = mime.split(";")[0]
        if kind == "image":
            with Image.open(path) as image:
                mime = Image.MIME[image.format]
                image.verify()
        else:
            probe = heavy.run([
                "ffprobe", "-v", "error", "-protocol_whitelist", "file",
                "-format_whitelist", "mov,matroska,webm,mp3,wav,flac,ogg,aac",
                "-show_entries", "stream=codec_type:format=format_name", "-of", "json", str(path),
            ], capture_output=True, check=True)
            info = json.loads(probe.stdout)
            if not any(stream["codec_type"] == kind for stream in info["streams"]):
                raise ValueError("生成结果没有对应媒体轨道。")
            if mime not in TYPES:
                container = info["format"]["format_name"].split(",")[0]
                mime = kind + "/" + {"mov": "mp4", "mp3": "mpeg", "matroska": "webm"}.get(container, container)
        if mime not in TYPES or not mime.startswith(kind + "/"):
            raise ValueError("生成结果格式错误。")
        storage.store_verified(object_key(owner, key), path, mime)
    return {"key": key, "mimeType": mime, "collection": "images" if mime.startswith("image/") else "media"}


@router.put("/{key}", status_code=204)
async def put_media(key: str, request: Request, user: CurrentUser, storage: AssetStorage, database: DatabaseSession):
    mime = request.headers.get("content-type", "").split(";")[0]
    if mime not in TYPES or key.startswith("output:"):
        raise ApiError(422, "MEDIA_INPUT", "不支持的素材类型。")
    with TemporaryDirectory() as folder:
        path = Path(folder) / "upload"
        with path.open("wb") as dest:
            async for block in request.stream():
                dest.write(block)
        if not path.stat().st_size:
            raise ApiError(422, "MEDIA_EMPTY", "文件内容为空。")
        identifier = object_key(user.id, key)
        if key.startswith("product-input:"):
            if mime not in ("image/png", "image/jpeg", "image/webp"):
                raise ApiError(422, "MEDIA_INPUT", "请选择 JPG、PNG 或 WebP 商品图。")
            # 先登记再写 OSS。即使写入中断，清理命令仍能找到这个对象。
            database.execute(insert(ProductUpload).values(
                id=identifier, owner_id=user.id, expires_at=func.now() + ASSET_RETENTION,
            ).on_conflict_do_nothing())
            database.commit()
            upload = database.get(ProductUpload, identifier, with_for_update=True)
            if upload.cleaned_at:
                raise ApiError(409, "PRODUCT_EXPIRED", "素材已清理，请重新选择图片。")
            if not upload.ready:
                storage.store_verified(identifier, path, mime)
                upload.ready = True
                database.commit()
        else:
            storage.store_verified(identifier, path, mime)
    return Response(status_code=204)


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
