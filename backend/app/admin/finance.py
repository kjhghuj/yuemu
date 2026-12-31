from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.videos import JOB_DELAY
from app.api.relays import catalog
from app.billing.wallets import lock_wallet, record_movement
from app.database.models import (
    CanvasRun, CostRecord, Order, Quote, Project, ProviderAttempt, User, VideoJob, VideoOutput, VideoSegment, WalletTransaction,
)
from app.database.session import DatabaseSession
from app.director.limits import today_director_cost
from app.jobs.policy import ChannelSettings, GenerationLimits, read_setting, today_direct_cost, today_model_cost
from app.providers.privacy import channel_label

router = APIRouter()
Fen = Annotated[int, Field(strict=True, ge=0)]


class CostInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    director_fen: Fen
    storage_fen: Fen
    platform_fen: Fen
    attempts: dict[UUID, Fen]


class OrderReport(BaseModel):
    order_id: UUID
    job_id: UUID
    status: str
    finished_at: datetime | None
    pricing: dict | None = None
    charged_fen: int
    refunded_fen: int
    costs: CostInput | None
    total_cost_fen: int | None
    gross_profit_fen: int | None


class RefundInput(BaseModel):
    reason: str = Field(pattern=r"\S")


def _locked_order(database: DatabaseSession, order_id: UUID) -> Order:
    order = database.get(Order, order_id, with_for_update=True)
    if order is None:
        raise ApiError(404, "ORDER_NOT_FOUND", "订单不存在。")
    return order


def _attempts(job_id: UUID):
    return select(ProviderAttempt).join(VideoSegment).where(VideoSegment.job_id == job_id)


@router.get("/orders/{order_id}")
def order_report(order_id: UUID, database: DatabaseSession) -> OrderReport:
    row = database.execute(
        select(Order, VideoJob.id, CostRecord).join(VideoJob, VideoJob.order_id == Order.id)
        .outerjoin(CostRecord, CostRecord.order_id == Order.id).where(Order.id == order_id)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "ORDER_NOT_FOUND", "订单不存在。")
    order, job_id, record = row
    entries = dict(database.execute(select(WalletTransaction.type, WalletTransaction.amount_fen)
                                    .where(WalletTransaction.order_id == order_id)).all())
    charged, refunded = entries.get("consume", 0), entries.get("refund", 0)
    costs = total = None
    if record:
        attempts = {item.id: item.cost_fen for item in database.scalars(_attempts(job_id))}
        costs = CostInput(
            director_fen=record.director_fen, storage_fen=record.storage_fen,
            platform_fen=record.platform_fen, attempts=attempts,
        )
        total = sum(attempts.values()) + costs.director_fen + costs.storage_fen + costs.platform_fen
    return OrderReport(
        order_id=order_id, job_id=job_id, status=order.status, pricing=database.get(Quote, order.quote_id).pricing, finished_at=order.finished_at,
        charged_fen=charged, refunded_fen=refunded, costs=costs, total_cost_fen=total,
        gross_profit_fen=charged - refunded - total if total is not None else None,
    )


@router.put("/orders/{order_id}/costs")
def reconcile(order_id: UUID, body: CostInput, database: DatabaseSession, admin: Admin) -> OrderReport:
    order = _locked_order(database, order_id)
    if order.finished_at is None:
        raise ApiError(409, "ORDER_OPEN", "订单尚未结束，无法核算最终成本。")
    job_id = database.scalar(select(VideoJob.id).where(VideoJob.order_id == order_id))
    attempts = list(database.scalars(_attempts(job_id)))
    if set(body.attempts) != {item.id for item in attempts}:
        raise ApiError(422, "INVALID_ATTEMPTS", "请逐笔核对本订单全部视频模型调用费用，包含失败和重做。")
    for item in attempts:
        item.cost_fen = body.attempts[item.id]
    database.merge(CostRecord(
        order_id=order_id, recorded_at=database.scalar(select(func.clock_timestamp())),
        director_fen=body.director_fen, storage_fen=body.storage_fen, platform_fen=body.platform_fen,
    ))
    audit(database, admin, "核对订单成本", str(order_id))
    database.flush()
    result = order_report(order_id, database)
    database.commit()
    return result


@router.post("/orders/{order_id}/refund")
def refund(order_id: UUID, body: RefundInput, database: DatabaseSession, admin: Admin) -> OrderReport:
    order = _locked_order(database, order_id)
    if order.status != "settled":
        raise ApiError(409, "ORDER_NOT_SETTLED", "仅已结算订单支持退款。")
    report = order_report(order_id, database)
    if report.refunded_fen:
        return report
    if not report.charged_fen:
        raise ApiError(409, "CONSUME_MISSING", "未找到原始扣费流水。")
    wallet = lock_wallet(database, order.owner_id)
    wallet.available_fen += report.charged_fen
    record_movement(
        database, wallet, kind="refund", amount=report.charged_fen,
        now=database.scalar(select(func.clock_timestamp())), note="视频订单退款", order_id=order.id,
    )
    audit(database, admin, "订单全额退款", f"{order_id} {body.reason.strip()}")
    database.flush()
    result = order_report(order_id, database)
    database.commit()
    return result


class Overview(BaseModel):
    user_count: int
    project_count: int
    job_count: int
    output_count: int
    today_recharge_fen: int
    today_consume_fen: int
    today_refund_fen: int
    today_cost_fen: int
    today_direct_video_fen: int
    today_director_fen: int
    director_daily_budget_fen: int
    budget_reached: bool
    low_balance_channels: list[str]
    today_unreconciled_count: int
    today_gross_profit_fen: int | None
    today_success_rate: float | None
    job_statuses: dict[str, int]
    delayed_count: int
    expired_leases: int


@router.get("/overview")
def overview(database: DatabaseSession) -> Overview:
    now = database.scalar(select(func.now()))
    start = database.scalar(select(func.date_trunc("day", func.now(), "Asia/Shanghai")))
    amounts = dict(database.execute(
        select(WalletTransaction.type, func.sum(WalletTransaction.amount_fen))
        .where(WalletTransaction.created_at >= start).group_by(WalletTransaction.type)
    ).all())
    jobs = dict(database.execute(select(VideoJob.status, func.count()).group_by(VideoJob.status)).all())
    direct_jobs, direct_outputs = database.execute(select(
        func.count(CanvasRun.id), func.count().filter(CanvasRun.status == "completed"),
    ).where(CanvasRun.config["yumu"].as_boolean().is_(True))).one()
    # 费用归入订单结束日，补录和更正不改变成本归属。
    closed, delivered, known, overhead = database.execute(
        select(func.count(Order.id), func.count().filter(Order.status == "settled"), func.count(CostRecord.order_id),
               func.sum(CostRecord.storage_fen + CostRecord.platform_fen))
        .outerjoin(CostRecord, CostRecord.order_id == Order.id).where(Order.finished_at >= start)
    ).one()
    model_cost = today_model_cost(database)
    direct_cost = today_direct_cost(database)
    limits = GenerationLimits(**read_setting(database, "limits"))
    budget = limits.daily_budget_fen
    channels = ChannelSettings(**read_setting(database, "channels"))
    names = {code: channel_label(code) for code in catalog(database)}
    # 视频订单的已核对成本只与视频收入配对。画布单独按任务展示采购估算。
    net = database.scalar(select(func.sum(WalletTransaction.amount_fen)).where(
        WalletTransaction.created_at >= start, WalletTransaction.order_id.is_not(None),
        WalletTransaction.type == "consume",
    )) or 0
    net -= database.scalar(select(func.sum(WalletTransaction.amount_fen)).where(
        WalletTransaction.created_at >= start, WalletTransaction.order_id.is_not(None),
        WalletTransaction.type == "refund",
    )) or 0
    return Overview(
        today_director_fen=today_director_cost(database), director_daily_budget_fen=limits.director_daily_budget_fen,
        today_direct_video_fen=direct_cost, budget_reached=budget is not None and model_cost + direct_cost >= budget,
        low_balance_channels=[names[name] for name, item in channels.balances.items() if name in names and item.balance_fen <= item.alert_fen],
        user_count=database.scalar(select(func.count()).select_from(User)),
        project_count=database.scalar(select(func.count()).select_from(Project)),
        job_count=sum(jobs.values()) + direct_jobs,
        output_count=database.scalar(select(func.count()).select_from(VideoOutput)) + direct_outputs,
        today_recharge_fen=amounts.get("recharge", 0), today_consume_fen=amounts.get("consume", 0),
        today_refund_fen=amounts.get("refund", 0), today_cost_fen=model_cost, today_unreconciled_count=closed - known,
        today_gross_profit_fen=net - model_cost - (overhead or 0) if known == closed else None,
        today_success_rate=delivered / closed if closed else None, job_statuses=jobs,
        delayed_count=database.scalar(select(func.count()).select_from(VideoJob).where(
            VideoJob.status.in_(("queued", "generating", "review")), VideoJob.created_at < now - JOB_DELAY,
        )),
        expired_leases=database.scalar(select(func.count()).select_from(VideoJob).where(
            VideoJob.status == "generating", VideoJob.lease_expires_at <= now,
        )),
    )
