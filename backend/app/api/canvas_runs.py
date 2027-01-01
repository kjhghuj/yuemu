import json
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel
from sqlalchemy import select

from app.admin.access import Admin, audit
from app.api.canvas_media import object_key
from app.api.errors import ApiError
from app.api.relays import model_label, offerings, studio_role
from app.providers.privacy import channel_label, opaque_id, public_message
from app.auth.session import CurrentUser
from app.billing.memberships import member_price
from app.billing.prices import purchase_cost
from app.billing.wallets import canvas_movement, lock_wallet
from app.jobs.policy import GenerationLimits, lock_catalog, read_setting, video_resolutions
from app.config import DEVELOPMENT
from app.database.models import Asset, CanvasRun, DirectorPreview, DirectVideoOutput, ProductSubmission, ProductUpload, Project, ProjectVersion
from app.database.session import DatabaseSession
from app.jobs.publication import OUTPUT_RETENTION
from app.jobs.settings import WorkerSettings
from app.providers.wan3 import RATIOS, TASK_ID
from app.providers.relay import check_duration, reference_modes
from app.storage.oss import get_oss_storage

router = APIRouter()
PRODUCT_IMAGE_LIMIT = 10
VIDEO_GENERATOR = "yumu-ecommerce:video-generator"


class VideoTarget(BaseModel):
    projectId: UUID
    nodeId: str


class Target(VideoTarget):
    page: Literal["canvas"]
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


def check_product_keys(keys):
    if not 1 <= len(keys) <= PRODUCT_IMAGE_LIMIT:
        raise ApiError(422, "PRODUCT_IMAGES", f"请添加商品图，含 Logo 最多 {PRODUCT_IMAGE_LIMIT} 张。")


def task_status(status):
    return {"review": "paused", "queued": "running", "submitting": "running", "waiting": "running"}.get(status, status)


def snapshot(run):
    state = task_status(run.status)
    product = run.target["page"] == "image"
    expired = run.config.get("yumu") and state == "completed" and run.updated_at + OUTPUT_RETENTION <= datetime.now(UTC)
    return {"taskId": run.id, "action": run.config["capability"], "model": model_label(run.config["public_id"]),
            "target": run.target, "revision": run.updated_at.isoformat(), "status": state,
            "createdAt": int(run.created_at.timestamp() * 1000), "updatedAt": int(run.updated_at.timestamp() * 1000),
            "stage": "soundtrack" if run.config.get("composing") and state in ("paused", "running") else
                     ("generation" if "design" in run.config else "analysis") if product and state == "running" else None,
            "result": None if product and isinstance(run.result, str) else run.result,
            "message": "成片已过期。" if expired else public_message(run.message), "poll": WorkerSettings().poll_seconds,
            "code": "MODEL_TASK_PAUSED" if state == "paused" else "MODEL_TASK_FAILED"}


def owned(database, owner, task_id, *, lock=False):
    run = database.get(CanvasRun, task_id, with_for_update=lock)
    if not run or run.owner_id != owner:
        raise ApiError(404, "MODEL_TASK_MISSING", "未找到此画布任务。")
    return run


def check_saved_video(database, project, body):
    version = database.get(ProjectVersion, (project.id, project.version))
    document = version.document if version and version.document else {}
    node_id = body.target.nodeId
    nodes = document.get("nodes", [])
    settings = next((n for n in nodes if n.get("id") == node_id and n.get("type") == VIDEO_GENERATOR), None)
    data = node_settings(settings or {})
    model = json.dumps([body.group, body.model], ensure_ascii=False, separators=(",", ":"))
    if (data.get("pendingRunId") != str(body.taskId) or str(data.get("brief", "")).strip() != body.prompt.strip()
            or data.get("directModel") and data["directModel"] != model
            or str(data.get("seconds")) != str(body.options.get("seconds"))
            or any(data.get(k) != body.options[k] for k in ("resolution", "ratio"))):
        raise ApiError(409, "MODEL_TASK_CONFLICT", "画布设置已变化，请重新保存并确认。")
    sources = [e["fromNodeId"] for e in document["connections"] if e.get("toNodeId") == node_id]
    inputs = [n for n in nodes if n.get("id") in sources]
    pictures = [node_settings(n) for n in inputs if n.get("type") == "yumu-ecommerce:product-images"]
    clips = [node_settings(n) for n in inputs if n.get("type") == "yumu-ecommerce:reference-video"]
    if len(pictures) > 1 or len(clips) > 1 or len(pictures) + len(clips) != len(sources):
        raise ApiError(409, "MODEL_INPUT", "请检查创作组的素材连线。")
    slots = pictures[0].get("images", []) if pictures else []
    clip = clips[0] if clips else {}
    notes = "，".join(f"<图片{i + 1}> 仅参考{image['purpose']}" for i, image in enumerate(slots) if i and image.get("purpose"))
    soundtrack = data.get("audioId") if data.get("soundtrack") else None
    if (any(item.get("uploading") or item.get("error") for item in [clip, *slots])
            or body.images != ["asset:" + str(i.get("assetId")) for i in slots]
            or body.videos != (["asset:" + clip["assetId"]] if clip.get("assetId") else [])
            or body.audios != (["asset:" + data["audioId"]] if data.get("audioId") and not soundtrack else [])
            or body.options.get("soundtrack") != soundtrack
            or soundtrack and (body.options.get("audioStart") != data.get("audioStart", 0)
                               or body.options.get("audioLoop") != data.get("audioLoop", False))
            or body.options.get("imageNotes", "") != notes
            or body.options.get("selection", "auto") != data.get("inputMode", "auto")):
        raise ApiError(409, "MODEL_TASK_CONFLICT", "参考素材或用途已变化，请重新确认。")
    story = data.get("story") or {}
    if (data.get("directorKind") != body.options.get("directorKind") or data.get("storyTask")
            or story.get("preview_id") != body.options.get("previewId")
            or bool(story) != bool(body.options.get("previewId")) or story.get("edited")):
        raise ApiError(409, "REVIEW_REQUIRED", "请先确认当前导演定稿。")
    targets = [edge.get("toNodeId") for edge in document["connections"] if edge.get("fromNodeId") == node_id]
    reviews = [n for n in nodes if n.get("type") == "yumu-ecommerce:review" and n.get("id") and n["id"] in targets]
    if (data.get("useDirector") or len(reviews) > 1
            or reviews and sum(e.get("toNodeId") == reviews[0]["id"] for e in document["connections"]) != 1
            or any(node_settings(n).get(k) for n in reviews for k in ("director", "analysisId", "pendingKey", "jobId"))):
        raise ApiError(409, "REVIEW_REQUIRED", "请回到 AI 导演核对当前方案。")


def node_settings(node):
    metadata = node.get("metadata")
    values = metadata.get("yumu") if isinstance(metadata, dict) else None
    return values if isinstance(values, dict) else {}


def direct_assets(database, owner, body, config):
    modes = reference_modes(config["provider"], config["model"])
    mode = body.options.get("mode")
    selection = body.options.get("selection", "auto")
    frames = len(body.images) in (1, 2) and not body.videos and not body.audios and "frames" in modes
    if body.audios and ("audio" not in modes or not (body.images or body.videos)):
        raise ApiError(422, "MODEL_INPUT", "音频参考需要支持该用途的模型和图片或视频。")
    actual = "text" if not (body.images or body.videos or body.audios) else "reference"
    if frames and selection != "reference":
        actual = "first" if len(body.images) == 1 else "frames"
    expected = "frames" if actual in ("first", "frames") else "reference"
    if (selection not in ("auto", actual) or mode != expected or actual != "text" and mode not in modes):
        raise ApiError(422, "MODEL_INPUT", "当前模型不支持所选素材组合或用途。")
    soundtrack = body.options.get("soundtrack")
    if soundtrack and (not isinstance(soundtrack, str) or body.audios or body.options.get("generateAudio") is not False):
        raise ApiError(422, "MODEL_INPUT", "成片原声将替换生成音轨，请检查声音方案。")
    audio = ["asset:" + soundtrack] if soundtrack else body.audios
    keys = {}
    for kind, values, label in (("image", body.images, "图片"), ("video", body.videos, "视频"), ("audio", audio, "音频")):
        for index, key in enumerate(values, 1):
            try:
                asset_id = UUID(key.removeprefix("asset:"))
            except ValueError:
                raise ApiError(422, "MODEL_INPUT", "参考素材编号无效。") from None
            asset = database.get(Asset, asset_id, with_for_update={"read": True})
            if (key != f"asset:{asset_id}" or not asset or asset.owner_id != owner or asset.kind != kind
                    or asset.status != "ready" or asset.cleaned_at or asset.expires_at <= datetime.now(UTC)):
                raise ApiError(422, "MODEL_INPUT", f"{label} {index} 不可用、未就绪或已过期，请检查素材。")
            if kind == "audio" and soundtrack:
                start = body.options.get("audioStart")
                if (type(start) not in (int, float) or not 0 <= start * 1000 < asset.duration_ms
                        or type(body.options.get("audioLoop")) is not bool):
                    raise ApiError(422, "MODEL_INPUT", "请选择音频范围内的起点和补齐方式。")
            elif kind == "audio" and config["provider"] == "savorheart" and (asset.size > 15_000_000 or asset.duration_ms > 15_000):
                raise ApiError(422, "MODEL_INPUT", "当前模型的参考音频不能超过 15 MB 或 15 秒，请更换音频或调整用途。")
            keys[key] = asset.object_key
    return keys


def story_inputs(body, config):
    request = body.model_dump(mode="json", exclude={"taskId", "revision", "confirmed", "pricing", "messages"})
    request["options"].pop("previewId", None)
    return {"story": request, "route": [config["group"], config["model"]]}


def story_content(request):
    # 保留导演任务完整输入，复用定稿时只比较创作条件和素材。
    options = request["options"].copy()
    for key in ("resolution", "ratio"):
        options.pop(key, None)
    if options.get("selection") == "auto":
        options.pop("mode", None)
    return {**{k: v for k, v in request.items() if k not in ("group", "model")}, "options": options}


def price_for(body, database, user, *, drafting=False):
    product = body.target.page == "image"
    yumu = body.options.get("yumu") is True
    if yumu:
        if (product or body.action != "video" or not body.target.nodeId.strip() or body.target.slotId is not None or body.messages
                or body.options.get("ratio") not in RATIOS):
            raise ApiError(422, "MODEL_INPUT", "请检查视频生成设置及输入素材。")
        review = select(CanvasRun.id).where(
            CanvasRun.owner_id == user.id, CanvasRun.config["yumu"].as_boolean().is_(True),
            CanvasRun.target == body.target.model_dump(mode="json", exclude_none=True), CanvasRun.status == "review",
        )
        if database.scalar(select(review.exists())):
            raise ApiError(409, "REVIEW_REQUIRED", "当前创作组仍有任务待核查，请勿重复提交。")
        limits = GenerationLimits(**read_setting(database, "limits"))
        if body.options.get("resolution") not in video_resolutions(database, limits):
            raise ApiError(409, "GENERATION_PAUSED", "当前清晰度已暂停接单，请稍后再试。")
    if product:
        if (body.action != "image" or body.messages or body.options.get("count") != 1
                or body.options.get("ratio") not in ("1:1", "3:4", "9:16")
                or body.options.get("scene") not in ("封面图", "副图", "详情图")
                or set(body.options) != {"count", "ratio", "scene"}):
            raise ApiError(422, "MODEL_OPTIONS", "请选择图种和画幅，每次生成一张商品图。")
        check_product_keys(body.images)
        route = read_setting(database, "relay-routing")
    if body.target.page == "canvas":
        submitting_video = body.action == "video" and isinstance(body, Submission)
        project = database.get(Project, body.target.projectId, with_for_update={"read": True} if submitting_video else None)
        if not project or project.owner_id != user.id:
            raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在。")
        if submitting_video and yumu:
            check_saved_video(database, project, body)
        elif submitting_video and database.scalar(select(ProjectVersion.document.contains(
            {"nodes": [{"id": body.target.nodeId, "type": VIDEO_GENERATOR}]}
        )).where(ProjectVersion.project_id == project.id, ProjectVersion.version == project.version)):
            raise ApiError(409, "MODEL_TASK_CONFLICT", "请从创作设置提交视频。")
    catalog = list(offerings(database, user.id))
    for provider, channel, item in catalog:
        match = (opaque_id(provider) if DEVELOPMENT else "platform", item["public_id"])
        if match == (body.group, body.model) and DEVELOPMENT and item["revision"] != body.revision:
            continue
        if match == (body.group, body.model) and item["capability"] == body.action:
            if product and studio_role(provider, channel, item, route) != "image":
                continue
            break
    else:
        raise ApiError(422, "MODEL_UNAVAILABLE", "所选模型未开放，请重新选择。")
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
    spec = resolution if item["unit"] in ("second", "video_call") else item["unit"]
    price = item["prices"].get(spec)
    if price is None:
        raise ApiError(422, "PRICE_MISSING", "所选规格尚未定价，请在价格管理中设置。")
    pricing = member_price(database, user.id, item["public_id"], item["unit"], resolution, price, units)
    has_image = any(isinstance(part, ImagePart) for m in body.messages if isinstance(m.content, list)
                    for part in m.content)
    if body.action != "text" or has_image:
        get_oss_storage()
    if body.revision != item["revision"]:
        raise ApiError(409, "PRICE_CHANGED", "模型或价格发生变化，请刷新后重新确认。")
    config = {**item, "provider": channel["provider"], "group": provider,
              "endpoint": channel["endpoint"], "display": body.model, "units": units}
    config["cost"] = purchase_cost(item, resolution)
    config["price"] = price
    if yumu:
        config["yumu"] = True
        config["asset_keys"] = direct_assets(database, user.id, body, config)
        if not drafting and (body.options.get("directorKind") or body.options.get("previewId")):
            try:
                preview = database.get(DirectorPreview, UUID(str(body.options.get("previewId"))))
            except ValueError:
                preview = None
            if (not preview or preview.project_id != body.target.projectId or "story" not in preview.inputs
                    or story_content(preview.inputs["story"]) != story_content(story_inputs(body, config)["story"])):
                raise ApiError(409, "REVIEW_REQUIRED", "素材、时长或创作要求已改变，请重新分镜或恢复原设置。")
            shots = preview.plan["shots"]
            if isinstance(body, Submission):
                version = database.get(ProjectVersion, (project.id, project.version))
                node = next(n for n in version.document["nodes"] if n["id"] == body.target.nodeId)
                if node_settings(node)["story"]["shots"] != shots:
                    raise ApiError(409, "REVIEW_REQUIRED", "分镜内容已变化，请重新定稿。")
            config["story_prompt"] = "\n".join(
                f"{s['start_ms'] / 1000:g}–{s['end_ms'] / 1000:g}秒：{s['direction']}" for s in shots
            )
    if product:
        # 两个模型各自应用会员权益，只给本次成图生成一份可复核的总报价。
        for group, source, model in catalog:
            if studio_role(group, source, model, route) == "text" and "call" in model["prices"]:
                break
        else:
            raise ApiError(422, "MODEL_UNAVAILABLE", "商品图服务暂不可用，请联系管理员核对作图配置。")
        fee = model["prices"]["call"]
        analysis = member_price(database, user.id, model["public_id"], "call", None, fee, 1)
        if analysis["period"] != pricing["period"] or analysis["version"] != pricing["version"]:
            raise ApiError(409, "PRICE_CHANGED", "会员权益已变化，请重新确认报价。")
        config["analysis"] = {**model, "group": group, "provider": source["provider"],
                              "endpoint": source["endpoint"], "price": fee}
        pricing["analysisRevision"] = model["revision"]
        for key in ("base", "saving", "total", "price"):
            pricing[key] += analysis[key]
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


def close_submission(database, user, task_id, *, video=False):
    # 两种电商任务共用已关闭编号。持有钱包锁，核实先到时阻止迟到的提交再冻结余额。
    pending = database.get(ProductSubmission, (user.id, task_id))
    if pending is None:
        database.add(ProductSubmission(owner_id=user.id, task_id=task_id))
    elif video and pending.images is not None:
        raise ApiError(409, "MODEL_TASK_CONFLICT", "任务编号与本次生成不匹配。")
    else:
        pending.images = None
    database.commit()


@router.post("/product-images/{task_id}/resolve")
def resolve_product(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    lock_wallet(database, user.id)
    run = database.get(CanvasRun, task_id)
    if run:
        if run.owner_id != user.id or run.target["page"] != "image":
            raise ApiError(404, "MODEL_TASK_MISSING", "未找到此作图任务。")
        return snapshot(run)
    close_submission(database, user, task_id)


@router.post("/videos/runs/{task_id}/resolve")
def resolve_video(task_id: UUID, body: VideoTarget, database: DatabaseSession, user: CurrentUser):
    lock_wallet(database, user.id)
    run = database.get(CanvasRun, task_id)
    if run:
        if (run.owner_id != user.id or not run.config.get("yumu")
                or run.target != {"page": "canvas", **body.model_dump(mode="json")}):
            raise ApiError(409, "MODEL_TASK_CONFLICT", "任务编号与本次生成不匹配。")
        return snapshot(run)
    close_submission(database, user, task_id, video=True)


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
    if body.options.get("yumu") is True and database.get(ProductSubmission, (user.id, body.taskId)):
        raise ApiError(409, "SUBMISSION_CLOSED", "提交已关闭，请重新报价。")
    config, total = price_for(body, database, user)
    if total != body.confirmed or body.pricing != config["pricing"]:
        if body.target.page == "image":
            raise ApiError(409, "PRICE_CHANGED", "图片价格或会员权益已变化，请重新确认报价。")
        raise ApiError(409, "PRICE_CHANGED", f"权益或报价变化，原价款 {body.confirmed} 分，现应付 {total} 分，请重新确认。")
    if body.target.page == "image":
        pending = database.get(ProductSubmission, (user.id, body.taskId))
        ids = [object_key(user.id, key) for key in body.images]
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
        CanvasRun.id, CanvasRun.status, CanvasRun.created_at, CanvasRun.updated_at, CanvasRun.amount, CanvasRun.message,
        CanvasRun.config["design"].is_not(None).label("designed"),
        CanvasRun.config["capability"].astext.label("action"), CanvasRun.config["public_id"].astext.label("model"),
        CanvasRun.payload["options"]["ratio"].astext.label("ratio"),
    ).where(CanvasRun.owner_id == owner, CanvasRun.target["page"].astext == "image",
            CanvasRun.config["capability"].astext == "image")
    if ids is not None:
        query = query.where(CanvasRun.id.in_(ids))
    else:
        query = query.order_by(CanvasRun.created_at.desc(), CanvasRun.id.desc())
    return [{"taskId": r.id, "status": task_status(r.status), "createdAt": int(r.created_at.timestamp() * 1000),
             "updatedAt": int(r.updated_at.timestamp() * 1000),
             "stage": ("generation" if r.designed else "analysis") if task_status(r.status) == "running" else None,
             "action": r.action, "model": model_label(r.model), "amount": r.amount, "ratio": r.ratio, "message": public_message(r.message),
             "poll": poll} for r in database.execute(query)]


@router.get("/product-images")
def product_images(database: DatabaseSession, user: CurrentUser):
    return product_summaries(database, user.id)


@router.post("/product-images/status")
def product_status(ids: list[UUID], database: DatabaseSession, user: CurrentUser):
    return product_summaries(database, user.id, ids)


@router.get("/videos/runs")
def video_runs(database: DatabaseSession, user: CurrentUser, response: Response,
               project_id: UUID | None = None, active_only: bool = False):
    query = select(
        CanvasRun.id, CanvasRun.target, CanvasRun.status, CanvasRun.created_at, CanvasRun.message, CanvasRun.amount,
        CanvasRun.config["public_id"].astext.label("model"), CanvasRun.payload["options"].label("options"),
        DirectVideoOutput,
    ).outerjoin(DirectVideoOutput, DirectVideoOutput.id == CanvasRun.id).where(
        CanvasRun.owner_id == user.id, CanvasRun.config["yumu"].as_boolean().is_(True),
    )
    if project_id:
        query = query.where(CanvasRun.target["projectId"].astext == str(project_id))
    if active_only:
        query = query.where(CanvasRun.status.in_(("queued", "submitting", "waiting", "review")))
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(UTC)
    rows = []
    for run in database.execute(query.order_by(CanvasRun.created_at.desc(), CanvasRun.id.desc())):
        output = run.DirectVideoOutput if run.status == "completed" else None
        cover = None
        if output and not output.cleaned_at and output.expires_at > now:
            cover = get_oss_storage().sign_download(output.cover_key, output.expires_at)
        rows.append({
            "taskId": run.id, "project_id": run.target["projectId"], "node_id": run.target["nodeId"],
            "model": model_label(run.model), "status": task_status(run.status), "message": public_message(run.message),
            "created_at": run.created_at, "amount": run.amount, "charged_fen": run.amount if output and not DEVELOPMENT else 0,
            "resolution": run.options["resolution"], "ratio": run.options["ratio"],
            "duration_ms": output.duration_ms if output else int(run.options["seconds"]) * 1000,
            "cover_url": cover, "expires_at": output.expires_at if output else None, "retention_days": OUTPUT_RETENTION.days,
        })
    return rows


@router.post("/videos/runs/{task_id}/soundtrack")
def retry_soundtrack(task_id: UUID, database: DatabaseSession, user: CurrentUser):
    run = owned(database, user.id, task_id, lock=True)
    if run.status != "review" or not run.config.get("composing"):
        raise ApiError(409, "REVIEW_REQUIRED", "当前任务无需恢复合成，请刷新查看。")
    run.status, run.message, run.available_at = "waiting", None, datetime.now(UTC)
    database.commit()
    return snapshot(run)


@router.get("/videos/runs/{task_id}/download")
def download_video_run(task_id: UUID, database: DatabaseSession, user: CurrentUser, response: Response):
    output = database.scalar(select(DirectVideoOutput).join(CanvasRun).where(
        CanvasRun.id == task_id, CanvasRun.owner_id == user.id, CanvasRun.status == "completed",
        CanvasRun.config["yumu"].as_boolean().is_(True), DirectVideoOutput.cleaned_at.is_(None),
        DirectVideoOutput.expires_at > datetime.now(UTC),
    ))
    if not output:
        raise ApiError(404, "VIDEO_OUTPUT_NOT_FOUND", "成片不存在或已过期。")
    response.headers["Cache-Control"] = "no-store"
    return {"url": get_oss_storage().sign_download(output.video_key, output.expires_at)}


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
    return [{"id": r.id, "model": model_label(r.config["public_id"]), "status": r.status,
             "channel": channel_label(r.config["group"]), "owner": r.owner_id,
             "resume": resume_mode(r), "upstream": opaque_id(r.upstream_id) if r.upstream_id else None,
             "message": public_message(r.message), "created": r.created_at,
             "cost": run_cost(r.config), "amount": r.amount,
             "charged": r.amount if not DEVELOPMENT and r.status == "completed" else 0}
            for r in database.scalars(select(CanvasRun).order_by(CanvasRun.created_at.desc()))]


def run_cost(config):
    analysis_cost = config["analysis"].get("cost") if "analysis" in config else 0
    if config["cost"] is not None and analysis_cost is not None:
        return config["cost"] * config["units"] + analysis_cost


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


def resume_mode(run):
    if run.config["provider"] == "beeftv" and run.config["capability"] != "text":
        return "local"
    if run.config["capability"] == "video" and run.upstream_id:
        return "remote"


class Resume(BaseModel):
    upstream: str


@router.post("/admin/canvas-runs/{task_id}/resume")
def resume(task_id: UUID, body: Resume, database: DatabaseSession, admin: Admin):
    run = database.get(CanvasRun, task_id, with_for_update=True)
    if not run or run.status != "review":
        raise ApiError(409, "REVIEW_REQUIRED", "只能恢复待核查任务。")
    if resume_mode(run) == "local":
        expected_id = str(run.id)
    elif resume_mode(run) == "remote":
        expected_id = run.upstream_id
    else:
        raise ApiError(409, "REVIEW_REQUIRED", "同步任务没有渠道查询接口。")
    reference = opaque_id(run.upstream_id) if run.upstream_id else expected_id
    if body.upstream != reference or not TASK_ID.fullmatch(expected_id):
        raise ApiError(422, "REVIEW_REQUIRED", "请核对渠道任务号。")
    run.upstream_id = expected_id
    run.status, run.message, run.available_at = "waiting", None, datetime.now(UTC)
    audit(database, admin, "恢复画布任务查询", str(task_id))
    database.commit()
    return snapshot(run)
