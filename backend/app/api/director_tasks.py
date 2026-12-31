"""导演分析的创建、快照和订阅。网页退出只断开订阅。"""
import json
from uuid import UUID

import psycopg
from fastapi import APIRouter, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, defer

from app.api.canvas_runs import Generation, price_for, story_inputs
from app.api.director import DirectorStorage
from app.api.errors import ApiError
from app.api.videos import VideoQuoteInput
from app.auth.session import CurrentUser, SessionDigest, session_user
from app.billing.generation import generation_inputs
from app.config import DEVELOPMENT
from app.database.models import DirectorPreview, DirectorTask, Project, User
from app.database.session import DatabaseSession
from app.director.limits import DIRECTOR_BODY_BYTES, check_text, reserve_request
from app.director.outline import single_pass_allowed
from app.jobs.director import changed
from app.jobs.policy import apply_model_channel, generation_options, lock_catalog
from app.jobs.settings import WorkerSettings
from app.providers.privacy import public_message, public_routes

router = APIRouter(prefix="/videos/director/tasks", tags=["AI 导演"], max_body_size=DIRECTOR_BODY_BYTES)


class Source(BaseModel):
    context: str
    baseline: str
    brief: str
    generator_brief: str
    purposes: list[str]


class Start(BaseModel):
    id: UUID
    node_id: str = Field(min_length=1)
    request: VideoQuoteInput
    source: Source


def owned(owner):
    return select(DirectorTask).join(Project).where(Project.owner_id == owner).options(
        defer(DirectorTask.checkpoints), defer(DirectorTask.config),
    )


def snapshot(task):
    return {
        "id": task.id, "node_id": task.node_id,
        "request": {} if task.inputs.get("storyboard") else public_routes(task.inputs["request"]),
        "source": public_routes(task.inputs["source"]),
        "single_pass": task.config.get("single_pass", False),
        "status": task.status, "stage": task.stage, "version": task.version, "parts": task.parts,
        "message": public_message(task.message), "result": task.result, "created_at": task.created_at, "finished_at": task.finished_at,
    }


@router.post("")
def start(body: Start, db: DatabaseSession, user: CurrentUser, storage: DirectorStorage):
    request = body.request
    check_text(request.brief, body.source.model_dump(), body.node_id)
    purposes = body.source.purposes
    notes = "，".join(f"<图片{i + 1}> 仅参考{purpose}" for i, purpose in enumerate(purposes) if i and purpose)
    expected = "\n".join(filter(None, [body.source.brief, f"辅助图用途：{notes}。" if notes else ""]))
    if len(purposes) != len(request.image_asset_ids) or expected != request.brief:
        raise ApiError(422, "SOURCE_MISMATCH", "请核对创作要求和商品图用途。")
    ids = [request.video_asset_id, *request.image_asset_ids]
    inputs = {"request": request.model_dump(mode="json"), "assets": list(map(str, ids)),
              "source": body.source.model_dump()}
    lock_catalog(db)
    if not db.scalar(select(Project.id).where(
        Project.id == request.project_id, Project.owner_id == user.id,
    ).with_for_update()):
        raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")
    # 同一点击的回执丢失，或者从另一个入口重试，均不重复创建分析。
    existing = db.scalar(owned(user.id).where(DirectorTask.id == body.id))
    if existing:
        if existing.inputs != inputs or existing.node_id != body.node_id:
            raise ApiError(409, "TASK_CONFLICT", "分析编号已使用，请刷新任务。")
        return snapshot(existing)
    active = db.scalar(owned(user.id).where(
        DirectorTask.project_id == request.project_id, DirectorTask.node_id == body.node_id,
        DirectorTask.status.in_(("queued", "running", "review")), DirectorTask.inputs == inputs,
    ).order_by(DirectorTask.created_at.desc()))
    if active:
        return snapshot(active)
    config, assets = generation_inputs(
        db, user.id, request.project_id, ids, request.resolution, request.market, request.language, request.selection(db),
    )
    config.pop("keys")
    reserve_request(db, user.id, config)
    config["single_pass"] = single_pass_allowed(
        assets[0].duration_ms, config["video_mode"], request.brief, config["instruction"],
    )
    task = db.scalar(insert(DirectorTask).values(
        id=body.id, node_id=body.node_id, project_id=request.project_id, inputs=inputs, config=config,
    ).on_conflict_do_nothing().returning(DirectorTask))
    if not task:
        raise ApiError(409, "TASK_CONFLICT", "分析编号已使用，请刷新任务。")
    result = snapshot(task)
    db.commit()
    return result


@router.post("/storyboard")
def storyboard(body: Generation, db: DatabaseSession, user: CurrentUser):
    kind = body.options.get("directorKind")
    if (body.options.get("yumu") is not True or body.target.page != "canvas" or kind not in ("original", "remix")
            or len(body.videos) != int(kind == "remix")):
        raise ApiError(422, "DIRECTOR_INPUT", "复刻导演需要一条参考视频，原创导演请移除参考视频。")
    check_text(body.prompt, body.options)
    lock_catalog(db)
    if not db.scalar(select(Project.id).where(
        Project.id == body.target.projectId, Project.owner_id == user.id,
    ).with_for_update()):
        raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")
    video, _ = price_for(body, db, user, drafting=True)
    inputs = {"request": story_inputs(body, video), "source": {}, "storyboard": True,
              "assets": [key.removeprefix("asset:") for key in video["asset_keys"]]}
    existing = db.scalar(owned(user.id).where(DirectorTask.id == body.taskId))
    if existing:
        if existing.inputs != inputs:
            raise ApiError(409, "TASK_CONFLICT", "创作要求已变化，请核对原任务。")
        return snapshot(existing)
    active = db.scalar(owned(user.id).where(
        DirectorTask.project_id == body.target.projectId, DirectorTask.node_id == body.target.nodeId,
        DirectorTask.status.in_(("queued", "running", "review")), DirectorTask.inputs == inputs,
    ))
    if active:
        return snapshot(active)
    director, resolutions, models = generation_options(db)
    if not models["glm"].get("group") or body.options["resolution"] not in resolutions:
        raise ApiError(409, "DIRECTOR_UNAVAILABLE", "请先配置并启用默认导演模型。")
    config = {"keys": {}, "routes": {}, "instruction": director.edit_rules, "single_pass": True}
    apply_model_channel(config, "glm", models["glm"])
    config.pop("keys")
    reserve_request(db, user.id, config)
    task = db.scalar(insert(DirectorTask).values(
        id=body.taskId, project_id=body.target.projectId, node_id=body.target.nodeId, inputs=inputs, config=config,
    ).on_conflict_do_nothing().returning(DirectorTask))
    if not task:
        raise ApiError(409, "TASK_CONFLICT", "分析编号已使用，请核对原任务。")
    result = snapshot(task)
    db.commit()
    return result


@router.post("/storyboard/{preview_id}/revision")
def revise_story(preview_id: UUID, prompts: list[str], db: DatabaseSession, user: CurrentUser):
    check_text(prompts)
    preview = db.scalar(select(DirectorPreview).join(Project).where(
        DirectorPreview.id == preview_id, Project.owner_id == user.id,
    ))
    if not preview or "story" not in preview.inputs:
        raise ApiError(404, "PREVIEW_MISSING", "无法找到导演预览。")
    shots = preview.plan["shots"]
    if len(prompts) != len(shots) or any(not text.strip() or "\x00" in text for text in prompts):
        raise ApiError(422, "PREVIEW_STRUCTURE", "请保留全部镜头并填写分镜内容。")
    plan = {**preview.plan, "shots": [{**row, "direction": text.strip()} for row, text in zip(shots, prompts)]}
    revised = DirectorPreview(project_id=preview.project_id, inputs=preview.inputs, plan=plan)
    db.add(revised)
    db.flush()
    result = {"preview_id": revised.id, **plan}
    db.commit()
    return result


@router.get("")
def history(project_id: UUID, node_id: str, db: DatabaseSession, user: CurrentUser):
    tasks = db.scalars(owned(user.id).where(
        DirectorTask.project_id == project_id, DirectorTask.node_id == node_id,
        DirectorTask.inputs["storyboard"].as_boolean().is_not(True),
    ).order_by(DirectorTask.created_at.desc()))
    return [snapshot(task) for task in tasks]


@router.post("/{task_id}/resume")
def resume(task_id: UUID, version: int, db: DatabaseSession, user: CurrentUser):
    lock_catalog(db)
    task = db.scalar(owned(user.id).where(DirectorTask.id == task_id).with_for_update(of=DirectorTask))
    if not task or task.status != "review" or task.version != version:
        raise ApiError(409, "TASK_CHANGED", "分析已更新，请重新查看。")
    reserve_request(db, user.id, task.config)
    task.status, task.message, task.finished_at, task.sending = "queued", None, None, None
    changed(db, task)
    result = snapshot(task)
    db.commit()
    return result


@router.get("/{task_id}/events")
def events(task_id: UUID, request: Request, db: DatabaseSession, user: CurrentUser, digest: SessionDigest):
    owner = user.id
    query = owned(owner).where(DirectorTask.id == task_id)
    if db.scalar(query) is None:
        raise ApiError(404, "TASK_MISSING", "找不到分析任务。")
    db.commit()
    # 订阅可能比登录会话更长，每次读取快照时一并核对建立连接的会话。
    if not DEVELOPMENT:
        query = query.where(session_user(digest).where(User.id == owner).exists())
    engine = request.app.state.database
    poll = WorkerSettings().poll_seconds

    def stream():
        # 先监听再读，重连和跳号均发送完整可见快照。监听连接独立于 API 事务池。
        url = engine.url.translate_connect_args(database="dbname", username="user")
        with psycopg.connect(**url, autocommit=True) as listener:
            listener.execute(psycopg.sql.SQL("LISTEN {}").format(psycopg.sql.Identifier("director_" + task_id.hex)))
            version = 0
            while True:
                with Session(engine) as session:
                    task = session.scalar(query)
                    if task is None:
                        return
                    current = snapshot(task)
                if current["version"] != version:
                    version = current["version"]
                    yield json.dumps(jsonable_encoder(current), ensure_ascii=False) + "\n"
                else:
                    yield "\n"
                if current["status"] not in ("queued", "running"):
                    return
                for _ in listener.notifies(timeout=poll, stop_after=1):
                    break

    return StreamingResponse(stream(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
