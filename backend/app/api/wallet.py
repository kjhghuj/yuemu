from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, SecretStr
from sqlalchemy import select

from app.api.errors import ErrorResponse
from app.auth.session import CurrentUser
from app.providers.privacy import public_message
from app.config import ENVIRONMENT
from app.database.models import MembershipEntry, RechargeProduct, VideoJob, Wallet, WalletTransaction
from app.database.session import DatabaseSession
from app.redemption.codes import redeem_code

router = APIRouter(prefix="/wallet", tags=["钱包"], responses={401: {"model": ErrorResponse}})


class WalletResponse(BaseModel):
    available_fen: int
    frozen_fen: int


class RedeemInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: SecretStr


class ProductResponse(BaseModel):
    id: str
    name: str
    price_fen: int
    purchase_url: str


class TransactionResponse(BaseModel):
    id: UUID
    type: Literal["recharge", "freeze", "consume", "refund", "unfreeze"]
    amount_fen: int
    balance_after_fen: int
    created_at: datetime
    note: str | None
    job_id: UUID | None
    membership_order: UUID | None = None


@router.get("", operation_id="getWallet")
def get_wallet(response: Response, database: DatabaseSession, user: CurrentUser) -> WalletResponse:
    wallet = database.get(Wallet, user.id)
    response.headers["Cache-Control"] = "no-store"
    return WalletResponse(
        available_fen=wallet.available_fen if wallet is not None else 0,
        frozen_fen=wallet.frozen_fen if wallet is not None else 0,
    )


@router.get("/products", operation_id="listProducts")
def list_products(database: DatabaseSession, user: CurrentUser) -> list[ProductResponse]:
    if ENVIRONMENT != "production":
        return []
    products = database.scalars(
        select(RechargeProduct).where(RechargeProduct.purchase_url.is_not(None)).order_by(RechargeProduct.price_fen)
    )
    return [ProductResponse(
        id=f"product-{item.price_fen}", name=f"{item.price_fen // 100} 元兑换码",
        price_fen=item.price_fen, purchase_url=item.purchase_url,
    ) for item in products]


@router.post("/redeem", operation_id="redeem", responses={
    409: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
def redeem(body: RedeemInput, response: Response, database: DatabaseSession, user: CurrentUser) -> WalletResponse:
    wallet = redeem_code(database, user.id, body.code.get_secret_value())
    result = WalletResponse(available_fen=wallet.available_fen, frozen_fen=wallet.frozen_fen)
    database.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/transactions", operation_id="listWalletTransactions")
def list_transactions(response: Response, database: DatabaseSession, user: CurrentUser) -> list[TransactionResponse]:
    rows = database.execute(
        select(WalletTransaction, VideoJob.id, MembershipEntry.purchase)
        .outerjoin(MembershipEntry, MembershipEntry.movement == WalletTransaction.id)
        .outerjoin(VideoJob, VideoJob.order_id == WalletTransaction.order_id)
        .where(WalletTransaction.user_id == user.id)
        .order_by(WalletTransaction.created_at.desc(), WalletTransaction.id.desc())
    )
    response.headers["Cache-Control"] = "no-store"
    return [TransactionResponse(
        id=row.id, type=row.type, amount_fen=row.amount_fen, balance_after_fen=row.available_after_fen,
        created_at=row.created_at, note=public_message(row.note), job_id=job_id, membership_order=membership,
    ) for row, job_id, membership in rows]
