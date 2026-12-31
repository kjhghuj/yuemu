from datetime import UTC, datetime

from app.api.errors import ApiError
from app.config import DEVELOPMENT
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.database.models import DirectVideoOutput, Wallet, WalletTransaction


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


def canvas_movement(database, run, kind):
    image = run.target["page"] == "image"
    video = run.config.get("yumu")
    service = "电商作图" if image else "视频生成" if video else "画布生成"
    name = run.payload["options"]["scene"] if image else run.config["display"]
    if video and kind == "unfreeze" and run.upstream_id:
        # 发布中断后终止，按原任务号清理可能已写入的成片和封面。核查和恢复阶段保留文件。
        database.add(DirectVideoOutput(id=run.id, expires_at=datetime.now(UTC)))
    if kind in ("consume", "unfreeze"):
        from app.database.messages import notify
        title = service + ("完成" if kind == "consume" else "任务结束，已解冻")
        link = f"/product-images?taskId={run.id}" if image else "/history" if video else "/canvas"
        notify(database, run.owner_id, f"canvas:{run.id}:{kind}", "作品", title, f"{name} · {run.id}", link)
    if DEVELOPMENT:
        return
    wallet = lock_wallet(database, run.owner_id)
    amount = run.amount
    saving = run.config["pricing"]["saving"]
    if kind == "freeze" and wallet.available_fen < amount:
        raise ApiError(422, "WALLET_INSUFFICIENT_FUNDS", "余额不足，请先充值。")
    wallet.frozen_fen += amount if kind == "freeze" else -amount
    if kind != "consume":
        wallet.available_fen += amount if kind == "unfreeze" else -amount
    record_movement(database, wallet, kind=kind, amount=amount, now=datetime.now(UTC),
                    note=f"{service} {name} · 优惠 {saving} 分 · {run.id}")
