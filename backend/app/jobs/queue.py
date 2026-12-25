from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.config import DEVELOPMENT
from app.billing.wallets import lock_wallet, record_movement
from app.database.models import Order, Quote, VideoJob
from app.jobs.policy import ENDPOINTS, GenerationLimits, apply_model_channel, missing_model_keys, read_setting

SCHEDULER_LOCK = 0x79756D75  # PostgreSQL 事务级锁，用于串行判断生成配额。
JOB_LIFETIME = timedelta(hours=24)
JobStage = Literal["preparing", "director_analysis", "video_generation", "compositing"]


@dataclass(frozen=True, slots=True)
class JobLease:
    job_id: UUID
    token: UUID


class LeaseLost(RuntimeError):
    pass


def claim_job(database: Session, lease_duration: timedelta) -> JobLease | None:
    if lease_duration <= timedelta(0):
        raise ValueError("任务租约时长须大于零。")
    with database.begin():
        database.execute(select(func.pg_advisory_xact_lock(SCHEDULER_LOCK)))
        now = _clock(database)
        candidate = (
            select(VideoJob).join(Order, Order.id == VideoJob.order_id)
            .where(
                Order.status == "frozen", VideoJob.available_at <= now, VideoJob.created_at > now - JOB_LIFETIME,
                or_(VideoJob.lease_expires_at.is_(None), VideoJob.lease_expires_at <= now),
            )
            .order_by(VideoJob.created_at, VideoJob.id).limit(1)
            .with_for_update(of=VideoJob, skip_locked=True)
        )
        job = database.scalar(candidate.where(VideoJob.status == "generating"))
        if job is None:
            active_owners = select(Order.owner_id).join(VideoJob, VideoJob.order_id == Order.id).where(
                VideoJob.status == "generating",
            )
            active = database.scalar(select(func.count()).select_from(active_owners.subquery()))
            limits = GenerationLimits(**read_setting(database, "limits"))
            if active >= limits.site_concurrency:
                return None
            full = active_owners.group_by(Order.owner_id).having(func.count() >= limits.user_concurrency)
            # 仅补齐排队时缺失的密钥。已有快照（包括用户自己的导演渠道）不能被后台更新覆盖。
            defaults = {}
            for name in missing_model_keys({}):
                row = read_setting(database, name)
                if row.get("encrypted_key"):
                    defaults[name] = row
                else:
                    candidate = candidate.where(VideoJob.generation_config["keys"][name].astext.is_not(None))
            job = database.scalar(candidate.where(
                VideoJob.status == "queued", Order.owner_id.not_in(full),
            ))
            if job is None:
                return None
            if defaults:
                config = {**job.generation_config, "keys": dict(job.generation_config.get("keys", {}))}
                for name, row in defaults.items():
                    if name not in config["keys"]:
                        if name == "wan" and "wan_channel" in config:
                            if config["wan_channel"]["endpoint"] != row.get("endpoint", ENDPOINTS["wan"]):
                                mark_review(job, "视频端点已改变，请核对原任务密钥。")
                                return None
                            config["keys"][name] = row["encrypted_key"]
                        else:
                            apply_model_channel(config, name, row)
                job.generation_config = config
            job.status = "generating"
            job.stage = "preparing"
            job.message = "正在准备素材。"
        token = uuid4()
        job.lease_token = token
        job.lease_expires_at = min(now + lease_duration, job.created_at + JOB_LIFETIME)
        return JobLease(job.id, token)


def renew_lease(database: Session, lease: JobLease, lease_duration: timedelta) -> None:
    if lease_duration <= timedelta(0):
        raise ValueError("任务租约时长须大于零。")
    with database.begin():
        job, now = lock_leased_job(database, lease)
        job.lease_expires_at = min(now + lease_duration, job.created_at + JOB_LIFETIME)


def save_checkpoint(
    database: Session, lease: JobLease, *, stage: JobStage, progress: int, message: str,
    current_segment: int | None = None, next_run_at: datetime | None = None, reset_failures: bool = False,
) -> None:
    with database.begin():
        job, _ = lock_leased_job(database, lease)
        if not 0 <= progress < 100 or current_segment is not None and not 1 <= current_segment <= job.total_segments:
            raise ValueError("视频任务进度或分段编号超出范围。")
        job.stage = stage
        job.progress = max(job.progress, progress)
        job.message = message
        job.current_segment = current_segment
        if reset_failures:
            job.step_failures = 0
        if next_run_at is not None:
            job.available_at = next_run_at
            clear_lease(job)


def hold_for_review(database: Session, lease: JobLease, *, message: str) -> None:
    with database.begin():
        job, _ = lock_leased_job(database, lease)
        mark_review(job, message)


def mark_review(job: VideoJob, message: str) -> None:
    job.status = "review"
    job.message = message
    clear_lease(job)


def fail_job(database: Session, lease: JobLease, *, message: str) -> None:
    with database.begin():
        job, now = lock_leased_job(database, lease)
        release_order(database, job, now, status="failed", message=message)


def retry_job(
    database: Session, lease: JobLease, *, delay: timedelta, max_attempts: int, message: str,
) -> None:
    with database.begin():
        job, now = lock_leased_job(database, lease)
        job.step_failures += 1
        if job.step_failures >= max_attempts:
            release_order(database, job, now, status="failed", message=message)
        else:
            job.available_at = now + delay
            job.message = "处理暂时中断，等待继续。"
            clear_lease(job)


def close_overdue_job(database: Session) -> UUID | None:
    with database.begin():
        now = _clock(database)
        job = database.scalar(
            select(VideoJob).where(
                VideoJob.status.in_(("queued", "generating", "review")),
                VideoJob.created_at <= now - JOB_LIFETIME,
            ).order_by(VideoJob.created_at, VideoJob.id).limit(1).with_for_update(skip_locked=True)
        )
        if job is None:
            return None
        release_order(database, job, now, status="closed", message="生成超时，已全额解冻。")
        return job.id


def lock_leased_job(database: Session, lease: JobLease) -> tuple[VideoJob, datetime]:
    job = database.get(VideoJob, lease.job_id, with_for_update=True, populate_existing=True)
    now = _clock(database)
    if (
        job is None or job.status != "generating" or job.lease_token != lease.token
        or job.lease_expires_at is None or job.lease_expires_at <= now or job.created_at + JOB_LIFETIME <= now
    ):
        raise LeaseLost("任务租约已失效。")
    return job, now


def release_order(
    database: Session, job: VideoJob, now: datetime, *, status: Literal["failed", "closed"], message: str,
) -> None:
    order = database.get(Order, job.order_id)
    if order.status != "frozen":
        raise RuntimeError("任务对应的订单已结束。")
    quote = database.get(Quote, order.quote_id)
    wallet = lock_wallet(database, order.owner_id)
    if not DEVELOPMENT:
        wallet.frozen_fen -= quote.total_fen
        wallet.available_fen += quote.total_fen
        record_movement(
            database, wallet, kind="unfreeze", amount=quote.total_fen, now=now, note="视频任务全额解冻", order_id=order.id,
        )
    order.status = "released"
    order.finished_at = now
    job.status = status
    job.stage = None
    job.current_segment = None
    job.message = message
    clear_lease(job)


def clear_lease(job: VideoJob) -> None:
    job.lease_token = None
    job.lease_expires_at = None


def _clock(database: Session) -> datetime:
    return database.scalar(select(func.clock_timestamp()))
