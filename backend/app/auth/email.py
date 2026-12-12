import smtplib
import ssl
from collections.abc import Callable
from datetime import timedelta
from email.message import EmailMessage
from typing import Annotated

from fastapi import Depends
from pydantic import EmailStr, Field, PositiveInt, SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.api.errors import ApiError
from app.auth.codes import AuthPolicy


class EmailAuthSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_AUTH_")

    secret: SecretStr = Field(min_length=32)
    smtp_host: str = Field(min_length=1)
    smtp_port: int = Field(ge=1, le=65535)
    smtp_sender: EmailStr
    smtp_username: str = Field(min_length=1)
    smtp_password: SecretStr = Field(min_length=1)
    smtp_timeout_seconds: float = Field(gt=0, allow_inf_nan=False)
    code_lifetime_seconds: PositiveInt
    resend_interval_seconds: PositiveInt
    source_window_seconds: PositiveInt
    source_limit: PositiveInt
    max_attempts: PositiveInt
    session_lifetime_seconds: PositiveInt

    @property
    def policy(self) -> AuthPolicy:
        return AuthPolicy(
            code_lifetime=timedelta(seconds=self.code_lifetime_seconds),
            resend_interval=timedelta(seconds=self.resend_interval_seconds),
            source_window=timedelta(seconds=self.source_window_seconds),
            source_limit=self.source_limit,
            max_attempts=self.max_attempts,
            session_lifetime=timedelta(seconds=self.session_lifetime_seconds),
        )


class MailDeliveryError(RuntimeError):
    pass


def get_email_auth_settings() -> EmailAuthSettings:
    try:
        return EmailAuthSettings()
    except ValidationError as error:
        raise ApiError(503, "EMAIL_AUTH_UNAVAILABLE", "邮箱登录暂未配置完成。") from error


EmailSettings = Annotated[EmailAuthSettings, Depends(get_email_auth_settings)]


def send_email_code(settings: EmailAuthSettings, recipient: str, code: str) -> None:
    message = EmailMessage()
    message["From"] = settings.smtp_sender
    message["To"] = recipient
    message["Subject"] = "悦目助手登录验证码"
    message.set_content(
        f"本次登录验证码为 {code}，{settings.code_lifetime_seconds} 秒内有效。\n"
        "如未请求登录，请忽略这封邮件。"
    )
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(settings.smtp_username, settings.smtp_password.get_secret_value())
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException) as error:
        raise MailDeliveryError("暂时无法发送验证码。") from error


def get_email_delivery() -> Callable[[EmailAuthSettings, str, str], None]:
    return send_email_code


EmailDelivery = Annotated[Callable[[EmailAuthSettings, str, str], None], Depends(get_email_delivery)]
