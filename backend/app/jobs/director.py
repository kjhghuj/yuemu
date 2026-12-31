"""导演任务与视频订单分开领取。流式快照可覆盖，已返回的调用结果按步骤复用。"""
import json
import logging
from contextlib import contextmanager
from dataclasses import asdict, replace
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from uuid import UUID, uuid4

import httpx
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, defer

from app.api.director import director_session, save_preview
from app.api.errors import ApiError
from app.api.videos import VideoQuoteInput
from app.database.models import Asset, DirectorCall, DirectorPreview, DirectorTask, Project
from app.director.timing import DirectorTiming
from app.director.drafts import DirectorSettings
from app.director.limits import reserve_call
from app.jobs import director_proxy
from app.jobs.generate import DirectorServices, director_url, prepare_plan_media
from app.jobs.heavy import HeavySlotLost
from app.jobs.policy import channel_token, lock_catalog, model_key, route_active
from app.providers.privacy import private_markers
from app.jobs.queue import LeaseLost
from app.jobs.segments import plan_data
from app.providers.director_channel import DirectorChannel
from app.providers.glm import (
    DirectorRejected, DirectorResponse, DirectorResponseError, DirectorTransportError, request_director_json, visible_fields,
)

logger = logging.getLogger(__name__)


class ReceiptUnknown(RuntimeError):
    pass


def changed(db, task):
    task.version += 1
    db.execute(select(func.pg_notify("director_" + task.id.hex, str(task.version))))


def finish(task, status, message=None):
    task.status, task.message = status, message
    if status != "review":
        task.checkpoints = {}
    task.finished_at = func.clock_timestamp()
    task.lease_token = task.lease_expires_at = None


def claim(engine, settings):
    with Session(engine) as db, db.begin():
        now = db.scalar(select(func.clock_timestamp()))
        task = db.scalar(select(DirectorTask).where(
            (DirectorTask.status == "queued") |
            ((DirectorTask.status == "running") & (DirectorTask.lease_expires_at <= now))
        ).order_by(DirectorTask.created_at).limit(1).with_for_update(skip_locked=True))
        if not task:
            return None
        changed(db, task)
        if task.sending:
            finish(task, "review", "上次请求的回执不明，请核对后再决定是否重做该步骤。")
            return None
        task.status = "running"
        task.lease_token = uuid4()
        task.lease_expires_at = now + timedelta(seconds=settings.lease_seconds)
        progress = AnalysisProgress(engine, task.id, task.lease_token)
        progress.timing.mark("claim", age_ms=round((now - task.created_at).total_seconds() * 1000))
        return progress


class AnalysisProgress:
    def __init__(self, engine, task_id, token):
        self.timing = DirectorTiming(task_id)
        self.engine, self.task_id, self.token = engine, task_id, token

    def heartbeat(self, settings, done):
        while not done.wait(settings.heartbeat_seconds):
            try:
                with self.locked(lightweight=True) as (_, task):
                    task.lease_expires_at = func.clock_timestamp() + timedelta(seconds=settings.lease_seconds)
            except LeaseLost:
                return
            except SQLAlchemyError:
                logger.warning("导演任务 %s 心跳写入失败", self.task_id)

    @contextmanager
    def locked(self, *, catalog=False, lightweight=False):
        with Session(self.engine, expire_on_commit=False) as db, db.begin():
            if catalog:
                lock_catalog(db)
            query = select(DirectorTask)
            if lightweight:
                query = query.options(defer(DirectorTask.checkpoints), defer(DirectorTask.config), defer(DirectorTask.inputs))
            task = db.scalar(query.where(
                DirectorTask.id == self.task_id, DirectorTask.lease_token == self.token,
                DirectorTask.status == "running", DirectorTask.lease_expires_at > func.clock_timestamp(),
            ).with_for_update())
            if task is None:
                raise LeaseLost()
            yield db, task

    def validating(self):
        with self.locked() as (db, task):
            task.stage = "validate"
            changed(db, task)

    def token_for(self, db, config):
        route = config["routes"]["glm"]
        if not route_active(db, route):
            raise ApiError(409, "DIRECTOR_CHANGED", "导演渠道已停用或变更，请重新选择模型。")
        return channel_token(db, route[0], config["director_channel"]["endpoint"])

    def run(self, stage, ordinal, attempt, send):
        slot = f"{stage}:{ordinal}"
        step = f"{slot}:{attempt}"
        part = {"stage": stage, "ordinal": ordinal, "attempt": attempt, "complete": False}
        with self.locked(catalog=True) as (db, task):
            if cached := task.checkpoints.get(step):
                self.timing.mark(step + ":cached")
                if "error" in cached:
                    raise DirectorResponseError(cached["error"])
                return DirectorResponse(**cached)
            config = task.config
            token = self.token_for(db, config)
            channel = DirectorChannel(**config["director_channel"], api_key=model_key({"glm": token}, "glm"))
            call_id = reserve_call(db, task.project_id, config, stage)
            task.sending = step
            task.stage = stage
            task.parts = {**task.parts, slot: part}
            changed(db, task)

        self.timing.mark(step + ":start")
        first = True

        def publish(fields):
            nonlocal first
            if first and (fields.get("summary") or fields.get("shots")):
                first = False
                self.timing.mark(step + ":visible")
            with self.locked(lightweight=True) as (db, current):
                current.parts = {**current.parts, slot: {**part, **fields}}
                changed(db, current)

        try:
            result = send(channel, publish if stage in ("window", "draft") else None)
            self.timing.usage(step + ":done", result.usage)
            visible = visible_fields(result.document, private_markers(channel.api_key, channel.endpoint), partial=False)
        except DirectorTransportError as error:
            raise ReceiptUnknown from error
        except DirectorRejected:
            raise
        except DirectorResponseError as error:
            self.timing.mark(step + ":invalid")
            # 已收到明确的格式错误，保留该步结论，由原分镜流程决定是否再试。
            with self.locked() as (db, current):
                current.sending = None
                current.checkpoints = {**current.checkpoints, step: {"error": str(error)}}
                current.parts = {**current.parts, slot: part}
                changed(db, current)
            raise
        with self.locked() as (db, current):
            current.sending = None
            current.checkpoints = {**current.checkpoints, step: asdict(result)}
            current.parts = {**current.parts, slot: {**part, **visible, "complete": True}}
            call = db.get(DirectorCall, call_id)
            call.request_id, call.tokens = result.request_id, result.usage
            changed(db, current)
        return result

    def storyboard(self, storage, settings, config, assets, request):
        options = request["options"]
        duration = int(options["seconds"]) * 1000
        instruction = {
            "创作要求": request["prompt"], "目标毫秒": duration, "画幅": options["ratio"],
            "素材用途": options["mode"], "图片标注": options["imageNotes"],
            "声音": "独立原声替换全部音轨，不安排口播" if options.get("soundtrack") else "按创作要求安排声音和口播",
        }
        with httpx.Client(timeout=settings.request_timeout_seconds, trust_env=False) as client:
            services = DirectorServices(settings, storage, client, keys=config["keys"],
                channel={**config["director_channel"], "progress": self}, upload_provider=config.get("director_upload"))
            images = [director_url(services, a.object_key, a.expires_at) for a in assets if a.kind == "image"]
            video = next((a for a in assets if a.kind == "video"), None)
            url = None
            role = "你是原创视频导演。"
            if video:
                with TemporaryDirectory(prefix="yumu-remix-") as folder:
                    key = director_proxy.prepare(self.engine, storage, UUID(request["target"]["projectId"]),
                                                 video, Path(folder), self.timing)
                url = director_url(services, key, video.expires_at)
                instruction["原片毫秒"] = video.duration_ms
                role = ("你是复刻导演。先在返回对象的 source_scenes 数组中按原片时间记录关键镜头，每项含整数 "
                        "start_ms、end_ms 和字符串 summary（动作、语音、创意）。保留核心卖点和画面逻辑，"
                        "按目标时长取舍或扩写，重排动作、口播和字幕。不要把原片切点当成成片时间。"
                        "没有商品图时沿用原片主体。")
            result = request_director_json(
                client, services.director_key, stage="draft", stream=True, video_url=url, image_urls=images,
                system_prompt=role + "根据要求创作可直接提交视频模型的分镜。"
                    "返回 JSON，segments 数组只有一项，其中 shots 数组每项含整数 start_ms、end_ms 和字符串 direction。"
                    "从 0 连续覆盖目标毫秒。每镜 direction 写明主体、动作、运镜、字幕和口播，遵循指定语言。"
                    "不得虚构参考素材。平台编辑要求：" + config["instruction"],
                instruction=json.dumps(instruction, ensure_ascii=False),
            )
        plan = {}
        if video:
            scenes = visible_fields({"scenes": result.document.get("source_scenes")}, (), partial=False)["shots"]
            if not scenes or any(not 0 <= s.get("start_ms", -1) < s.get("end_ms", 0) <= video.duration_ms
                                 or not s["summary"].strip() for s in scenes):
                raise ApiError(422, "DIRECTOR_STRUCTURE", "原片镜头信息不完整，请重新分镜。")
            plan["source_scenes"] = scenes
        shots = visible_fields(result.document, (), partial=False)["shots"]
        cursor = 0
        for shot in shots:
            if shot.get("start_ms") != cursor or shot.get("end_ms", 0) <= cursor or not shot["direction"].strip():
                raise ApiError(422, "DIRECTOR_STRUCTURE", "分镜时间不连续或内容不完整，请重新分镜。")
            cursor = shot["end_ms"]
        if cursor != duration:
            raise ApiError(422, "DIRECTOR_STRUCTURE", "分镜未完整覆盖目标时长，请重新分镜。")
        with self.locked() as (db, task):
            preview = DirectorPreview(id=uuid4(), project_id=task.project_id, inputs=task.inputs["request"], plan={**plan, "shots": shots})
            db.add(preview)
            task.result = {"preview_id": str(preview.id), **preview.plan}
            finish(task, "completed")
            changed(db, task)

    def process(self, storage, settings):
        with self.locked(catalog=True) as (db, task):
            config = dict(task.config)
            config["keys"] = {"glm": self.token_for(db, config)}
            story = task.inputs["request"].get("story")
            if not story:
                body = VideoQuoteInput.model_validate(task.inputs["request"])
            owner_id = db.get(Project, task.project_id).owner_id
            assets = tuple(db.get(Asset, UUID(asset_id)) for asset_id in task.inputs["assets"])
            now = db.scalar(select(func.clock_timestamp()))
            if any(not a or a.owner_id != owner_id or a.status != "ready" or a.expires_at <= now for a in assets):
                raise ApiError(422, "ASSET_EXPIRED", "分析素材已失效，请补齐素材后重新预览。")
        if story:
            return self.storyboard(storage, settings, config, assets, story)
        with director_session(body, storage, (config, assets, settings)) as context:
            services, assets, folder, prefix, deadline, _ = context
            services = replace(services, channel={**services.channel, "progress": self})
            options = DirectorSettings(body.market, body.language, body.resolution, body.ratio, body.brief,
                                       instruction=config["instruction"], video_mode=config["video_mode"])
            plan, references = prepare_plan_media(
                services, options, assets, folder, prefix, deadline, single_pass=config.get("single_pass", False),
            )
        with self.locked() as (db, task):
            data = plan_data(plan, references)
            source = task.inputs["source"]
            data["outline"]["creation"] = {key: source[key] for key in ("brief", "generator_brief", "purposes")}
            preview = save_preview(db, owner_id, body, config, data, plan.source.duration_ms, commit=False)
            task.result = preview.model_dump(mode="json")
            finish(task, "completed" if preview.preview_id else "failed",
                   None if preview.preview_id else next((s.issue for s in preview.segments if s.issue), "分镜校验失败。"))
            changed(db, task)

    def execute(self, storage, settings):
        try:
            self.process(storage, settings)
            self.timing.mark("saved")
        except (LeaseLost, HeavySlotLost, SQLAlchemyError):
            raise
        except Exception as error:
            self.timing.mark("failed")
            logger.warning("导演任务 %s 中断，异常类型 %s", self.task_id, type(error).__name__)
            with self.locked() as (db, task):
                if task.sending and not isinstance(error, ApiError):
                    finish(task, "review", "模型请求回执不明，请核对后再决定是否重做该步骤。")
                else:
                    task.sending = None
                    message = error.detail.message if isinstance(error, ApiError) else "分析失败，请检查素材或渠道后重新分析。"
                    finish(task, "failed", message)
                changed(db, task)


def run_director_tasks(engine, storage, settings, stopped):
    while not stopped.is_set():
        try:
            progress = claim(engine, settings)
            if progress:
                done = Event()
                heartbeat = Thread(target=progress.heartbeat, args=(settings, done), daemon=True)
                heartbeat.start()
                try:
                    progress.execute(storage, settings)
                finally:
                    done.set()
                    heartbeat.join()
                continue
        except (LeaseLost, HeavySlotLost):
            continue
        except Exception as error:
            logger.error("导演调度异常 %s", type(error).__name__)
        stopped.wait(settings.poll_seconds)
