import hashlib
import re
from typing import Annotated

from fastapi import Depends, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, select

from app.config import DEVELOPMENT
from app.api.errors import ApiError
from app.database.models import User, UserSession
from app.database.session import DatabaseSession

session_scheme = HTTPBearer(scheme_name="BearerSession", auto_error=False)
SESSION_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
SessionCredentials = Annotated[HTTPAuthorizationCredentials | None, Security(session_scheme)]


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def supplied_digest(credentials: SessionCredentials) -> str | None:
    if credentials is None or not SESSION_TOKEN.fullmatch(credentials.credentials):
        return None
    return token_digest(credentials.credentials)


SessionDigest = Annotated[str | None, Depends(supplied_digest)]


def get_current_user(database: DatabaseSession, digest: SessionDigest, request: Request) -> User:
    if DEVELOPMENT:
        return database.get(User, request.app.state.developer)
    if digest is not None:
        user = database.scalar(
            select(User)
            .join(UserSession, UserSession.user_id == User.id)
            .where(
                UserSession.token_digest == digest,
                UserSession.expires_at > func.now(),
                User.is_disabled.is_(False),
            )
        )
        if user is not None:
            return user
    raise ApiError(401, "AUTH_REQUIRED", "请重新登录。", headers={"WWW-Authenticate": "Bearer"})


CurrentUser = Annotated[User, Depends(get_current_user)]
