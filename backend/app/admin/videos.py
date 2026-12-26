from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, StrictBool
from sqlalchemy import and_, func, select
from sqlalchemy.exc import IntegrityError

from app.config import DEVELOPMENT
from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.videos import DownloadResponse, VideoJobResponse, VideoOutputResponse
from app.billing.generation import job_details
from app.database.models import (
    CostRecord, DirectorPlan, Order, ProviderAttempt, User, VideoJob, VideoOutput, VideoSegment, WalletTransaction,
)
from app.database.session import DatabaseSession
from app.jobs.publication import OUTPUT_RETENTION, output_details
from app.jobs.queue import JOB_LIFETIME, release_order
from app.providers.wan3 import TASK_ID
from app.storage.oss import AssetStorage

router = APIRouter(prefix="/videos")


class AdminJob(VideoJobResponse):
    status: Literal["queued", "generating", "review", "completed", "failed", "closed"]
    order_id: UUID
    user_id: UUID
    user_email: str
    lease_expires_at: datetime | None
    step_failures: int
    reconciled: bool
    refunded: bool
    expired: bool
    channel: str
    model_id: str
    upstream_model: str
    quote_fen: int


class AdminOutput(VideoOutputResponse):
    user_email: str
    review: Literal["pending", "approved", "rejected"]


class OutputDecision(BaseModel):
    approved: StrictBool


class Attempt(BaseModel):
    id: UUID
    number: int
    task_id: str | None
    status: str
    message: str | None
    duration_ms: int | None
    cost_fen: int | None
    estimated_fen: int | None = None
    estimated_retry_fen: int | None = None
    review: dict | None
    created_at: datetime


class SegmentInfo(BaseModel):
    id: UUID
    ordinal: int
    start_ms: int
    end_ms: int
    saved: bool
    attempts: list[Attempt]


class JobInfo(BaseModel):
    review_messages: list[str | None]
    segments: list[SegmentInfo]


class ReviewDecision(BaseModel):
    action: Literal["release", "approve_segment", "resume_task"]
    attempt_id: UUID | None = None
    task_id: str | None = None


@router.get("/jobs")
def list_jobs(database: DatabaseSession) -> list[AdminJob]:
    rows = database.execute(
        job_details().add_columns(
            User.email, VideoOutput.id, WalletTransaction.available_after_fen,
            select(CostRecord.order_id).where(CostRecord.order_id == Order.id).exists(),
            select(WalletTransaction.id).where(
                WalletTransaction.order_id == Order.id, WalletTransaction.type == "refund",
            ).correlate(Order).exists(),
        )
        .join(User, User.id == Order.owner_id).outerjoin(VideoOutput, VideoOutput.job_id == VideoJob.id)
        .outerjoin(WalletTransaction, and_(WalletTransaction.order_id == Order.id, WalletTransaction.type == "consume"))
        .order_by(VideoJob.created_at.desc(), VideoJob.id)
    )
    return [AdminJob(
        channel=job.generation_config["routes"]["wan"][0], model_id=quote.model_id,
        upstream_model=job.generation_config["wan_channel"]["model"], quote_fen=quote.total_fen,
        order_id=order.id, job_id=job.id, user_id=order.owner_id, user_email=email, status=job.status,
        progress=job.progress, stage=job.stage, current_segment=job.current_segment, total_segments=job.total_segments,
        message=job.message, frozen_fen=quote.total_fen if not DEVELOPMENT and order.status == "frozen" else 0, quote_id=quote.id,
        project_id=quote.project_id, created_at=job.created_at, output_id=output_id, duration_ms=quote.duration_ms,
        resolution=quote.resolution, charged_fen=(0 if DEVELOPMENT else quote.total_fen) if output_id else None,
        available_balance_fen=balance, retention_days=OUTPUT_RETENTION.days if output_id else None,
        lease_expires_at=job.lease_expires_at, step_failures=job.step_failures,
        reconciled=reconciled, refunded=refunded, expired=job.created_at + JOB_LIFETIME <= datetime.now(UTC),
    ) for job, order, quote, email, output_id, balance, reconciled, refunded in rows]


@router.get("/jobs/{job_id}")
def get_job(job_id: UUID, database: DatabaseSession) -> JobInfo:
    if database.get(VideoJob, job_id) is None:
        raise ApiError(404, "JOB_NOT_FOUND", "任务不存在。")
    plan = database.get(DirectorPlan, job_id)
    rows = database.execute(
        select(VideoSegment, ProviderAttempt).outerjoin(ProviderAttempt).where(VideoSegment.job_id == job_id)
        .order_by(VideoSegment.ordinal, ProviderAttempt.number)
    )
    segments = {}
    for segment, attempt in rows:
        if segment.id not in segments:
            segments[segment.id] = SegmentInfo(
                id=segment.id, ordinal=segment.ordinal, start_ms=segment.start_ms, end_ms=segment.end_ms,
                saved=segment.result_key is not None, attempts=[],
            )
        if attempt:
            info = Attempt.model_validate(attempt, from_attributes=True)
            info.estimated_fen = attempt.request.get("estimated_fen")
            info.estimated_retry_fen = attempt.request.get("estimated_retry_fen")
            segments[segment.id].attempts.append(info)
    return JobInfo(review_messages=plan.outline.get("review_messages", []) if plan else [],
                   segments=list(segments.values()))


@router.get("/jobs/{job_id}/segments/{segment_id}/url")
def preview_segment(
    job_id: UUID, segment_id: UUID, database: DatabaseSession, admin: Admin, storage: AssetStorage,
) -> DownloadResponse:
    job = database.get(VideoJob, job_id)
    segment = database.get(VideoSegment, segment_id)
    if (job is None or job.status != "review" or segment is None or segment.job_id != job.id
            or not segment.result_key or job.created_at + JOB_LIFETIME <= datetime.now(UTC)):
        raise ApiError(404, "SEGMENT_UNAVAILABLE", "待审核片段不可用。")
    url = storage.sign_download(segment.result_key, job.created_at + JOB_LIFETIME)
    audit(database, admin, "预览待核查片段", str(segment_id))
    database.commit()
    return DownloadResponse(url=url)


@router.post("/jobs/{job_id}/review", status_code=204, response_model=None)
def resolve_review(job_id: UUID, body: ReviewDecision, database: DatabaseSession, admin: Admin) -> None:
    job = database.get(VideoJob, job_id, with_for_update=True)
    now = database.scalar(select(func.clock_timestamp()))
    if job is None or job.status != "review" or (body.action != "release" and job.created_at + JOB_LIFETIME <= now):
        raise ApiError(409, "JOB_NOT_IN_REVIEW", "该任务当前无法核查。")
    if body.action == "release":
        release_order(database, job, now, status="failed", message="人工核查未通过，已全额解冻。", reviewed=True)
    else:
        row = database.execute(
            select(VideoSegment, ProviderAttempt).join(ProviderAttempt)
            .where(VideoSegment.job_id == job.id, VideoSegment.ordinal == job.current_segment)
            .order_by(ProviderAttempt.number.desc()).limit(1)
        ).one_or_none()
        if row is None or row[1].id != body.attempt_id:
            raise ApiError(409, "ATTEMPT_CHANGED", "请核对本次分段调用记录。")
        segment, attempt = row
        if body.action == "resume_task":
            if (attempt.status not in ("unknown", "submitted") or not TASK_ID.fullmatch(body.task_id or "")
                    or attempt.task_id and attempt.task_id != body.task_id):
                raise ApiError(422, "INVALID_TASK", "请核对提交状态和供应商任务号。")
            attempt.task_id, attempt.status, attempt.message = body.task_id, "submitted", None
        elif (attempt.review or {}).get("decision") == "review" and segment.result_key:
            segment.tail_confirmed = True
            attempt.review = {**attempt.review, "manual_approval": True}
        else:
            raise ApiError(409, "SEGMENT_NOT_READY", "该分段没有待审核的候选成片。")
        job.status, job.available_at, job.step_failures = "queued", now, 0
        job.message = "人工核查通过，等待继续。"
    audit(database, admin, f"处理异常任务 {body.action}", str(job_id))
    try:
        database.commit()
    except IntegrityError as error:
        if error.orig.sqlstate != "23505":
            raise
        raise ApiError(409, "TASK_ALREADY_BOUND", "供应商任务号已关联其他分段。") from error


@router.get("/outputs")
def list_outputs(database: DatabaseSession) -> list[AdminOutput]:
    rows = database.execute(
        output_details().add_columns(User.email).join(User, User.id == Order.owner_id)
        .order_by(VideoOutput.created_at.desc(), VideoOutput.id)
    )
    return [AdminOutput(
        output_id=output.id, job_id=job.id, project_id=quote.project_id, cover_url=None,
        duration_ms=output.duration_ms, resolution=quote.resolution, ratio=quote.ratio, charged_fen=quote.total_fen,
        created_at=output.created_at, expires_at=output.expires_at, retention_days=OUTPUT_RETENTION.days,
        user_email=email, review=output.review,
    ) for output, job, quote, email in rows]


@router.get("/outputs/{output_id}/url")
def preview_output(
    output_id: UUID, database: DatabaseSession, admin: Admin, storage: AssetStorage,
) -> DownloadResponse:
    output = database.get(VideoOutput, output_id)
    if output is None or output.expires_at <= datetime.now(UTC):
        raise ApiError(404, "OUTPUT_UNAVAILABLE", "成片不可用或已过期。")
    url = storage.sign_download(output.video_key, output.expires_at)
    audit(database, admin, "预览成片", str(output_id))
    database.commit()
    return DownloadResponse(url=url)


@router.post("/outputs/{output_id}/review", status_code=204, response_model=None)
def review_output(output_id: UUID, body: OutputDecision, database: DatabaseSession, admin: Admin) -> None:
    output = database.get(VideoOutput, output_id, with_for_update=True)
    if output is None or output.expires_at <= datetime.now(UTC):
        raise ApiError(404, "OUTPUT_UNAVAILABLE", "成片不可用或已过期。")
    output.review = "approved" if body.approved else "rejected"
    audit(database, admin, "成片审核通过" if body.approved else "成片审核驳回", str(output_id))
    database.commit()
