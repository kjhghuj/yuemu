from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Annotated

import alibabacloud_oss_v2 as oss
from alibabacloud_oss_v2.exceptions import BaseError, OperationError, ServiceError
from alibabacloud_oss_v2.signer import SignerV4
from alibabacloud_oss_v2.types import HttpRequest, SigningContext, StreamBody
from fastapi import Depends
from pydantic import Field, SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.config import ENVIRONMENT
from app.api.errors import ApiError
from app.media.intake import MIB, MediaValidationError

ASSET_RETENTION = timedelta(days=7)


class OssSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_OSS_")

    region: str = Field(pattern=r"^[a-z][a-z0-9-]*$")
    bucket: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$")
    access_key_id: str = Field(min_length=1)
    access_key_secret: SecretStr = Field(min_length=1)
    url_lifetime_seconds: int = Field(gt=0, le=int(ASSET_RETENTION.total_seconds()))


class OssStorage:
    def __init__(self, settings: OssSettings):
        self.bucket = settings.bucket
        self.prefix = f"yumu/{ENVIRONMENT}/"
        self.region = settings.region
        self.host = f"{self.bucket}.oss-{self.region}.aliyuncs.com"
        self.lifetime = timedelta(seconds=settings.url_lifetime_seconds)
        self.credentials = oss.credentials.StaticCredentialsProvider(
            settings.access_key_id, settings.access_key_secret.get_secret_value(),
        )
        self.client = oss.Client(oss.config.Config(region=self.region, credentials_provider=self.credentials))

    def sign_upload(self, key: str, content_type: str, size: int) -> tuple[str, dict[str, str]]:
        # 浏览器会为 Blob 自动设置 Content-Length。显式传给 SDK 签名器，限制签名可上传的字节数。
        key = self.prefix + key
        headers = {"Content-Type": content_type, "Content-Length": str(size)}
        request = HttpRequest("PUT", f"https://{self.host}/{key}", headers)
        context = SigningContext(
            product="oss", region=self.region, bucket=self.bucket, key=key, request=request,
            credentials=self.credentials.get_credentials(), additional_headers={"content-length"},
        )
        context.auth_method_query = True
        context.expiration_time = datetime.now(timezone.utc) + self.lifetime
        SignerV4().sign(context)
        return request.url, {"Content-Type": content_type}

    def sign_download(self, key: str, expires_at: datetime) -> str:
        expiration = min(expires_at, datetime.now(timezone.utc) + self.lifetime)
        try:
            return self.client.presign(
                oss.GetObjectRequest(bucket=self.bucket, key=self.prefix + key), expiration=expiration,
            ).url
        except BaseError as error:
            raise _storage_unavailable() from error

    def has_object(self, key: str) -> bool:
        try:
            self.client.head_object(oss.HeadObjectRequest(bucket=self.bucket, key=self.prefix + key))
            return True
        except BaseError as error:
            cause = error.unwrap() if isinstance(error, OperationError) else error
            if isinstance(cause, ServiceError) and (cause.code == "NoSuchKey" or getattr(cause, "status_code", None) == 404):
                return False
            raise _storage_unavailable() from error

    def delete_object(self, key: str) -> None:
        try:
            self.client.delete_object(oss.DeleteObjectRequest(bucket=self.bucket, key=self.prefix + key))
        except BaseError as error:
            raise _storage_unavailable() from error

    def read(self, key: str) -> tuple[bytes, str]:
        try:
            result = self.client.get_object(oss.GetObjectRequest(bucket=self.bucket, key=self.prefix + key))
            with result.body as body:
                return body.read(), result.content_type
        except BaseError as error:
            raise _storage_unavailable() from error

    def open_object(self, key: str) -> tuple[StreamBody, str, int | None]:
        """打开可逐块读取的对象流，调用方必须在所有结束路径关闭 body。"""
        try:
            result = self.client.get_object(oss.GetObjectRequest(bucket=self.bucket, key=self.prefix + key))
            return result.body, result.content_type, result.content_length
        except BaseError as error:
            raise _storage_unavailable() from error

    def list_objects(self, prefix: str) -> Iterator[tuple[str, int, datetime | None]]:
        token = None
        try:
            while True:
                request = oss.ListObjectsV2Request(
                    bucket=self.bucket, prefix=self.prefix + prefix, continuation_token=token, max_keys=1000,
                )
                result = self.client.list_objects_v2(request)
                for item in result.contents or ():
                    key = item.key
                    if key.startswith(self.prefix):
                        key = key[len(self.prefix):]
                    yield key, item.size or 0, item.last_modified
                if not result.is_truncated:
                    return
                token = result.next_continuation_token
                if not token:
                    raise _storage_unavailable()
        except BaseError as error:
            raise _storage_unavailable() from error

    def download_upload(self, key: str, path: Path, size: int) -> None:
        self.download_object(key, path, size, pending_upload=True)

    def download_object(self, key: str, path: Path, size: int | None, *, pending_upload: bool = False) -> None:
        try:
            result = self.client.get_object(oss.GetObjectRequest(bucket=self.bucket, key=self.prefix + key))
            with result.body as body, path.open("wb") as file:
                if size is not None and result.content_length != size:
                    raise MediaValidationError("素材实际大小与上传申请不符。")
                remaining = result.content_length
                if remaining is None:
                    raise _storage_unavailable()
                for chunk in body.iter_bytes(block_size=MIB):
                    remaining -= len(chunk)
                    if remaining < 0:
                        raise MediaValidationError("素材实际大小与上传申请不符。")
                    file.write(chunk)
                if remaining:
                    raise _storage_unavailable()
        except OperationError as error:
            cause = error.unwrap()
            if pending_upload and isinstance(cause, ServiceError) and cause.code == "NoSuchKey":
                raise ApiError(409, "ASSET_UPLOAD_MISSING", "素材尚未上传完成。") from error
            raise _storage_unavailable() from error
        except (BaseError, OSError) as error:
            raise _storage_unavailable() from error

    def store_checked(self, key: str, path: Path, content_type: str, size: int) -> oss.PutObjectResult:
        try:
            with path.open("rb") as file:
                return self.client.put_object(oss.PutObjectRequest(
                    bucket=self.bucket, key=self.prefix + key, content_type=content_type, content_length=size,
                    cache_control="private, no-store", body=file,
                ))
        except BaseError as error:
            raise _storage_unavailable() from error

    def store_verified(self, key: str, path: Path, content_type: str) -> None:
        size = path.stat().st_size
        receipt = self.store_checked(key, path, content_type, size)
        try:
            metadata = self.client.head_object(oss.HeadObjectRequest(bucket=self.bucket, key=self.prefix + key))
        except BaseError as error:
            raise _storage_unavailable() from error
        if (
            metadata.content_length != size or metadata.content_type != content_type
            or receipt.hash_crc64 is None or receipt.hash_crc64 != metadata.hash_crc64
        ):
            raise _storage_unavailable()


def _storage_unavailable() -> ApiError:
    return ApiError(503, "ASSET_STORAGE_UNAVAILABLE", "素材存储暂时不可用，请稍后再试。")


@lru_cache
def get_oss_storage() -> OssStorage:
    try:
        return OssStorage(OssSettings())
    except ValidationError as error:
        raise _storage_unavailable() from error


AssetStorage = Annotated[OssStorage, Depends(get_oss_storage)]
