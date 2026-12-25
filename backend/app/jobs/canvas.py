from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.canvas_runs import movement
from app.database.models import CanvasRun
from app.jobs.policy import model_cipher
from app.providers.director_channel import DirectorChannel


class Rejected(Exception):
    pass


def recover(engine):
    # 进程退出前已开始提交却未落库的任务，不能将其再次投递。
    with Session(engine) as db, db.begin():
        db.execute(update(CanvasRun).where(CanvasRun.status == "submitting").values(
            status="review", message="提交回执未确认，请先核查渠道记录。"))


def execute(run, services):
    cfg = run.config
    key = model_cipher().decrypt(cfg["key"]).decode()
    if cfg["capability"] != "text":
        raise Rejected("暂不支持此生成类型。")
    channel = DirectorChannel(cfg["endpoint"], key, cfg["model"])
    messages = []
    for entry in run.payload["messages"]:
        if entry["role"] not in ("user", "assistant", "system") or not isinstance(entry["content"], str):
            raise Rejected("文本输入格式不正确。")
        messages.append({"role": entry["role"], "content": entry["content"]})
    response = channel.request(services.client.timeout, {"model": cfg["model"], "messages": messages})
    if response.is_client_error:
        raise Rejected(f"模型请求被拒绝，HTTP {response.status_code}。")
    response.raise_for_status()
    result = response.json()["choices"][0]["message"]["content"]
    if not isinstance(result, str) or not result.strip():
        raise Rejected("模型没有返回文本。")
    return result


def run_canvas(engine, services):
    with Session(engine, expire_on_commit=False) as db:
        run = db.scalar(select(CanvasRun).where(
            CanvasRun.status.in_(("queued", "waiting")), CanvasRun.available_at <= func.now(),
        ).order_by(CanvasRun.available_at).with_for_update(skip_locked=True))
        if run is None:
            return False
        if run.status == "queued":
            run.status = "submitting"
        else:
            run.available_at = datetime.now(UTC) + timedelta(seconds=services.settings.lease_seconds)
        db.commit()
        try:
            result = execute(run, services)
            status, message = ("waiting", None) if result is None else ("completed", None)
        except Rejected as error:
            status, message, result = "failed", str(error), None
        except Exception:
            status, message, result = "review", "渠道回执或交付结果待核查，请勿重复提交。", None
        upstream = run.upstream_id
        db.rollback()
        row = db.get(CanvasRun, run.id, with_for_update=True, populate_existing=True)
        if row.status not in ("submitting", "waiting"):
            return True
        row.status, row.message, row.result, row.upstream_id = status, message, result, upstream
        if status == "waiting":
            row.available_at = datetime.now(UTC) + timedelta(seconds=services.settings.poll_seconds)
        if status in ("completed", "failed"):
            movement(db, row, "consume" if status == "completed" else "unfreeze")
        db.commit()
        return True
