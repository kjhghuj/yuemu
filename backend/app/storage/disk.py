"""开发环境媒体保存在本机，外部模型需要 HTTPS 时单独生成临时副本。"""
import logging
import re
import shutil
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import UUID, uuid4

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse

from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.database.models import Asset
from app.database.session import DatabaseSession
from app.media.intake import MediaValidationError
from app.storage.oss import cloud_storage

ROOT = Path(__file__).resolve().parents[2] / "data" / "development"
router = APIRouter(prefix="/local")
copies = ContextVar("temporary_media", default=None)


@contextmanager
def temporary_media():
    keys = []
    token = copies.set(keys)
    try:
        yield
    finally:
        copies.reset(token)
        for key in keys:
            try:
                cloud_storage().delete_object(key)
            except ApiError:
                logging.warning("临时对象清理失败 %s", key)


def file_path(key: str) -> Path:
    path = (ROOT / key).resolve()
    if not path.is_relative_to(ROOT.resolve()) or not re.fullmatch(r"[A-Za-z0-9_./-]+", key) or ".." in key:
        raise ApiError(400, "INVALID_KEY", "无效的文件编号。")
    return path


class DiskStorage:
    def sign_upload(self, key, content_type, size):
        return "/api/v1/local/uploads/" + key.split("/")[-1], {"Content-Type": content_type}

    def sign_download(self, key, expires_at):
        return "/api/v1/local/files/" + key

    def external(self, key, deadline):
        keys = copies.get()
        if keys is None:
            raise RuntimeError("缺少临时素材作用域")
        source = file_path(key)
        remote = "temporary/" + uuid4().hex
        try:
            cloud = cloud_storage()
        except ApiError:
            raise ApiError(503, "TEMPORARY_OSS_REQUIRED", "导演需要公网素材链接，请先配置开发环境临时 OSS。") from None
        keys.append(remote)
        cloud.store_verified(remote, source, self.mime(key))
        return cloud.sign_download(remote, deadline)

    def mime(self, key):
        return file_path(key + ".mime").read_text(encoding="ascii")

    def delete_object(self, key):
        file_path(key).unlink(missing_ok=True)
        file_path(key + ".mime").unlink(missing_ok=True)

    def read(self, key):
        return file_path(key).read_bytes(), self.mime(key)

    def download_object(self, key, path, size):
        source = file_path(key)
        if not source.is_file():
            raise ApiError(409, "ASSET_UPLOAD_MISSING", "本机未找到素材。")
        if size is not None and source.stat().st_size != size:
            raise MediaValidationError("素材实际大小与上传申请不符。")
        shutil.copyfile(source, path)

    download_upload = download_object

    def store_verified(self, key, path, content_type):
        dest = file_path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=dest.parent, delete=False) as tmp, path.open("rb") as src:
            shutil.copyfileobj(src, tmp)
        Path(tmp.name).replace(dest)
        file_path(key + ".mime").write_text(content_type, encoding="ascii")

    def store_checked(self, key, path, content_type, size):
        if path.stat().st_size != size:
            raise MediaValidationError("文件大小不符。")
        self.store_verified(key, path, content_type)


@router.put("/uploads/{asset_id}")
async def upload(asset_id: UUID, request: Request, database: DatabaseSession, user: CurrentUser):
    asset = database.get(Asset, asset_id)
    if not asset or asset.owner_id != user.id or asset.status != "pending":
        raise ApiError(404, "ASSET_NOT_FOUND", "找不到待上传素材。")
    path = file_path(asset.staging_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            async for chunk in request.stream():
                if tmp.tell() + len(chunk) > asset.size:
                    raise ApiError(422, "ASSET_SIZE", "素材大小不匹配。")
                tmp.write(chunk)
            if tmp.tell() != asset.size:
                raise ApiError(422, "ASSET_SIZE", "素材大小不匹配。")
            tmp.close()
            Path(tmp.name).replace(path)
        finally:
            tmp.close()
            Path(tmp.name).unlink(missing_ok=True)
    return Response(status_code=204)


@router.get("/files/{key:path}")
def download(key: str, user: CurrentUser):
    if not key.startswith(("assets/", "outputs/", "job-work/", "video-outputs/")) or not file_path(key).is_file():
        raise ApiError(404, "FILE_MISSING", "找不到本机文件。")
    return FileResponse(file_path(key), media_type=DiskStorage().mime(key), headers={"X-Content-Type-Options": "nosniff"})
