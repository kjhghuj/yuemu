from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.database.models import Asset, ProviderAttempt, Quote, VideoSegment
from app.director.drafts import DirectorSettings
from app.director.workflow import PreparedVideoPlan, prepare_video_plan
from app.editing.timeline import Segment
from app.jobs import heavy
from app.jobs.policy import channel_token, model_key
from app.jobs.publication import publish_delivery
from app.jobs.queue import allow_submission, lock_leased_job, JobLease, fail_job, hold_for_review, save_checkpoint
from app.jobs.segments import last_attempt, load_generation, record_result, record_submission, reject_attempt, reserve_attempt
from app.jobs.settings import WorkerSettings
from app.media.delivery import GeneratedClip, assemble_delivery, review_generated_clip
from app.media.intake import MAX_VIDEO_BYTES, MIB, MediaValidationError
from app.providers.director_channel import DirectorChannel
from app.providers.relay import Relay
from app.providers.wan3 import BALANCE_REJECTED, VideoRejected, Wan3Client, Wan3SubmissionUnknown, product_jpegs
from app.storage.oss import OssStorage


@dataclass(frozen=True, slots=True)
class DirectorServices:
    settings: WorkerSettings
    storage: OssStorage
    client: httpx.Client
    keys: dict[str, str] = field(default_factory=dict, kw_only=True, repr=False)
    channel: dict | None = field(default=None, kw_only=True)
    upload_provider: str | None = field(default=None, kw_only=True)

    @property
    def director_key(self) -> str | DirectorChannel:
        key = model_key(self.keys, "glm")
        return DirectorChannel(api_key=key, **self.channel) if self.channel else key


@dataclass(frozen=True, slots=True)
class GenerationServices(DirectorServices):
    wan_channel: dict = field(default_factory=dict, kw_only=True)

    @property
    def wan(self) -> Relay:
        return Relay(self.client, model_key(self.keys, "wan"), self.wan_channel)


def process_generation(database: Session, lease: JobLease, services: GenerationServices) -> None:
    job, quote, assets, segments = load_generation(database, lease)
    config = job.generation_config
    if len(assets) < 2:
        raise MediaValidationError("任务素材不完整。")
    prefix = f"job-work/{job.id}/{lease.token}"
    with TemporaryDirectory(prefix=f"yumu-worker-{job.id.hex}-{lease.token.hex}-") as temporary:
        folder = Path(temporary)
        if not segments:
            fail_job(database, lease, message="缺少已审核的分镜，请重新预览。已全额解冻。")
            return

        current = next((segment for segment in segments if segment.result_key is None), None)
        if current is not None:
            services = replace(
                services,
                wan_channel={**config["wan_channel"], "video_mode": quote.video_mode, "unit": config["sale"]["unit"]},
            )
            progress = 35 + (current.ordinal - 1) * 50 // len(segments)
            save_checkpoint(database, lease, stage="video_generation", progress=progress,
                            message="正在核对视频渠道任务。", current_segment=current.ordinal)
            _process_segment(database, lease, services, quote, assets[1:], current, folder, prefix)
            return

        save_checkpoint(database, lease, stage="compositing", progress=90, message="正在合成并校验成片。")
        with heavy.slot(heavy.PRIORITY_PAID):
            clips = []
            for segment in segments:
                path = folder / f"segment-{segment.ordinal}.mp4"
                services.storage.download_object(segment.result_key, path, segment.result_size)
                clips.append(_clip(segment, path, quote))
            source = _download_assets(services.storage, assets[:1], folder)[0] if clips[0].keep_source_audio else None
            output = assemble_delivery(clips, folder / "output.mp4", ratio=quote.ratio,
                                       resolution=quote.resolution, source=source)
        publish_delivery(database, lease, services.storage, output.path)


def prepare_plan_media(
    services: DirectorServices, settings: DirectorSettings, assets: tuple[Asset, ...],
    folder: Path, prefix: str, deadline: datetime, *, single_pass: bool = False,
) -> tuple[PreparedVideoPlan, dict[int, str]]:
    progress = (services.channel or {}).get("progress")
    if progress:
        progress.timing.mark("prepare")
    with heavy.slot(heavy.PRIORITY_PAID):
        if progress:
            progress.timing.mark("slot")
        paths = _download_assets(services.storage, assets, folder)
    if progress:
        progress.timing.mark("download")
    plan = prepare_video_plan(
        services.client, services.director_key, source=paths[0],
        product_paths=paths[1:], product_image_urls=_image_urls(services, assets[1:], deadline),
        workdir=folder, settings=settings,
        publish_review_video=lambda path: publish_proxy(services, prefix, path, deadline),
        asr_model_dir=services.settings.asr_model_dir,
        draft_attempts=services.settings.step_attempts, single_pass=single_pass,
        timing=progress.timing if progress else None,
    )
    if progress:
        progress.validating()
    references = {}
    for segment in plan.segments:
        key = f"{prefix}/ref-{segment.ordinal}.mp4"
        services.storage.store_verified(key, segment.reference.path, "video/mp4")
        references[segment.ordinal] = key
    if progress:
        progress.timing.mark("references_uploaded")
    return plan, references


def _process_segment(
    database: Session, lease: JobLease, services: GenerationServices, quote: Quote, images: tuple[Asset, ...],
    segment: VideoSegment, folder: Path, prefix: str,
) -> None:
    previous = last_attempt(database, lease, segment.id)
    if previous is not None and previous.status == "submitting":
        # 已经为外部请求留过记录。Worker 崩溃时无法判断请求是否到达供应商。
        record_submission(database, lease, previous.id, None)
        return
    polling = previous is not None and previous.status == "submitted"
    if not polling and (segment.prompt is None or (previous is not None and previous.status != "failed")):
        hold_for_review(database, lease, message=f"第 {segment.ordinal} 段需要人工核对。")
        return
    if not polling and previous is not None and previous.number >= services.settings.wan_attempts:
        fail_job(database, lease, message=f"第 {segment.ordinal} 段未能生成可交付视频，已全额解冻。")
        return

    try:
        with database.begin():
            job, now = lock_leased_job(database, lease)
            if not polling and not allow_submission(database, job, now):
                return
            group = job.generation_config["routes"]["wan"][0]
            token = channel_token(database, group, services.wan_channel["endpoint"])
    except ApiError as error:
        hold_for_review(database, lease, message=error.detail.message)
        return
    services = replace(services, keys={"wan": token})
    if polling:
        _poll_segment(database, lease, services, quote, segment, previous, folder, prefix)
        return
    with heavy.slot(heavy.PRIORITY_PAID):
        paths = _download_assets(services.storage, images, folder)
    wan = services.wan
    prepare_error = None
    try:
        with heavy.slot(heavy.PRIORITY_PAID):
            media = [(jpeg, "image/jpeg") for jpeg in product_jpegs(paths)]
            media.append(services.storage.read(segment.reference_key))
        references = wan.prepare(media)
    except (VideoRejected, ValueError) as error:
        prepare_error = str(error)
    seconds = Segment(segment.start_ms, segment.end_ms, quote.video_mode).generation_seconds
    attempt_id = reserve_attempt(
        database, lease, segment.id, prepared_token=token, prepare_error=prepare_error,
        max_attempts=services.settings.wan_attempts,
        seconds=seconds, resolution=quote.resolution, ratio=quote.ratio,
    )
    if attempt_id is None or prepare_error is not None:
        return
    try:
        task_id = wan.video(attempt_id, segment.prompt, references, {
            "seconds": seconds, "resolution": quote.resolution, "ratio": quote.ratio,
        })
    except (VideoRejected, ValueError) as error:
        reject_attempt(database, lease, attempt_id, str(error))
        return
    except Wan3SubmissionUnknown:
        record_submission(database, lease, attempt_id, None)
        return
    record_submission(database, lease, attempt_id, task_id)
    _schedule_segment(database, lease, services, segment, "视频模型已接收请求。")


def _poll_segment(
    database: Session, lease: JobLease, services: GenerationServices, quote: Quote,
    segment: VideoSegment, attempt: ProviderAttempt, folder: Path, prefix: str,
) -> None:
    result = services.wan.get_status(attempt.task_id)
    status = result.status
    if status in ("queued", "in_progress"):
        message = "视频模型排队中。" if status == "queued" else "视频模型正在生成。"
        if quote.video_mode == "happywan":
            message = "全片排队中。" if status == "queued" else "正在生成完整视频。"
        _schedule_segment(database, lease, services, segment, message,
                          percent=result.progress if quote.video_mode == "happywan" else None)
        return
    if status != "completed":
        reason = result.error or f"视频任务状态：{status}"
        if quote.video_mode == "happywan" or reason == BALANCE_REJECTED:
            reject_attempt(database, lease, attempt.id, reason)
            return
        record_result(database, lease, attempt.id, message=reason)
        _schedule_segment(database, lease, services, segment, "模型分段未完成，等待处理。")
        return

    path = folder / "generated.mp4"
    clip = _clip(segment, path, quote)
    try:
        with heavy.slot(heavy.PRIORITY_PAID):
            _download_candidate(services.wan, attempt.task_id, path)
            technical = review_generated_clip(clip, ratio=quote.ratio, resolution=quote.resolution)
    except MediaValidationError as error:
        record_result(database, lease, attempt.id, message=str(error), review={"decision": "retry"})
        _schedule_segment(database, lease, services, segment, "分段媒体未通过校验，等待处理。")
        return
    if technical.blockers:
        record_result(database, lease, attempt.id, duration_ms=technical.info.duration_ms,
                      review={"decision": "retry", "technical": list(technical.blockers)})
        _schedule_segment(database, lease, services, segment, "分段媒体未通过校验，等待处理。")
        return

    key = f"{prefix}/result-{segment.ordinal}.mp4"
    services.storage.store_verified(key, path, "video/mp4")
    record_result(database, lease, attempt.id, duration_ms=technical.info.duration_ms,
                  review={"decision": "pass", "technical": list(technical.warnings)},
                  result_key=key, result_size=path.stat().st_size)
    save_checkpoint(database, lease, stage="video_generation", progress=35,
                    message="全片已保存。" if quote.video_mode == "happywan" else f"第 {segment.ordinal} 段已保存。",
                    next_run_at=datetime.now(UTC))


def _download_candidate(wan: Wan3Client, task_id: str, path: Path) -> None:
    with wan.open_output(task_id) as response, path.open("wb") as file:
        size = 0
        for chunk in response.iter_bytes(chunk_size=MIB):
            size += len(chunk)
            if size > MAX_VIDEO_BYTES:
                raise MediaValidationError("视频模型返回的文件超过现有视频大小限制。")
            file.write(chunk)
        if not size:
            raise MediaValidationError("视频模型返回了空文件。")


def _clip(segment: VideoSegment, path: Path, quote: Quote) -> GeneratedClip:
    spec = segment.edit_spec or {}
    return GeneratedClip(
        path, Segment(segment.start_ms, segment.end_ms, quote.video_mode),
        spec.get("voice_window"), spec.get("keep_source_audio", False),
    )


def _download_assets(storage: OssStorage, assets: tuple[Asset, ...], folder: Path) -> tuple[Path, ...]:
    paths = []
    for asset in assets:
        path = folder / str(asset.id)
        storage.download_object(asset.object_key, path, asset.size)
        paths.append(path)
    return tuple(paths)


def director_url(services: DirectorServices, key, deadline):
    storage = services.storage
    if not services.upload_provider:
        return storage.sign_download(key, deadline)
    relay = Relay(services.client, model_key(services.keys, "glm"),
                  {**services.channel, "provider": services.upload_provider})
    try:
        return relay.upload(*storage.read(key), as_url=True)
    except Exception as error:
        raise ApiError(502, "DIRECTOR_UPLOAD_FAILED", "导演渠道上传失败，请检查当前令牌的素材权限。") from error


def _image_urls(services: DirectorServices, assets: tuple[Asset, ...], deadline: datetime) -> tuple[str, ...]:
    return tuple(director_url(services, asset.object_key, deadline) for asset in assets)


def publish_proxy(services: DirectorServices, prefix: str, path: Path, deadline: datetime) -> str:
    key = f"{prefix}/{path.name}"
    services.storage.store_checked(key, path, "video/mp4", path.stat().st_size)
    return director_url(services, key, deadline)


def _schedule_segment(
    database: Session, lease: JobLease, services: GenerationServices, segment: VideoSegment, message: str,
    percent: float | None = None,
) -> None:
    save_checkpoint(
        database, lease, stage="video_generation", progress=35 + int((percent or 0) / 2),
        message=message, current_segment=segment.ordinal,
        next_run_at=datetime.now(UTC) + timedelta(seconds=services.settings.poll_seconds), reset_failures=True,
    )
