from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel
from sqlalchemy import select

from app.api.errors import ErrorResponse
from app.auth.session import CurrentUser
from app.database.models import VideoJob, Wallet, WalletTransaction
from app.database.session import DatabaseSession

router = APIRouter(prefix="/wallet", tags=["钱包"], responses={401: {"model": ErrorResponse}})


class WalletResponse(BaseModel):
    available_fen: int
    frozen_fen: int


class TransactionResponse(BaseModel):
    id: UUID
    type: Literal["recharge", "freeze", "consume", "refund", "unfreeze"]
    amount_fen: int
    balance_after_fen: int
    created_at: datetime
    note: str | None
    job_id: UUID | None


@router.get("", operation_id="getWallet")
def get_wallet(response: Response, database: DatabaseSession, user: CurrentUser) -> WalletResponse:
    wallet = database.get(Wallet, user.id)
    response.headers["Cache-Control"] = "no-store"
    return WalletResponse(
        available_fen=wallet.available_fen if wallet is not None else 0,
        frozen_fen=wallet.frozen_fen if wallet is not None else 0,
    )


@router.get("/transactions", operation_id="listWalletTransactions")
def list_transactions(response: Response, database: DatabaseSession, user: CurrentUser) -> list[TransactionResponse]:
    rows = database.execute(
        select(WalletTransaction, VideoJob.id).outerjoin(VideoJob, VideoJob.order_id == WalletTransaction.order_id)
        .where(WalletTransaction.user_id == user.id)
        .order_by(WalletTransaction.created_at.desc(), WalletTransaction.id.desc())
    )
    response.headers["Cache-Control"] = "no-store"
    return [TransactionResponse(
        id=row.id, type=row.type, amount_fen=row.amount_fen, balance_after_fen=row.available_after_fen,
        created_at=row.created_at, note=row.note, job_id=job_id,
    ) for row, job_id in rows]
