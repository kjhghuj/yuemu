from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.errors import ApiError, ErrorResponse
from app.database.session import DatabaseSession

router = APIRouter(tags=["服务"])


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


@router.get("/health", operation_id="getHealth", responses={503: {"model": ErrorResponse}})
def get_health(session: DatabaseSession) -> HealthResponse:
    try:
        session.execute(text("SELECT 1"))
    except SQLAlchemyError as error:
        raise ApiError(503, "DATABASE_UNAVAILABLE", "数据库暂时不可用。") from error
    return HealthResponse()
