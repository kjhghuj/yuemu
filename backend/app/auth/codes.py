import hmac
import math
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.auth.session import token_digest
from app.database.models import EmailCode, EmailCodeSource, User, UserSession


@dataclass(frozen=True, slots=True)
class AuthPolicy:
    code_lifetime: timedelta
    resend_interval: timedelta
    source_window: timedelta
    source_limit: int
    max_attempts: int
    session_lifetime: timedelta


@dataclass(frozen=True, slots=True)
class IssuedCode:
    generation: UUID
    code: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class LoginResult:
    user: User
    token: str = field(repr=False)


class CodeRateLimited(ValueError):
    def __init__(self, retry_after: int):
        super().__init__("验证码发送过于频繁。")
        self.retry_after = retry_after


class AccountDisabled(ValueError):
    pass


def reserve_code(database: Session, *, email: str, source: str, secret: str, policy: AuthPolicy) -> IssuedCode:
    source_digest = _digest(secret, f"source:{source}")
    generation = uuid4()
    code = f"{secrets.randbelow(1_000_000):06d}"
    with database.begin():
        database.execute(
            insert(EmailCodeSource)
            .values(source_digest=source_digest, recent_sends=[])
            .on_conflict_do_nothing(index_elements=[EmailCodeSource.source_digest])
        )
        source_state = database.scalars(
            select(EmailCodeSource).where(EmailCodeSource.source_digest == source_digest).with_for_update()
        ).one()
        now = datetime.now(UTC)
        events = [sent for sent in source_state.recent_sends if sent > now - policy.source_window]
        if len(events) >= policy.source_limit:
            oldest = min(events)
            raise CodeRateLimited(_retry_after(oldest + policy.source_window, now))

        challenge = insert(EmailCode).values(
            email=email, generation=generation, code_digest=_code_digest(secret, email, generation, code),
            issued_at=now, expires_at=now + policy.code_lifetime, used_at=None, attempts=0,
        )
        confirmed = database.execute(challenge.on_conflict_do_update(
            index_elements=[EmailCode.email],
            set_={
                "generation": challenge.excluded.generation,
                "code_digest": challenge.excluded.code_digest,
                "issued_at": challenge.excluded.issued_at,
                "expires_at": challenge.excluded.expires_at,
                "used_at": None,
                "attempts": 0,
            },
            where=EmailCode.issued_at <= now - policy.resend_interval,
        ).returning(EmailCode.generation)).scalar_one_or_none()
        if confirmed is None:
            issued_at = database.scalars(select(EmailCode.issued_at).where(EmailCode.email == email)).one()
            raise CodeRateLimited(_retry_after(issued_at + policy.resend_interval, now))
        source_state.recent_sends = [*events, now]
    return IssuedCode(generation, code)


def discard_undelivered_code(database: Session, email: str, generation: UUID) -> None:
    with database.begin():
        database.execute(delete(EmailCode).where(
            EmailCode.email == email, EmailCode.generation == generation, EmailCode.used_at.is_(None),
        ))


def login_with_code(
    database: Session, *, email: str, code: str, secret: str, policy: AuthPolicy,
) -> LoginResult | None:
    login = None
    disabled = False
    with database.begin():
        challenge = database.scalar(select(EmailCode).where(EmailCode.email == email).with_for_update())
        now = datetime.now(UTC)
        if challenge is None or challenge.used_at is not None or challenge.expires_at <= now:
            return None
        if challenge.attempts >= policy.max_attempts:
            return None
        submitted = _code_digest(secret, email, challenge.generation, code)
        if not hmac.compare_digest(submitted, challenge.code_digest):
            challenge.attempts += 1
            if challenge.attempts >= policy.max_attempts:
                challenge.used_at = now
            return None

        challenge.used_at = now
        database.execute(
            insert(User)
            .values(id=uuid4(), email=email, nickname=email.partition("@")[0])
            .on_conflict_do_nothing(index_elements=[User.email])
        )
        user = database.scalars(select(User).where(User.email == email).with_for_update()).one()
        if user.is_disabled:
            disabled = True
        else:
            token = secrets.token_urlsafe(32)
            database.add(UserSession(
                token_digest=token_digest(token), user_id=user.id, created_at=now,
                expires_at=now + policy.session_lifetime,
            ))
            login = LoginResult(user, token)
    if disabled:
        raise AccountDisabled("该账号已停用。")
    return login


def _digest(secret: str, value: str) -> str:
    return hmac.digest(secret.encode("utf-8"), value.encode("utf-8"), "sha256").hex()


def _code_digest(secret: str, email: str, generation: UUID, code: str) -> str:
    return _digest(secret, f"code:{generation}:{email}:{code}")


def _retry_after(allowed_at: datetime, now: datetime) -> int:
    return max(1, math.ceil((allowed_at - now).total_seconds()))
