from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.relays import offerings
from app.auth.session import CurrentUser
from app.billing.wallets import lock_wallet, record_movement
from app.config import DEVELOPMENT
from app.database.models import CanvasRun, Project
from app.database.session import DatabaseSession
from app.jobs.settings import WorkerSettings

router = APIRouter()


class Target(BaseModel):
    page: Literal["canvas"]
    projectId: UUID
    nodeId: str
    slotId: str | None = None


class Generation(BaseModel):
    taskId: UUID
    target: Target
    group: str
    model: str
    action: Literal["text", "image", "video", "audio"]
    prompt: str = ""
    messages: list[dict] = []
    images: list[str] = []
    videos: list[str] = []
    audios: list[str] = []
    options: dict = {}
    confirmed: int
    revision: str


def snapshot(run):
    state = {"review": "paused", "queued": "running", "submitting": "running", "waiting": "running"}.get(
        run.status, run.status)
    return {"taskId": run.id, "action": run.config["capability"], "model": run.config["display"],
            "target": run.target, "revision": run.updated_at.isoformat(), "status": state,
            "createdAt": int(run.created_at.timestamp() * 1000), "updatedAt": int(run.updated_at.timestamp() * 1000),
            "result": run.result, "message": run.message, "poll": WorkerSettings().poll_seconds,
            "code": "MODEL_TASK_PAUSED" if state == "paused" else "MODEL_TASK_FAILED"}


def movement(database, run, kind):
    if DEVELOPMENT:
        return
    wallet = lock_wallet(database, run.owner_id)
    amount = run.amount
    if kind == "freeze" and wallet.available_fen < amount:
        raise ApiError(422, "WALLET_INSUFFICIENT_FUNDS", "余额不足，请先充值。")
    wallet.frozen_fen += amount if kind == "freeze" else -amount
    if kind != "consume":
        wallet.available_fen += amount if kind == "unfreeze" else -amount
    record_movement(database, wallet, kind=kind, amount=amount, now=datetime.now(UTC),
                    note=f"画布生成 {run.config['display']} · {run.id}")


def owned(database, owner, task_id, *, lock=False):
    run = database.get(CanvasRun, task_id, with_for_update=lock)
    if not run or run.owner_id != owner:
        raise ApiError(404, "MODEL_TASK_MISSING", "未找到此画布任务。")
    return run


@router.post("/canvas-runs")
def submit(body: Generation, database: DatabaseSession, user: CurrentUser):
    target = body.target.model_dump(mode="json", exclude_none=True)
    payload = body.model_dump(exclude={"taskId", "target", "confirmed"})
    lock_wallet(database, user.id)
    prior = database.get(CanvasRun, body.taskId)
    if prior:
        if prior.owner_id != user.id or prior.target != target or prior.payload != payload:
            raise ApiError(409, "MODEL_TASK_CONFLICT", "任务编号与本次生成不匹配。")
        return snapshot(prior)
    project = database.get(Project, body.target.projectId)
    if not project or project.owner_id != user.id:
        raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在。")
    for provider, channel, item in offerings(database):
        match = (provider, item["model"]) if DEVELOPMENT else ("platform", item["name"])
        if match == (body.group, body.model) and item["capability"] == body.action:
            break
    else:
        raise ApiError(422, "MODEL_UNAVAILABLE", "所选模型未开放，请重新选择。")
    try:
        quantity = int(str(body.options.get({"image": "count", "video": "seconds"}[body.action], 1))) if body.action in ("image", "video") else 1
    except ValueError:
        raise ApiError(422, "MODEL_OPTIONS", "请检查数量和时长。") from None
    if quantity <= 0 or body.action == "video" and "seconds" not in body.options:
        raise ApiError(422, "MODEL_OPTIONS", "请检查数量和时长。")
    if body.action == "image":
        body.options["count"] = quantity
    units = 1 if item["unit"] == "call" else quantity
    total = item["price"] * units
    if not DEVELOPMENT and body.action != "text":
        from app.storage.oss import cloud_storage
        cloud_storage()
    if total != body.confirmed or body.revision != channel["revision"]:
        raise ApiError(409, "PRICE_CHANGED", "模型或价格发生变化，请刷新后重新确认。")
    config = {**item, "provider": channel["provider"], "group": provider, "channel": channel["name"], "endpoint": channel["endpoint"], "display": body.model,
              "key": channel["encrypted_key"], "units": units}
    run = CanvasRun(id=body.taskId, owner_id=user.id, config=config, target=target, payload=payload,
                    amount=total, status="queued")
    movement(database, run, "freeze")
    database.add(run)
    database.commit()
    return snapshot(run)


@router.get("/canvas-runs/{task_id}")
def read_run(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    return snapshot(owned(database, user.id, task_id))


@router.post("/canvas-runs/{task_id}/cancel")
def cancel(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    run = owned(database, user.id, task_id, lock=True)
    if run.status == "queued":
        movement(database, run, "unfreeze")
        run.status = "cancelled"
        database.commit()
    elif run.status in ("submitting", "waiting"):
        raise ApiError(409, "MODEL_IN_PROGRESS", "已发送到渠道，暂时不能取消。可重新打开画布查看进度。")
    return snapshot(run)


@router.get("/admin/canvas-runs")
def list_runs(database: DatabaseSession, admin: Admin):
    return [{"id": r.id, "model": r.config["model"], "provider": r.config["provider"], "status": r.status,
             "upstream": r.upstream_id, "message": r.message, "created": r.created_at,
             "cost": r.config["cost"] * r.config["units"], "amount": r.amount,
             "charged": r.amount if not DEVELOPMENT and r.status == "completed" else 0}
            for r in database.scalars(select(CanvasRun).order_by(CanvasRun.created_at.desc()))]


@router.post("/admin/canvas-runs/{task_id}/release")
def release(task_id: UUID, database: DatabaseSession, admin: Admin):
    run = database.get(CanvasRun, task_id, with_for_update=True)
    if not run or run.status != "review":
        raise ApiError(409, "REVIEW_REQUIRED", "只能终止待核查任务。")
    movement(database, run, "unfreeze")
    run.status, run.message = "failed", "管理员核查后终止。"
    audit(database, admin, "终止画布任务", str(task_id))
    database.commit()
    return snapshot(run)
