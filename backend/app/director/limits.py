"""免费导演的账号配额和采购预算，与视频订单钱包独立。"""
import psycopg
from sqlalchemy import Date, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.database.models import DirectorCall, DirectorQuota, DirectorTask, Project
from app.database.session import DatabaseSession
from app.jobs.policy import GenerationLimits, read_setting, route_active

DIRECTOR_BODY_BYTES = 1024 * 1024


def check_text(*values):
    def length(value):
        if isinstance(value, str):
            return len(value)
        if isinstance(value, dict):
            return sum(map(length, value.values()))
        if isinstance(value, list):
            return sum(map(length, value))
        return 0

    if sum(map(length, values)) > 60_000:
        raise ApiError(422, "DIRECTOR_TEXT_LIMIT", "导演输入文字合计不能超过 6 万字符，请精简后再试。")


def chat_slot(database: DatabaseSession, user: CurrentUser):
    # 用独立连接持续到流式响应结束，断开或进程退出时由 PostgreSQL 释放。
    limits = GenerationLimits(**read_setting(database, "limits"))
    url = database.get_bind().url.translate_connect_args(database="dbname", username="user")
    with psycopg.connect(**url, autocommit=True) as conn:
        for slot in range(limits.director_chat_concurrency):
            key = f"director-chat:{user.id}:{slot}"
            if conn.execute("SELECT pg_try_advisory_lock(hashtextextended(%s, 0))", (key,)).fetchone()[0]:
                yield
                return
    raise ApiError(429, "DIRECTOR_CHAT_BUSY", "进行中的导演对话已达上限，请等回复完成后再发送。")


def today_director_cost(db: Session):
    start = func.date_trunc("day", func.statement_timestamp(), "Asia/Shanghai")
    return int(db.scalar(select(func.sum(DirectorCall.estimated_fen)).where(DirectorCall.created_at >= start)) or 0)


def check_budget(db, config, limits):
    # 排队期间管理员可能修改采购价，按实际调用时的渠道版本重新取价。
    route = config["routes"]["glm"]
    if not route_active(db, route):
        raise ApiError(409, "DIRECTOR_CHANGED", "导演渠道已停用或变更，请重新选择模型。")
    group, revision, model = route
    channel = read_setting(db, "relay:" + group)
    cost = next((item.get("cost") for item in channel.get("models", [])
                 if item["model"] == model and item.get("revision") == revision), None)
    if cost is None:
        raise ApiError(503, "DIRECTOR_COST_MISSING", "导演采购价尚未配置，请联系管理员。")
    spent = today_director_cost(db)
    if spent >= limits.director_daily_budget_fen or spent + cost > limits.director_daily_budget_fen:
        raise ApiError(429, "DIRECTOR_BUDGET", "今日免费导演预算不足，请明天再试。")
    return cost


def reserve_request(db, owner_id, config, *, chat=False):
    # 同一账号的创建、重做和并发判断串行，随调用方的入队事务一起提交。
    local_day = func.timezone("Asia/Shanghai", func.clock_timestamp()).cast(Date)
    db.execute(insert(DirectorQuota).values(owner_id=owner_id, day=local_day).on_conflict_do_nothing())
    quota = db.get(DirectorQuota, owner_id, with_for_update=True)
    today = db.scalar(select(local_day))
    if quota.day != today:
        quota.day, quota.chats, quota.analyses = today, 0, 0
    limits = GenerationLimits(**read_setting(db, "limits"))
    if chat:
        if quota.chats >= limits.director_daily_chats:
            raise ApiError(429, "DIRECTOR_CHAT_LIMIT", "今日免费导演对话次数已用完，请明天再试。")
        quota.chats += 1
    else:
        if quota.analyses >= limits.director_daily_analyses:
            raise ApiError(429, "DIRECTOR_ANALYSIS_LIMIT", "今日免费导演分析次数已用完，请明天再试。")
        active = db.scalar(select(func.count()).select_from(DirectorTask).join(Project).where(
            Project.owner_id == owner_id, DirectorTask.status.in_(("queued", "running")),
        ))
        if active >= limits.director_analysis_concurrency:
            raise ApiError(429, "DIRECTOR_ANALYSIS_BUSY", "排队和分析中的任务已达上限，请等待已有任务完成。")
        quota.analyses += 1
    check_budget(db, config, limits)


def reserve_call(db, project_id, config, stage):
    # 串行检查和登记，提交后才发请求。回执不明的请求仍占用当日预算。
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext("director-budget"))))
    cost = check_budget(db, config, GenerationLimits(**read_setting(db, "limits")))
    call = DirectorCall(project_id=project_id, model=config["routes"]["glm"][2], stage=stage,
                        estimated_fen=cost, created_at=func.clock_timestamp())
    db.add(call)
    db.flush()
    return call.id
