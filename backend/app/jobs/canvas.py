import base64
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.billing.wallets import canvas_movement
from app.database.models import CanvasRun
from app.api.errors import ApiError
from app.jobs import heavy
from app.jobs.policy import canvas_routes_active, channel_token, lock_catalog, model_cipher
from app.jobs.publication import OUTPUT_RETENTION, store_direct_video
from app.jobs.queue import video_capacity
from app.media.intake import MIB
from app.media.delivery import replace_soundtrack
from app.api.canvas_media import object_key, save_output
from app.providers.relay import Relay
from app.providers.privacy import private_markers
from app.providers.wan3 import VideoRejected as Rejected

GUIDES = Path(__file__).with_name("ecommerce-images")
COVER = (GUIDES / "shopee-cover.md").read_text(encoding="utf-8")
PRODUCT = (GUIDES / "SKILL.md").read_text(encoding="utf-8").partition("# 电商作图")[2]


def analyzing(run):
    return "analysis" in run.config and "design" not in run.config


def claim_execution(session, task_id):
    # 单独事务跨越领取提交、渠道请求与回执落库，连接关闭时自动释放。
    key = int.from_bytes(task_id.bytes[:8], "big", signed=True)
    return session.scalar(select(func.pg_try_advisory_xact_lock(key)))


def recover(engine):
    with Session(engine) as db, db.begin():
        for run in db.scalars(select(CanvasRun).where(
                CanvasRun.status == "submitting").with_for_update(skip_locked=True)):
            if claim_execution(db, run.id):
                if analyzing(run):
                    run.status, run.message = "failed", "导演分析中断，未提交画图，已全额解冻。"
                    canvas_movement(db, run, "unfreeze")
                    continue
                run.status, run.message = "review", "提交回执未确认，请先核查渠道记录。"
                review_notice(db, run)


def reference(run, storage, key, kind):
    try:
        path = run.config["asset_keys"][key] if run.config.get("yumu") else object_key(run.owner_id, key)
        data, mime = storage.read(path)
        if mime.startswith(kind + "/"):
            return data, mime
    except Exception:
        pass
    raise Rejected("无法读取参考素材，请检查文件和存储配置。")


def text_content(run, storage, content):
    if isinstance(content, str):
        return content
    parts = []
    for part in content:
        if part["type"] == "text":
            parts.append({"type": "text", "text": part["text"]})
        elif part["type"] == "image_url":
            data, mime = reference(run, storage, part["key"], "image")
            url = f"data:{mime};base64," + base64.b64encode(data).decode()
            parts.append({"type": "image_url", "image_url": {"url": url}})
        else:
            raise Rejected("文本参考格式不正确。")
    return parts


class KeyChanged(Exception):
    pass


def execute(run, services, token, confirm_submission):
    cfg = run.config["analysis"] if analyzing(run) else run.config
    inputs = run.payload
    if cfg.get("composing"):
        with heavy.slot(heavy.PRIORITY_PAID), TemporaryDirectory(prefix="yumu-soundtrack-") as folder:
            root = Path(folder)
            params = inputs["options"]
            services.storage.download_object(f"outputs/direct/{run.id}/source", root / "source", None)
            services.storage.download_object(cfg["asset_keys"]["asset:" + params["soundtrack"]], root / "audio", None)
            path = replace_soundtrack(root, params)
            return store_direct_video(services.storage, run.id, path)
    key = model_cipher().decrypt(token).decode()
    relay = Relay(services.client, key, cfg)
    kind = cfg["capability"]
    storage = services.storage
    if kind == "text":
        entries = inputs["messages"]
        if analyzing(run):
            guide = COVER if inputs["options"]["scene"] == "封面图" else PRODUCT + "\n只输出一份可直接交给画图模型的作图指令，明确构图、商品细节和目标语言文案。"
            entries = [
                {"role": "system", "content": guide},
                {"role": "user", "content": [{"type": "text", "text": inputs["prompt"]},
                    *({"type": "image_url", "key": key} for key in inputs["images"])]},
            ]
        messages = []
        for entry in entries:
            if entry["role"] not in ("user", "assistant", "system"):
                raise Rejected("文本输入格式不正确。")
            messages.append({"role": entry["role"], "content": text_content(run, storage, entry["content"])})
        confirm_submission()
        body = relay.request("/chat/completions", {"model": cfg["model"], "messages": messages}).json()
        relay.check_failure(body)
        result = body["choices"][0]["message"]["content"]
        if not isinstance(result, str) or not result.strip():
            raise Rejected("模型没有返回文本。")
        lower = result.lower()
        if any(value in lower for value in private_markers(key, cfg["endpoint"])):
            raise Rejected("模型返回了敏感内容，已拦截。")
        return result

    if not storage:
        raise Rejected("请先配置素材存储。")
    params, prompt = dict(inputs["options"]), inputs["prompt"]
    if cfg.get("story_prompt"):
        prompt = cfg["story_prompt"]
    if cfg.get("yumu") and params.get("imageNotes"):
        prompt += "\n" + params["imageNotes"]
    if "design" in run.config:
        scene = params.pop("scene")
        prompt = f"根据参考图生成一张 {params['ratio']} {scene}，保持实物结构与颜色，只排入定稿指定的上图文字。"
        if scene == "封面图":
            prompt += "左下角宽 40%、高 10% 的区域只留背景，禁止 Mall 标志。"
        prompt += "\n\n商品与制作要求\n" + inputs["prompt"] + "\n\n导演定稿\n" + run.config["design"]
    if kind == "image":
        params["count"] = int(params.get("count", 1))
    if run.upstream_id:
        outputs = relay.poll(run.upstream_id)
        if outputs is None:
            return None
    else:
        media = [reference(run, storage, k, t) for t in ("image", "video", "audio") for k in inputs[t + "s"]]
        if kind == "video" or relay.provider == "beeftv":
            try:
                references = relay.prepare(media)
            except Rejected:
                confirm_submission()
                raise
        confirm_submission()
        if kind == "video":
            run.upstream_id = relay.video(run.id, prompt, references, params)
            return None
        if relay.provider == "beeftv":
            if kind == "image":
                operation = "edit" if media else "generate"
                options = {k: params[k] for k in ("size", "quality", "background") if params.get(k)}
                if params.get("resolution"):
                    options.setdefault("size", params["resolution"])
                if params["count"] != 1:
                    options["n"] = params["count"]
            else:
                operation = cfg.get("audio_mode", "synthesize")
                options = {k: params[k] for k in ("voice", "speed") if params.get(k)} if operation == "synthesize" else {}
                if "speed" in options:
                    options["speed"] = float(options["speed"])
            run.upstream_id = relay.media_task(run.id, kind, operation, prompt, references, options)
            return None
        outputs = relay.images(prompt, media, params) if kind == "image" else relay.audio(prompt, params)

    if not outputs or kind == "image" and len(outputs) != params["count"]:
        raise ValueError("渠道产物数量与请求不符。")
    if cfg.get("yumu"):
        with heavy.slot(heavy.PRIORITY_PAID), TemporaryDirectory(prefix="yumu-canvas-video-") as folder:
            path = Path(folder) / "result"
            with relay.download(outputs[0]) as response, path.open("wb") as file:
                for chunk in response.iter_bytes(chunk_size=MIB):
                    file.write(chunk)
            if params.get("soundtrack"):
                storage.store_verified(f"outputs/direct/{run.id}/source", path, "application/octet-stream")
                return "soundtrack"
            return store_direct_video(storage, run.id, path)
    results = []
    for item in outputs:
        with heavy.slot(heavy.PRIORITY_PAID):
            results.append(save_output(storage, run.owner_id, kind, *relay.read_output(item)))
    return results if kind == "image" else results[0]


def review_notice(db, run):
    from app.database.messages import notify
    image = run.target["page"] == "image"
    link = f"/product-images?taskId={run.id}" if image else "/history" if run.config.get("yumu") else "/canvas"
    notify(db, run.owner_id, f"canvas:{run.id}:review", "作品", "电商作图待核账" if image else "画布任务待核账",
           f"任务 {run.id} 正在人工核对，请勿重复提交。", link)


def run_canvas(engine, services):
    with Session(engine) as execution, Session(engine, expire_on_commit=False) as db:
        lock_catalog(db)
        run = db.scalar(select(CanvasRun).where(
            CanvasRun.status.in_(("queued", "waiting")), CanvasRun.available_at <= func.now(),
            or_(CanvasRun.status == "waiting", CanvasRun.config["yumu"].as_boolean().is_not(True),
                video_capacity(db, CanvasRun.owner_id)),
        ).order_by(CanvasRun.available_at).with_for_update(skip_locked=True))
        if run is None or not claim_execution(execution, run.id):
            return False
        analysis = analyzing(run)
        cfg = run.config["analysis"] if analysis else run.config
        if run.status == "queued" and not canvas_routes_active(db, run.config):
            run.status, run.message = "failed", "渠道已停用或模型已变更，未提交，已全额解冻。"
            canvas_movement(db, run, "unfreeze")
            db.commit()
            return True
        try:
            token = None if cfg.get("composing") else channel_token(db, cfg["group"], cfg["endpoint"])
        except ApiError as error:
            if run.status == "queued" and "analysis" in run.config:
                run.status, run.message = "failed", "作图配置已变更，未提交画图，已全额解冻。"
                canvas_movement(db, run, "unfreeze")
            else:
                run.status, run.message = "review", error.detail.message
                review_notice(db, run)
            db.commit()
            return True
        if run.status == "queued":
            run.status = "submitting"
        else:
            run.available_at = datetime.now(UTC) + timedelta(seconds=services.settings.lease_seconds)
        claimed = run.status, run.available_at
        db.commit()

        def confirm_submission():
            # 素材准备期间若执行锁连接失效，不再发起新的渠道请求。
            execution.scalar(select(1))
            with db.begin():
                lock_catalog(db)
                if not canvas_routes_active(db, run.config):
                    raise Rejected("渠道已停用或模型已变更，未提交，已全额解冻。")
                if token != channel_token(db, cfg["group"], cfg["endpoint"]):
                    raise KeyChanged

        try:
            result = execute(run, services, token, confirm_submission)
            status, message = ("waiting", None) if result is None else ("completed", None)
        except KeyChanged:
            status, message, result = "queued", "渠道密钥已更新，正在重新准备素材。", None
        except Rejected as error:
            status, message, result = "failed", str(error), None
            if "design" in run.config and run.config["design"] in message:
                message = "图片生成失败，已全额解冻。"
        except Exception as error:
            logging.warning("画布任务 %s，异常类型 %s", run.id, type(error).__name__)
            status, message, result = "review", "渠道回执或交付结果待核查，请勿重复提交。", None
        task_id, upstream = run.id, run.upstream_id
        db.rollback()
        row = db.get(CanvasRun, task_id, with_for_update=True, populate_existing=True)
        if (row.status, row.available_at) != claimed:
            # 执行锁意外断开后只补记迟到的任务号，不能覆盖核账决定或重复结算。
            if upstream and not row.upstream_id:
                row.upstream_id = upstream
                db.commit()
            return True
        if row.config.get("composing") and status == "review":
            message = "视频已生成，原声合成或发布失败。可仅重试合成，无需重新生成。"
        if row.config.get("yumu") and result == "soundtrack":
            row.config = {**row.config, "composing": True}
            status, result = "waiting", None
        elif analysis and status == "completed":
            # 导演稿只写入内部配置。沿用原任务号和冻结金额，下一次领取时直接画图。
            row.config = {**row.config, "design": result}
            status, result = "queued", None
        elif analysis and status in ("review", "failed"):
            status, message = "failed", "导演分析未完成，未提交画图，已全额解冻。"
        elif row.config.get("yumu") and status == "completed":
            # 发布、结算和任务终态共用事务，普通画布媒体不受成片有效期影响。
            row.updated_at = datetime.now(UTC)
            result.expires_at = row.updated_at + OUTPUT_RETENTION
            db.add(result)
            result = None
        row.status, row.message, row.result, row.upstream_id = status, message, result, upstream
        if status == "review":
            review_notice(db, row)
        if status == "waiting":
            row.available_at = datetime.now(UTC) + timedelta(seconds=services.settings.poll_seconds)
        if status in ("completed", "failed"):
            canvas_movement(db, row, "consume" if status == "completed" else "unfreeze")
        db.commit()
        return True
