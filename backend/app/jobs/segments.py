from dataclasses import asdict
from uuid import UUID

from sqlalchemy import BigInteger, func, select
from sqlalchemy.orm import Session

from app.database.models import Asset, DirectorPlan, Order, ProviderAttempt, Quote, QuoteAsset, VideoJob, VideoSegment
from app.director.workflow import PreparedVideoPlan
from app.jobs.policy import channel_token, lock_catalog
from app.jobs.queue import JobLease, allow_submission, clear_lease, lock_leased_job, mark_review, release_order
from app.providers.wan3 import MODEL


def load_generation(
    database: Session, lease: JobLease,
) -> tuple[VideoJob, Quote, tuple[Asset, ...], tuple[VideoSegment, ...]]:
    with database.begin():
        job, _ = lock_leased_job(database, lease)
        order = database.get(Order, job.order_id)
        quote = database.get(Quote, order.quote_id)
        assets = tuple(database.scalars(
            select(Asset).join(QuoteAsset, QuoteAsset.asset_id == Asset.id)
            .where(QuoteAsset.quote_id == quote.id).order_by(QuoteAsset.position)
        ))
        segments = tuple(database.scalars(
            select(VideoSegment).where(VideoSegment.job_id == job.id).order_by(VideoSegment.ordinal)
        ))
        # 将本步输入快照与后续事务分离，模型请求期间不占用数据库连接。
        database.expunge_all()
    return job, quote, assets, segments


def plan_data(plan: PreparedVideoPlan, references: dict[int, str]) -> dict:
    return {
        "outline": {
            **asdict(plan.outline), "warnings": [*plan.outline.warnings, *plan.warnings],
            "review_messages": [segment.review_message for segment in plan.segments],
            "draft_usage": [
                asdict(usage) for prepared in plan.segments if prepared.draft for usage in prepared.draft.usage
            ],
        },
        "segments": [
            {
                "ordinal": item.ordinal, "start_ms": span.start_ms, "end_ms": span.end_ms,
                "reference_key": references[item.ordinal], "prompt": item.wan_prompt,
                "voiceover": item.draft.voiceover if item.draft else None,
                "edit_spec": item.draft.edit_spec if item.draft else None,
            }
            for item, span in zip(plan.segments, plan.outline.timeline.segments, strict=True)
        ],
    }


def attach_plan(database: Session, job: VideoJob, data: dict) -> None:
    database.add(DirectorPlan(job_id=job.id, outline=data["outline"], created_at=func.clock_timestamp()))
    database.add_all(VideoSegment(job_id=job.id, **segment) for segment in data["segments"])


def store_plan(database: Session, lease: JobLease, plan: PreparedVideoPlan, references: dict[int, str]) -> None:
    with database.begin():
        job, now = lock_leased_job(database, lease)
        order = database.get(Order, job.order_id)
        quote = database.get(Quote, order.quote_id)
        if plan.source.duration_ms != quote.duration_ms or len(plan.segments) != job.total_segments:
            raise ValueError("导演方案与已报价的原片时间轴不一致。")
        attach_plan(database, job, plan_data(plan, references))
        job.step_failures = 0
        if issue := next((segment for segment in plan.segments if segment.wan_prompt is None), None):
            # 自动分镜未成稿时还没有发起视频请求，也没有可供后台审核的成片。
            scope = "全片" if quote.video_mode == "happywan" else f"第 {issue.ordinal} 段"
            reason = issue.review_message or "请检查创作要求后重新预览。"
            release_order(database, job, now, status="failed",
                          message=f"{scope}导演方案未通过校验，未提交到视频渠道，已全额解冻。{reason}")


def last_attempt(database: Session, lease: JobLease, segment_id: UUID) -> ProviderAttempt | None:
    with database.begin():
        _segment_for_lease(database, lease, segment_id)
        attempt = _latest(database, segment_id)
        if attempt is not None:
            database.expunge(attempt)
        return attempt


def reserve_attempt(
    database: Session, lease: JobLease, segment_id: UUID, *, max_attempts: int, seconds: int,
    resolution: str, ratio: str, prepared_token: str, prepare_error: str | None,
) -> UUID | None:
    with database.begin():
        lock_catalog(database)
        job, segment, now = _segment_for_lease(database, lease, segment_id)
        if not allow_submission(database, job, now):
            return None
        config = job.generation_config
        if prepared_token != channel_token(database, config["routes"]["wan"][0], config["wan_channel"]["endpoint"]):
            # 上传引用可能绑定旧账户。尚未留提交记录，重新准备不计入重做次数。
            job.message = "渠道密钥已更新，正在重新准备参考素材。"
            clear_lease(job)
            return None
        if prepare_error is not None:
            release_order(database, job, now, status="failed", message=f"{prepare_error} 已全额解冻。")
            return None
        previous = _latest(database, segment_id)
        if segment.result_key is not None or (
            previous is not None and (previous.status != "failed" or previous.number >= max_attempts)
        ):
            mark_review(job, f"第 {segment.ordinal} 段需要人工核对提交记录。")
            return None
        request = {
            "model": job.generation_config.get("wan_channel", {}).get("model", MODEL),
            "seconds": seconds, "resolution": resolution,
            "ratio": ratio, "reference_key": segment.reference_key,
        }
        unit_cost = job.generation_config.get("purchase_fen")
        if unit_cost is not None:
            request["estimated_fen"] = unit_cost * (seconds if job.generation_config["sale"]["unit"] == "second" else 1)
        retry = job.generation_config.get("wan_retry")
        if previous is not None and retry:
            # 同一任务在持有行锁时累计各段重做费用。初次生成与原任务续查不占用重做预算。
            spent = database.scalar(
                select(func.sum(ProviderAttempt.request["estimated_retry_fen"].astext.cast(BigInteger)))
                .join(VideoSegment).where(VideoSegment.job_id == job.id, ProviderAttempt.number > 1)
            ) or 0
            estimate = seconds * retry["unit_price_fen"]
            if spent + estimate > retry["max_job_fen"]:
                release_order(database, job, now, status="failed", message="重做费用预计超出任务上限，已全额解冻。")
                return None
            request["estimated_retry_fen"] = estimate
        attempt = ProviderAttempt(
            segment_id=segment_id, number=1 if previous is None else previous.number + 1,
            provider=job.generation_config["wan_channel"].get("provider", "savorheart"),
            status="submitting", created_at=now, request=request,
        )
        database.add(attempt)
        database.flush()
        return attempt.id


def record_submission(
    database: Session, lease: JobLease, attempt_id: UUID, task_id: str | None,
) -> None:
    with database.begin():
        job, _, attempt = _attempt_for_lease(database, lease, attempt_id)
        if attempt.status != "submitting":
            raise RuntimeError("模型提交记录已更新。")
        if task_id is None:
            attempt.status = "unknown"
            attempt.message = "模型提交结果未知。"
            mark_review(job, "模型提交结果待核查，请核对供应商任务。")
        else:
            attempt.status = "submitted"
            attempt.task_id = task_id
            job.step_failures = 0


def reject_attempt(database: Session, lease: JobLease, attempt_id: UUID, reason: str) -> None:
    with database.begin():
        job, _, attempt = _attempt_for_lease(database, lease, attempt_id)
        if attempt.status not in ("submitting", "submitted"):
            raise RuntimeError("模型调用记录已更新。")
        attempt.status = "failed"
        attempt.message = reason
        release_order(database, job, database.scalar(func.clock_timestamp()), status="failed", message=f"{reason} 已全额解冻。")


def record_result(
    database: Session, lease: JobLease, attempt_id: UUID, *, message: str | None = None,
    duration_ms: int | None = None, review: dict | None = None, result_key: str | None = None,
    result_size: int | None = None,
) -> None:
    with database.begin():
        job, segment, attempt = _attempt_for_lease(database, lease, attempt_id)
        if attempt.status != "submitted":
            raise RuntimeError("模型结果记录已更新。")
        attempt.duration_ms = duration_ms
        attempt.review = review
        attempt.message = message
        job.step_failures = 0
        if review is not None and review["decision"] == "review":
            attempt.status = "completed"
            segment.result_key, segment.result_size = result_key, result_size
            mark_review(job, f"第 {segment.ordinal} 段成片需要人工核对。")
        elif review is not None and review["decision"] == "pass":
            attempt.status = "completed"
            segment.result_key, segment.result_size = result_key, result_size
            segment.tail_confirmed = review["tail_safe"]
        else:
            attempt.status = "failed"


def _latest(database: Session, segment_id: UUID) -> ProviderAttempt | None:
    return database.scalar(select(ProviderAttempt).where(ProviderAttempt.segment_id == segment_id)
                           .order_by(ProviderAttempt.number.desc()).limit(1))


def _segment_for_lease(database: Session, lease: JobLease, segment_id: UUID):
    job, now = lock_leased_job(database, lease)
    segment = database.get(VideoSegment, segment_id)
    if segment is None or segment.job_id != job.id:
        raise ValueError("分段不属于当前任务。")
    return job, segment, now


def _attempt_for_lease(database: Session, lease: JobLease, attempt_id: UUID):
    attempt = database.get(ProviderAttempt, attempt_id)
    if attempt is None:
        raise ValueError("模型调用记录不存在。")
    job, segment, _ = _segment_for_lease(database, lease, attempt.segment_id)
    return job, segment, attempt
