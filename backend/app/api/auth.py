from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete

from app.api.errors import ErrorResponse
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


@router.get("/me", operation_id="getCurrentAccount", responses={401: {"model": ErrorResponse}})
def get_current_account(user: CurrentUser, response: Response) -> AccountResponse:
    response.headers["Cache-Control"] = "no-store"
    return AccountResponse.model_validate(user)


@router.post("/logout", operation_id="logout", status_code=204)
def logout(database: DatabaseSession, digest: SessionDigest) -> Response:
    if digest is not None:
        database.execute(delete(UserSession).where(UserSession.token_digest == digest))
        database.commit()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
