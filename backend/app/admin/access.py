import hashlib
from datetime import timedelta
from typing import Annotated
from uuid import UUID

import pyotp
from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, PositiveInt, SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict, SettingsError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError, ErrorResponse
from app.auth.session import CurrentUser, SessionDigest
from app.database.models import AuditLog, User, UserSession
from app.database.session import DatabaseSession


class AdminSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_ADMIN_", hide_input_in_errors=True)

    totp_secrets: dict[UUID, SecretStr]
    verified_seconds: PositiveInt
    max_attempts: PositiveInt
    lock_seconds: PositiveInt


class VerifyInput(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


def audit(database: Session, admin: User, action: str, target: str | None = None) -> None:
    database.add(AuditLog(admin_id=admin.id, action=action, target=target))


def _credentials(user: User) -> tuple[AdminSettings, pyotp.TOTP, str]:
    if not user.is_admin or user.is_disabled:
        raise ApiError(403, "ADMIN_REQUIRED", "需要管理员权限。")
    try:
        settings = AdminSettings()
        otp = pyotp.TOTP(settings.totp_secrets[user.id].get_secret_value())
        key = otp.byte_secret()
        if not key:
            raise ValueError
    except (SettingsError, ValidationError, KeyError, ValueError):
        raise ApiError(503, "ADMIN_UNAVAILABLE", "管理员二次验证尚未配置完成。") from None
    return settings, otp, hashlib.sha256(key).hexdigest()


def require_admin(database: DatabaseSession, user: CurrentUser, digest: SessionDigest, response: Response) -> User:
    _, _, fingerprint = _credentials(user)
    session = database.get(UserSession, digest)
    now = database.scalar(select(func.clock_timestamp()))
    if user.admin_locked_until and user.admin_locked_until > now:
        raise ApiError(429, "ADMIN_LOCKED", "管理员验证已锁定，请稍后再试。")
    if (session is None or session.admin_verified_until is None or session.admin_verified_until <= now
            or session.admin_key_digest != fingerprint):
        raise ApiError(403, "ADMIN_VERIFICATION_REQUIRED", "请先完成管理员二次验证。")
    response.headers["Cache-Control"] = "no-store"
    return user


Admin = Annotated[User, Depends(require_admin)]
auth_router = APIRouter(prefix="/admin", tags=["管理员验证"])
router = APIRouter(
    prefix="/admin", tags=["管理后台"], dependencies=[Depends(require_admin)],
    responses={status: {"model": ErrorResponse} for status in (401, 403, 429, 503)},
)


@auth_router.post("/verify", status_code=204, operation_id="verifyAdmin")
def verify_admin(body: VerifyInput, database: DatabaseSession, user: CurrentUser, digest: SessionDigest) -> Response:
    # 账号级行锁串行校验动态码，跨会话也不能重复消费。
    admin = database.get(User, user.id, with_for_update=True, populate_existing=True)
    settings, otp, fingerprint = _credentials(admin)
    session = database.get(UserSession, digest, with_for_update=True)
    now = database.scalar(select(func.clock_timestamp()))
    if session is None or session.expires_at <= now:
        raise ApiError(401, "AUTH_REQUIRED", "请重新登录。")
    if admin.admin_locked_until:
        if admin.admin_locked_until > now:
            raise ApiError(429, "ADMIN_LOCKED", "管理员验证已锁定，请稍后再试。")
        admin.admin_locked_until = None
        admin.admin_failed_attempts = 0

    counter = otp.timecode(now)
    if not otp.verify(body.code, for_time=now) or (
        admin.admin_last_counter is not None and counter <= admin.admin_last_counter
    ):
        admin.admin_failed_attempts += 1
        locked = admin.admin_failed_attempts >= settings.max_attempts
        if locked:
            admin.admin_locked_until = now + timedelta(seconds=settings.lock_seconds)
        audit(database, admin, "管理员验证锁定" if locked else "管理员验证失败")
        database.commit()
        if locked:
            raise ApiError(429, "ADMIN_LOCKED", "管理员验证已锁定，请稍后再试。")
        raise ApiError(403, "ADMIN_CODE_INVALID", "动态码无效或已使用。")

    admin.admin_failed_attempts = 0
    admin.admin_last_counter = counter
    session.admin_verified_until = min(session.expires_at, now + timedelta(seconds=settings.verified_seconds))
    session.admin_key_digest = fingerprint
    audit(database, admin, "管理员验证通过")
    database.commit()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
