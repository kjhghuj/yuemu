from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select

from app.admin.access import Admin, audit
from app.api.canvas_media import object_key
from app.api.errors import ApiError
from app.api.relays import offerings, studio_role
from app.auth.session import CurrentUser
from app.billing.memberships import member_price
from app.billing.prices import purchase_cost, unit_price
from app.billing.wallets import canvas_movement, lock_wallet
from app.jobs.policy import lock_catalog, read_setting
from app.config import DEVELOPMENT
from app.database.models import CanvasRun, ProductSubmission, ProductUpload, Project
from app.database.session import DatabaseSession
from app.jobs.settings import WorkerSettings
from app.providers.wan3 import TASK_ID
from app.providers.relay import check_duration
from app.storage.oss import get_oss_storage

router = APIRouter()
PRODUCT_IMAGE_LIMIT = 10


class Target(BaseModel):
    page: Literal["canvas"]
    projectId: UUID
    nodeId: str
    slotId: str | None = None


class ImageTarget(BaseModel):
    page: Literal["image"]
    recordId: UUID


class TextPart(BaseModel):
    type: Literal["text"]
    text: str


class ImagePart(BaseModel):
    type: Literal["image_url"]
    key: str


class Message(BaseModel):
    role: Literal["user", "assistant", "system"]
    content: str | list[TextPart | ImagePart]


class Generation(BaseModel):
    taskId: UUID
    target: Target | ImageTarget
    group: str
    model: str
    action: Literal["text", "image", "video", "audio"]
    prompt: str = ""
    messages: list[Message] = []
    images: list[str] = []
    videos: list[str] = []
    audios: list[str] = []
    options: dict[str, str | int | float | bool | None] = {}
    revision: str


class Submission(Generation):
    confirmed: int
    pricing: dict


def product_keys(body: Generation):
    if body.action == "text":
        return [part.key for message in body.messages if isinstance(message.content, list)
                for part in message.content if isinstance(part, ImagePart)]
    return body.images


def check_product_keys(keys):
    if not 1 <= len(keys) <= PRODUCT_IMAGE_LIMIT:
        raise ApiError(422, "PRODUCT_IMAGES", f"请添加商品图，含 Logo 最多 {PRODUCT_IMAGE_LIMIT} 张。")


def task_status(status):
    return {"review": "paused", "queued": "running", "submitting": "running", "waiting": "running"}.get(status, status)


def snapshot(run):
    state = task_status(run.status)
    return {"taskId": run.id, "action": run.config["capability"], "model": run.config["display"],
            "target": run.target, "revision": run.updated_at.isoformat(), "status": state,
            "createdAt": int(run.created_at.timestamp() * 1000), "updatedAt": int(run.updated_at.timestamp() * 1000),
            "result": run.result, "message": run.message, "poll": WorkerSettings().poll_seconds,
            "code": "MODEL_TASK_PAUSED" if state == "paused" else "MODEL_TASK_FAILED"}


def owned(database, owner, task_id, *, lock=False):
    run = database.get(CanvasRun, task_id, with_for_update=lock)
    if not run or run.owner_id != owner:
        raise ApiError(404, "MODEL_TASK_MISSING", "未找到此画布任务。")
    return run


def price_for(body, database, user):
    if body.target.page == "canvas":
        project = database.get(Project, body.target.projectId)
        if not project or project.owner_id != user.id:
            raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在。")
    for provider, channel, item in offerings(database):
        match = (provider, item["model"]) if DEVELOPMENT else ("platform", item["public_id"])
        if match == (body.group, body.model) and item["capability"] == body.action:
            break
    else:
        raise ApiError(422, "MODEL_UNAVAILABLE", "所选模型未开放，请重新选择。")
    if body.target.page == "image":
        check_product_keys(product_keys(body))
        if studio_role(provider, channel, item, read_setting(database, "relay-routing")) != body.action:
            raise ApiError(409, "MODEL_UNAVAILABLE", "电商作图模型已变更，请刷新后重新确认。")
        if body.action == "image" and (not body.images or body.options.get("count") != 1
                or body.options.get("ratio") not in ("1:1", "3:4", "9:16") or set(body.options) != {"count", "ratio"}):
            raise ApiError(422, "MODEL_OPTIONS", "请添加商品图，选择画幅后生成单张图片。")
    field = {"image": "count", "video": "seconds"}.get(body.action)
    try:
        quantity = int(str(body.options.get(field, 1))) if field else 1
    except ValueError:
        raise ApiError(422, "MODEL_OPTIONS", "请检查数量和时长。") from None
    if quantity <= 0 or body.action == "video" and "seconds" not in body.options:
        raise ApiError(422, "MODEL_OPTIONS", "请检查数量和时长。")
    if (body.action == "text" and not body.messages or body.action != "text" and not body.prompt.strip()
            or body.action != "video" and (body.videos or body.audios)
            or body.action not in ("video", "image") and body.images):
        raise ApiError(422, "MODEL_INPUT", "请检查生成内容和参考素材。")
    if body.action == "video":
        check_duration({**item, "provider": channel["provider"]}, quantity, body.options.get("resolution"))
    units = 1 if item["unit"] in ("call", "video_call") else quantity
    resolution = body.options.get("resolution")
    if body.action == "video" and any(item.get(k) and body.options.get(field) not in item[k]
                                      for k, field in (("resolutions", "resolution"), ("ratios", "ratio"))):
        raise ApiError(422, "MODEL_OPTIONS", "请检查所选模型支持的分辨率和画幅。")
    price = unit_price(database, item["public_id"], item["unit"], resolution)
    if price is None:
        raise ApiError(422, "PRICE_MISSING", "所选规格尚未定价，请在价格管理中设置。")
    pricing = member_price(database, user.id, item["public_id"], item["unit"], resolution, price, units)
    has_image = any(isinstance(part, ImagePart) for m in body.messages if isinstance(m.content, list)
                    for part in m.content)
    if body.action != "text" or has_image:
        get_oss_storage()
    if body.revision != item["revision"]:
        raise ApiError(409, "PRICE_CHANGED", "模型或价格发生变化，请刷新后重新确认。")
    config = {**item, "provider": channel["provider"], "group": provider, "channel": channel["name"],
              "endpoint": channel["endpoint"], "display": body.model, "units": units}
    config["cost"] = purchase_cost(item, resolution)
    config["price"] = price
    config["pricing"] = pricing
    return config, pricing["total"]


@router.post("/canvas-runs/quote")
def quote(body: Generation, database: DatabaseSession, user: CurrentUser):
    config, total = price_for(body, database, user)
    return {"total": total, "pricing": config["pricing"]}


def lock_uploads(database, owner, ids):
    uploads = database.scalars(select(ProductUpload).where(
        ProductUpload.owner_id == owner, ProductUpload.id.in_(ids),
        ProductUpload.ready.is_(True), ProductUpload.cleaned_at.is_(None),
    ).order_by(ProductUpload.id).with_for_update()).all()
    if len(uploads) != len(set(ids)):
        raise ApiError(409, "PRODUCT_EXPIRED", "素材已清理或上传未完成，请重新选择图片。")
    return uploads


@router.post("/product-images/{task_id}/prepare")
def prepare_product(task_id: UUID, keys: list[str], database: DatabaseSession, user: CurrentUser):
    check_product_keys(keys)
    lock_wallet(database, user.id)
    ids = [object_key(user.id, key) for key in keys]
    pending = database.get(ProductSubmission, (user.id, task_id))
    if database.get(CanvasRun, task_id) or pending and pending.images != ids:
        raise ApiError(409, "MODEL_TASK_CONFLICT", "请核实原任务后重新报价。")
    if not pending:
        lock_uploads(database, user.id, ids)
        database.add(ProductSubmission(owner_id=user.id, task_id=task_id, images=ids))
        database.commit()
    return {"taskId": task_id}


@router.post("/product-images/{task_id}/resolve")
def resolve_product(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    # 与建单串行，核实先到时关闭编号，避免迟到的 POST 再冻结余额。
    lock_wallet(database, user.id)
    run = database.get(CanvasRun, task_id)
    if run:
        if run.owner_id != user.id or run.target["page"] != "image":
            raise ApiError(404, "MODEL_TASK_MISSING", "未找到此作图任务。")
        return snapshot(run)
    pending = database.get(ProductSubmission, (user.id, task_id))
    if pending is None:
        database.add(ProductSubmission(owner_id=user.id, task_id=task_id))
    else:
        pending.images = None
    database.commit()
    return None


@router.post("/canvas-runs")
def submit(body: Submission, database: DatabaseSession, user: CurrentUser):
    target = body.target.model_dump(mode="json", exclude_none=True)
    payload = body.model_dump(exclude={"taskId", "target", "confirmed", "pricing"})
    lock_catalog(database)
    lock_wallet(database, user.id)
    prior = database.get(CanvasRun, body.taskId)
    if prior:
        if prior.owner_id != user.id or prior.target != target or prior.payload != payload:
            raise ApiError(409, "MODEL_TASK_CONFLICT", "任务编号与本次生成不匹配。")
        return snapshot(prior)
    config, total = price_for(body, database, user)
    if total != body.confirmed or body.pricing != config["pricing"]:
        raise ApiError(409, "PRICE_CHANGED", f"权益或报价变化，原价款 {body.confirmed} 分，现应付 {total} 分，请重新确认。")
    if body.target.page == "image":
        pending = database.get(ProductSubmission, (user.id, body.taskId))
        ids = [object_key(user.id, key) for key in product_keys(body)]
        if not pending or pending.images != ids or body.target.recordId != body.taskId:
            raise ApiError(409, "SUBMISSION_CLOSED", "提交已关闭或素材发生变化，请重新报价。")
        for upload in lock_uploads(database, user.id, ids):
            upload.ordered = True
        database.delete(pending)
    run = CanvasRun(id=body.taskId, owner_id=user.id, config=config, target=target, payload=payload,
                    amount=total, status="queued")
    canvas_movement(database, run, "freeze")
    database.add(run)
    database.commit()
    return snapshot(run)


def product_summaries(database, owner, ids=None):
    poll = WorkerSettings().poll_seconds
    query = select(
        CanvasRun.id, CanvasRun.status, CanvasRun.created_at, CanvasRun.amount, CanvasRun.message,
        CanvasRun.config["capability"].astext.label("action"), CanvasRun.config["display"].astext.label("model"),
        CanvasRun.payload["options"]["ratio"].astext.label("ratio"),
    ).where(CanvasRun.owner_id == owner, CanvasRun.target["page"].astext == "image")
    if ids is not None:
        query = query.where(CanvasRun.id.in_(ids))
    else:
        query = query.order_by(CanvasRun.created_at.desc(), CanvasRun.id.desc())
    return [{"taskId": r.id, "status": task_status(r.status), "createdAt": int(r.created_at.timestamp() * 1000),
             "action": r.action, "model": r.model, "amount": r.amount, "ratio": r.ratio, "message": r.message,
             "poll": poll} for r in database.execute(query)]


@router.get("/product-images")
def product_images(database: DatabaseSession, user: CurrentUser):
    return product_summaries(database, user.id)


@router.post("/product-images/status")
def product_status(ids: list[UUID], database: DatabaseSession, user: CurrentUser):
    return product_summaries(database, user.id, ids)


@router.get("/canvas-runs/{task_id}")
def read_run(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    return snapshot(owned(database, user.id, task_id))


@router.post("/canvas-runs/{task_id}/cancel")
def cancel(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    run = owned(database, user.id, task_id, lock=True)
    if run.status == "queued":
        canvas_movement(database, run, "unfreeze")
        run.status = "cancelled"
        database.commit()
    elif run.status in ("submitting", "waiting"):
        raise ApiError(409, "MODEL_IN_PROGRESS", "已发送到渠道，暂时不能取消。可重新打开画布查看进度。")
    return snapshot(run)


@router.get("/admin/canvas-runs")
def list_runs(database: DatabaseSession, admin: Admin):
    return [{"id": r.id, "model": r.config["model"], "provider": r.config["provider"], "status": r.status,
             "channel": r.config["channel"], "kind": r.config["capability"], "owner": r.owner_id,
             "upstream": r.upstream_id, "message": r.message, "created": r.created_at,
             "cost": r.config["cost"] * r.config["units"] if r.config["cost"] is not None else None, "amount": r.amount,
             "charged": r.amount if not DEVELOPMENT and r.status == "completed" else 0}
            for r in database.scalars(select(CanvasRun).order_by(CanvasRun.created_at.desc()))]


@router.post("/admin/canvas-runs/{task_id}/release")
def release(task_id: UUID, database: DatabaseSession, admin: Admin):
    run = database.get(CanvasRun, task_id, with_for_update=True)
    if not run or run.status != "review":
        raise ApiError(409, "REVIEW_REQUIRED", "只能终止待核查任务。")
    canvas_movement(database, run, "unfreeze")
    run.status, run.message = "failed", "管理员核查后终止。"
    audit(database, admin, "终止画布任务", str(task_id))
    database.commit()
    return snapshot(run)


class Resume(BaseModel):
    upstream: str


@router.post("/admin/canvas-runs/{task_id}/resume")
def resume(task_id: UUID, body: Resume, database: DatabaseSession, admin: Admin):
    run = database.get(CanvasRun, task_id, with_for_update=True)
    if not run or run.status != "review":
        raise ApiError(409, "REVIEW_REQUIRED", "只能恢复待核查任务。")
    if run.config["provider"] == "beeftv" and run.config["capability"] != "text":
        expected_id = str(run.id)
    elif run.config["capability"] == "video":
        expected_id = run.upstream_id or body.upstream
    else:
        raise ApiError(409, "REVIEW_REQUIRED", "同步任务没有渠道查询接口。")
    if body.upstream != expected_id or not TASK_ID.fullmatch(expected_id):
        raise ApiError(422, "REVIEW_REQUIRED", "请核对渠道任务号。")
    run.upstream_id = expected_id
    run.status, run.message, run.available_at = "waiting", None, datetime.now(UTC)
    audit(database, admin, "恢复画布任务查询", f"{task_id} / {expected_id}")
    database.commit()
    return snapshot(run)
