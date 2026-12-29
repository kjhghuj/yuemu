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

from app.api.director import DirectorStorage
from app.api.errors import ApiError
from app.api.videos import VideoQuoteInput
from app.auth.session import CurrentUser
from app.billing.generation import generation_inputs
from app.database.models import DirectorTask, Project
from app.database.session import DatabaseSession
from app.director.limits import DIRECTOR_BODY_BYTES, check_text, reserve_request
from app.director.outline import single_pass_allowed
from app.jobs.director import changed
from app.jobs.policy import lock_catalog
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
        "id": task.id, "node_id": task.node_id, "request": public_routes(task.inputs["request"]),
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


@router.get("")
def history(project_id: UUID, node_id: str, db: DatabaseSession, user: CurrentUser):
    tasks = db.scalars(owned(user.id).where(
        DirectorTask.project_id == project_id, DirectorTask.node_id == node_id,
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
def events(task_id: UUID, request: Request, db: DatabaseSession, user: CurrentUser):
    owner = user.id
    query = owned(owner).where(DirectorTask.id == task_id)
    if db.scalar(query) is None:
        raise ApiError(404, "TASK_MISSING", "找不到分析任务。")
    db.commit()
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
