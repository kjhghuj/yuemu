from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import delete

from app.api.errors import ApiError, ErrorResponse
from app.auth.codes import AccountDisabled, CodeRateLimited, discard_undelivered_code, login_with_code, reserve_code
from app.auth.email import EmailDelivery, EmailSettings, MailDeliveryError
from app.auth.session import CurrentUser, SessionDigest
from app.database.models import UserSession
from app.database.session import DatabaseSession

router = APIRouter(prefix="/auth", tags=["账号"])


class AccountResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: str
    nickname: str
    avatar_url: str | None
    is_admin: bool


class SendCodeInput(BaseModel):
    email: EmailStr


class LoginInput(SendCodeInput):
    code: str = Field(pattern=r"^[0-9]{6}$")


class LoginResponse(BaseModel):
    token: str
    user: AccountResponse


class CurrentAccount(AccountResponse):
    admin_verified: bool


@router.post("/send-code", operation_id="sendLoginCode", status_code=204, responses={
    429: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
def send_code(
    body: SendCodeInput, request: Request, database: DatabaseSession, settings: EmailSettings, deliver: EmailDelivery,
) -> Response:
    email = body.email.lower()
    source = request.client.host if request.client is not None else ""
    try:
        issued = reserve_code(
            database, email=email, source=source, secret=settings.secret.get_secret_value(), policy=settings.policy,
        )
    except CodeRateLimited as error:
        raise ApiError(429, "EMAIL_CODE_RATE_LIMIT", "验证码发送过于频繁，请稍后再试。",
                       headers={"Retry-After": str(error.retry_after)}) from error
    try:
        deliver(settings, email, issued.code)
    except MailDeliveryError as error:
        discard_undelivered_code(database, email, issued.generation)
        raise ApiError(503, "EMAIL_DELIVERY_FAILED", "暂时无法发送验证码，请稍后再试。") from error
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.post("/login", operation_id="login", responses={
    401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
def login(body: LoginInput, response: Response, database: DatabaseSession, settings: EmailSettings) -> LoginResponse:
    try:
        result = login_with_code(
            database, email=body.email.lower(), code=body.code, secret=settings.secret.get_secret_value(),
            policy=settings.policy,
        )
    except AccountDisabled as error:
        raise ApiError(403, "ACCOUNT_DISABLED", "该账号已停用。") from error
    if result is None:
        raise ApiError(401, "EMAIL_CODE_INVALID", "验证码无效或已失效，请重新获取。")
    response.headers["Cache-Control"] = "no-store"
    return LoginResponse(token=result.token, user=AccountResponse.model_validate(result.user))


@router.get("/me", operation_id="getCurrentAccount", responses={401: {"model": ErrorResponse}})
def get_current_account(
    user: CurrentUser, response: Response, database: DatabaseSession, digest: SessionDigest,
) -> CurrentAccount:
    response.headers["Cache-Control"] = "no-store"
    session = database.get(UserSession, digest) if user.is_admin else None
    verified = bool(session and session.admin_verified_until and session.admin_verified_until > datetime.now(UTC))
    return CurrentAccount(**AccountResponse.model_validate(user).model_dump(), admin_verified=verified)


@router.post("/logout", operation_id="logout", status_code=204)
def logout(database: DatabaseSession, digest: SessionDigest) -> Response:
    if digest is not None:
        database.execute(delete(UserSession).where(UserSession.token_digest == digest))
        database.commit()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
