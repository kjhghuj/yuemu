from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.database.models import Wallet, WalletTransaction


def lock_wallet(database: Session, user_id: UUID) -> Wallet:
    database.execute(insert(Wallet).values(user_id=user_id).on_conflict_do_nothing(index_elements=[Wallet.user_id]))
    return database.scalars(select(Wallet).where(Wallet.user_id == user_id).with_for_update()).one()


def record_movement(
    database: Session, wallet: Wallet, *, kind: str, amount: int, now: datetime,
    note: str, order_id: UUID | None = None,
) -> WalletTransaction:
    transaction = WalletTransaction(
        user_id=wallet.user_id, order_id=order_id, type=kind, amount_fen=amount,
        available_after_fen=wallet.available_fen, frozen_after_fen=wallet.frozen_fen, note=note, created_at=now,
    )
    database.add(transaction)
    return transaction
