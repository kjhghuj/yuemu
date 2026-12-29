"""在服务器终端配置渠道。密钥不经命令行参数、网页或 HTTP 接口。"""
from getpass import getpass
import sys
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.relays import catalog
from app.billing.savorheart import pricing_url
from app.config import Settings
from app.database.models import CanvasRun, ProviderAttempt, SystemSetting, VideoJob, VideoSegment
from app.database.session import create_database_engine
from app.jobs.policy import lock_catalog, model_cipher
from app.jobs.queue import stop_pending
from app.providers.director_channel import DEFAULT_ENDPOINT
from app.providers.endpoint import ChannelError, normalize_endpoint, validate_public_url
from app.providers.privacy import channel_label, opaque_id
from app.providers.wan3 import BASE_URL, TASK_ID

DEFAULTS = {
    "zhipu": DEFAULT_ENDPOINT,
    "savorheart": BASE_URL,
    "beeftv": "https://beeftv.cn/v1",
    "g7zy": "https://transefr.api.g7zy.com/v1",
}


def configure(db: Session):
    rows = catalog(db)
    db.rollback()
    for i, (code, row) in enumerate(rows.items(), 1):
        print(i, channel_label(code), row["provider"], row["endpoint"])
    choice = input("输入序号修改渠道，直接回车新增分组 > ").strip()
    if choice:
        if not choice.isdecimal() or not 1 <= int(choice) <= len(rows):
            raise SystemExit("渠道序号无效。")
        code = list(rows)[int(choice) - 1]
        saved = rows[code]
    else:
        provider = input(f"选择协议（{' / '.join(DEFAULTS)}）> ").strip()
        if provider not in DEFAULTS:
            raise SystemExit("未知协议。")
        code = provider + "-" + uuid4().hex
        saved = {"provider": provider, "endpoint": DEFAULTS[provider], "models": [], "enabled": False}

    endpoint = normalize_endpoint(input(f"服务地址 [{saved['endpoint']}] > ").strip() or saved["endpoint"])
    current = pricing_url(saved) if endpoint == saved["endpoint"] else ""
    price = input(f"价格 API [{current}]，输入 - 关闭 > ").strip() or current
    price = validate_public_url(price) if price and price != "-" else ""
    secret = getpass("密钥（地址未变时可留空沿用）> ").strip()
    changed = endpoint != saved["endpoint"]
    if secret:
        if not secret.isascii() or not secret.isprintable() or " " in secret or secret in endpoint or secret in price:
            raise SystemExit("请检查渠道地址和密钥。")
        token = model_cipher().encrypt(secret.encode()).decode()
    elif changed or not saved.get("encrypted_key"):
        raise SystemExit("新增分组或更换地址必须输入密钥。")
    else:
        token = saved["encrypted_key"]
    if changed:
        print("更换地址将使旧报价失效，未提交的订单会解冻，已提交的任务可能需要人工核查。")
    if input(f"确认写入 {channel_label(code)}？输入 yes 保存 > ").strip() != "yes":
        return
    db.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
    lock_catalog(db, exclusive=True)
    if catalog(db).get(code) != rows.get(code):
        raise SystemExit("渠道已变更，请重新读取。")
    value = {**saved, "endpoint": endpoint, "pricing_url": price, "encrypted_key": token,
             "revision": uuid4().hex, "cost_version": uuid4().hex}
    if changed:
        value["models"] = [{**m, "revision": uuid4().hex} for m in saved["models"]]
    db.merge(SystemSetting(key="relay:" + code, value=value))
    if changed:
        db.flush()
        stop_pending(db, code)
    db.commit()
    print(channel_label(code), "已保存。请刷新管理后台核对模型和价格。")


def receipt(db: Session):
    try:
        identifier = UUID(input("画布任务或视频任务编号 > ").strip())
    except ValueError:
        raise SystemExit("任务编号无效。") from None
    run = db.get(CanvasRun, identifier)
    if run:
        print(channel_label(run.config["group"]), run.upstream_id or "无回执")
        if run.status != "review" or run.upstream_id or run.config["capability"] != "video" or run.config["provider"] == "beeftv":
            return
    else:
        job = db.get(VideoJob, identifier)
        if not job:
            raise SystemExit("任务不存在。")
        print(channel_label(job.generation_config["routes"]["wan"][0]))
        rows = db.execute(select(VideoSegment.ordinal, ProviderAttempt).join(ProviderAttempt)
                          .where(VideoSegment.job_id == job.id).order_by(VideoSegment.ordinal, ProviderAttempt.number))
        pending = None
        for ordinal, attempt in rows:
            print(f"第 {ordinal} 段第 {attempt.number} 次", attempt.task_id or "无回执")
            if ordinal == job.current_segment:
                pending = attempt if attempt.status == "unknown" and not attempt.task_id else None
        if job.status != "review" or not pending:
            return
        attempt_id = pending.id
    db.rollback()
    task = input("核对后填写缺失的原任务号，留空退出 > ").strip()
    if not task:
        return
    if not TASK_ID.fullmatch(task):
        raise SystemExit("原任务号无效。")
    if input(f"回执编号 {opaque_id(task)}，输入 yes 绑定，仍需在后台确认续查 > ").strip() != "yes":
        return
    if run:
        current = db.get(CanvasRun, identifier, with_for_update=True)
        if not current or current.status != "review" or current.upstream_id:
            raise SystemExit("任务状态已变化。")
        current.upstream_id = task
    else:
        job = db.get(VideoJob, identifier, with_for_update=True)
        attempt = db.get(ProviderAttempt, attempt_id, with_for_update=True)
        if not job or job.status != "review" or not attempt or attempt.status != "unknown" or attempt.task_id:
            raise SystemExit("提交记录已变化。")
        attempt.task_id = task
    db.commit()
    print("已绑定，请在后台刷新后续查。")


if __name__ == "__main__":
    with Session(create_database_engine(Settings())) as database:
        try:
            if sys.argv[1:] == ["--receipts"]:
                receipt(database)
            elif not sys.argv[1:]:
                configure(database)
            else:
                raise SystemExit("请使用交互方式配置渠道。")
        except IntegrityError:
            raise SystemExit("保存失败，请核对任务号是否已绑定。") from None
        except ChannelError as error:
            raise SystemExit(str(error)) from None
