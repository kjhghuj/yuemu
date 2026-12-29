from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy import case, delete, select, func
from app.database.models import MembershipOrder, MembershipPlan

from app.admin.access import Admin, audit
from app.providers.privacy import exposes_channel
from app.api.auth import AccountResponse
from app.api.errors import ApiError
from app.api.wallet import TransactionResponse, WalletResponse
from app.database.models import AuditLog, RedemptionBatch, RedemptionCode, User, UserSession, Wallet, WalletTransaction
from app.database.session import DatabaseSession
from app.redemption.codes import disable_codes, issue_batch

router = APIRouter()
CodeStatus = Literal["active", "used", "disabled"]


class AdminUser(AccountResponse, WalletResponse):
    membership: str | None
    disabled: bool
    created_at: datetime


class UserState(BaseModel):
    disabled: StrictBool


class AdminRecharge(TransactionResponse):
    user_email: str


class BatchInput(BaseModel):
    price_fen: int = Field(strict=True)
    count: int = Field(strict=True, ge=1, le=500)


class CodeSelection(BaseModel):
    ids: list[UUID] = Field(min_length=1)


class CodeResponse(BaseModel):
    id: UUID
    code: str
    price_fen: int
    batch_id: UUID
    status: CodeStatus
    used_by: str | None = None
    used_at: datetime | None = None
    created_at: datetime


class LogEntry(BaseModel):
    id: int
    admin_email: str
    action: str
    target: str | None
    created_at: datetime


@router.get("/users")
def list_users(database: DatabaseSession) -> list[AdminUser]:
    rows = database.execute(select(User, Wallet).outerjoin(Wallet).order_by(User.created_at.desc(), User.id))
    memberships = dict(database.execute(select(MembershipOrder.owner, MembershipPlan.terms["name"].astext)
        .join(MembershipPlan, MembershipPlan.id == MembershipOrder.plan)
        .where(~MembershipOrder.closed, MembershipOrder.starts <= func.now(), MembershipOrder.ends > func.now())).all())
    return [AdminUser(
        membership=memberships.get(user.id),
        **AccountResponse.model_validate(user).model_dump(), disabled=user.is_disabled, created_at=user.created_at,
        available_fen=wallet.available_fen if wallet else 0, frozen_fen=wallet.frozen_fen if wallet else 0,
    ) for user, wallet in rows]


@router.post("/users/{user_id}/disabled", status_code=204, response_model=None)
def set_user_disabled(user_id: UUID, body: UserState, database: DatabaseSession, admin: Admin) -> None:
    target = database.get(User, user_id, with_for_update=True)
    if target is None:
        raise ApiError(404, "USER_NOT_FOUND", "账号不存在。")
    if target.is_admin:
        raise ApiError(403, "PROTECTED_ACCOUNT", "不能在用户管理中修改管理员账号状态。")
    target.is_disabled = body.disabled
    if body.disabled:
        database.execute(delete(UserSession).where(UserSession.user_id == user_id))
    audit(database, admin, "停用账号" if body.disabled else "恢复账号", str(user_id))
    database.commit()


@router.get("/recharges")
def list_recharges(database: DatabaseSession) -> list[AdminRecharge]:
    rows = database.execute(
        select(WalletTransaction, User.email).join(User, User.id == WalletTransaction.user_id)
        .where(WalletTransaction.type == "recharge").order_by(WalletTransaction.created_at.desc(), WalletTransaction.id)
    )
    return [AdminRecharge(
        id=row.id, type=row.type, amount_fen=row.amount_fen, balance_after_fen=row.available_after_fen,
        created_at=row.created_at, note=row.note, job_id=None, user_email=email,
    ) for row, email in rows]


@router.get("/codes")
def list_codes(
    database: DatabaseSession, status: CodeStatus | None = None, batch_id: UUID | None = None,
) -> list[CodeResponse]:
    state = case(
        (RedemptionCode.disabled_at.is_not(None), "disabled"),
        (RedemptionCode.transaction_id.is_not(None), "used"), else_="active",
    )
    query = (
        select(RedemptionCode.id, RedemptionBatch, state, User.email, WalletTransaction.created_at)
        .select_from(RedemptionCode).join(RedemptionBatch, RedemptionBatch.id == RedemptionCode.batch_id)
        .outerjoin(WalletTransaction, WalletTransaction.id == RedemptionCode.transaction_id)
        .outerjoin(User, User.id == WalletTransaction.user_id)
        .order_by(RedemptionBatch.created_at.desc(), RedemptionCode.id)
    )
    if status is not None:
        query = query.where(state == status)
    if batch_id is not None:
        query = query.where(RedemptionBatch.id == batch_id)
    return [CodeResponse(
        id=code_id, code=f"库存编号 {code_id}", price_fen=batch.price_fen, batch_id=batch.id,
        status=state, used_by=email, used_at=used_at, created_at=batch.created_at,
    ) for code_id, batch, state, email, used_at in database.execute(query)]


@router.post("/codes")
def create_codes(body: BatchInput, database: DatabaseSession, admin: Admin) -> list[CodeResponse]:
    batch, inventory = issue_batch(database, admin, price_fen=body.price_fen, count=body.count)
    result = [CodeResponse(
        id=key, code=code.get_secret_value(), price_fen=batch.price_fen, batch_id=batch.id,
        status="active", created_at=batch.created_at,
    ) for key, code in inventory.items()]
    audit(database, admin, f"生成 {body.count} 张 {body.price_fen} 分兑换码", str(batch.id))
    database.commit()
    return result


@router.post("/codes/disable", status_code=204, response_model=None)
def disable_inventory(body: CodeSelection, database: DatabaseSession, admin: Admin) -> None:
    changed = disable_codes(database, admin, body.ids)
    for code_id in changed:
        audit(database, admin, "停用兑换码", str(code_id))
    database.commit()


@router.get("/logs")
def list_logs(database: DatabaseSession) -> list[LogEntry]:
    rows = database.execute(select(AuditLog, User.email).join(User).order_by(AuditLog.id.desc()))
    return [LogEntry(
        id=row.id, admin_email=email, action="更新渠道设置" if exposes_channel(row.action) else row.action,
        target=None if row.action == "恢复画布任务查询" and row.target and " / " in row.target
        or row.target and (exposes_channel(row.target) or "::" in row.target) else row.target,
        created_at=row.created_at,
    ) for row, email in rows]
