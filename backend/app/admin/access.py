from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.api.errors import ApiError, ErrorResponse
from app.auth.session import CurrentUser
from app.database.models import AuditLog, User


def audit(database: Session, admin: User, action: str, target: str | None = None) -> None:
    database.add(AuditLog(admin_id=admin.id, action=action, target=target))


def require_admin(user: CurrentUser, response: Response) -> User:
    if not user.is_admin or user.is_disabled:
        raise ApiError(403, "ADMIN_REQUIRED", "需要管理员权限。")
    response.headers["Cache-Control"] = "no-store"
    return user


Admin = Annotated[User, Depends(require_admin)]
router = APIRouter(
    prefix="/admin", tags=["管理后台"], dependencies=[Depends(require_admin)],
    responses={status: {"model": ErrorResponse} for status in (401, 403, 503)},
)
