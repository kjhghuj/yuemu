from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, object_session
from app.database.messages import notify

from app.config import DEVELOPMENT
from app.billing.wallets import canvas_movement, lock_wallet, record_movement
from app.database.models import CanvasRun, Order, ProviderAttempt, Quote, VideoJob, VideoSegment
from app.jobs.policy import GenerationLimits, canvas_routes_active, lock_catalog, read_setting, route_active

SCHEDULER_LOCK = 0x79756D75  # PostgreSQL 事务级锁，用于串行判断生成配额。
JOB_LIFETIME = timedelta(hours=24)
JobStage = Literal["preparing", "director_analysis", "video_generation", "compositing"]


@dataclass(frozen=True, slots=True)
class JobLease:
    job_id: UUID
    token: UUID


class LeaseLost(RuntimeError):
    pass


def attempts_for(job_id):
    return select(ProviderAttempt.id).join(VideoSegment).where(VideoSegment.job_id == job_id)


def allow_submission(database: Session, job: VideoJob, now: datetime) -> bool:
    if all(route_active(database, route) for route in job.generation_config["routes"].values()):
        return True
    if database.scalar(attempts_for(job.id).limit(1)):
        mark_review(job, "渠道已停用或模型已变更，已有分段提交记录，请核对后处理。")
    else:
        release_order(database, job, now, status="failed", message="渠道已停用或模型已变更，未提交，已全额解冻。")
    return False


def stop_pending(database: Session, group: str) -> None:
    # 独占目录锁内只处理确认未发出的请求。已有提交标记交给原任务续查。
    jobs = select(VideoJob).where(
        VideoJob.status.in_(("queued", "generating")),
        or_(*(VideoJob.generation_config["routes"][role][0].astext == group for role in ("glm", "wan"))),
        ~attempts_for(VideoJob.id).exists(),
    ).with_for_update()
    for job in database.scalars(jobs):
        allow_submission(database, job, _clock(database))
    runs = select(CanvasRun).where(CanvasRun.status == "queued", or_(
        CanvasRun.config["group"].astext == group, CanvasRun.config["analysis"]["group"].astext == group,
    )).with_for_update()
    for run in database.scalars(runs):
        if not canvas_routes_active(database, run.config):
            canvas_movement(database, run, "unfreeze")
            run.status, run.message = "failed", "渠道已停用或模型已变更，未提交，已全额解冻。"


def video_capacity(database: Session, owner_id):
    # 同一事务锁下，导演订单与直接生成共用站点和用户配额。续查不重新排队。
    database.execute(select(func.pg_advisory_xact_lock(SCHEDULER_LOCK)))
    limits = GenerationLimits(**read_setting(database, "limits"))
    active = select(Order.owner_id).join(VideoJob, VideoJob.order_id == Order.id).where(
        VideoJob.status == "generating",
    ).union_all(select(CanvasRun.owner_id).where(
        CanvasRun.config["yumu"].as_boolean().is_(True), CanvasRun.status.in_(("submitting", "waiting")),
    )).subquery()
    full = select(active.c.owner_id).group_by(active.c.owner_id).having(func.count() >= limits.user_concurrency)
    return and_(
        select(func.count()).select_from(active).scalar_subquery() < limits.site_concurrency,
        owner_id.not_in(full),
    )


def claim_job(database: Session, lease_duration: timedelta) -> JobLease | None:
    if lease_duration <= timedelta(0):
        raise ValueError("任务租约时长须大于零。")
    with database.begin():
        lock_catalog(database)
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
            job = database.scalar(candidate.where(
                VideoJob.status == "queued", video_capacity(database, Order.owner_id),
            ))
            if job is None:
                return None
            if not database.scalar(attempts_for(job.id).limit(1)) and not allow_submission(database, job, now):
                return None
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
    db = object_session(job)
    if db:
        notify(db, db.get(Order, job.order_id).owner_id, f"review:{job.id}", "作品", "视频待核账",
               f"任务 {job.id} 正在人工核对，费用仍处于冻结状态。", "/history")
    job.status = "review"
    job.message = message
    clear_lease(job)


def fail_job(database: Session, lease: JobLease, *, message: str) -> None:
    with database.begin():
        job, now = lock_leased_job(database, lease)
        release_order(database, job, now, status="failed", message=message)


def unresolved_attempts():
    return attempts_for(VideoJob.id).where(or_(
        ProviderAttempt.status.in_(("submitting", "unknown", "submitted")),
        (ProviderAttempt.status == "completed") & (VideoJob.total_segments > 1),
    )).correlate(VideoJob).exists()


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
                or_(VideoJob.status != "review", ~unresolved_attempts()),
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
    reviewed: bool = False,
) -> None:
    # 在扣减冻结余额前统一核对，包含本次事务内刚被拒绝的分段。
    if not reviewed and database.scalar(select(VideoJob.id).where(VideoJob.id == job.id, unresolved_attempts())):
        reason = "生成超时" if status == "closed" else "生成中断"
        mark_review(job, f"{reason}，渠道任务或部分成片待人工核账，未解冻。")
        return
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
    notice = "已结束，未扣款。" if DEVELOPMENT else "已结束，冻结款项已释放。"
    notify(database, order.owner_id, f"release:{job.id}", "作品", "视频未交付",
           f"任务 {job.id} {notice}", "/history")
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
