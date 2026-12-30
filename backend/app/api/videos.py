from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import and_, func, select

from app.config import DEVELOPMENT
from app.api.relays import model_label, offerings
from app.providers.privacy import channel_label, opaque_id, public_message
from app.api.errors import ApiError, ErrorResponse
from app.auth.session import CurrentUser
from app.billing.generation import QUOTE_LIFETIME, create_quote, job_details, queue_generation
from app.database.models import DirectorPlan, Order, Quote, VideoExport, VideoJob, VideoOutput, WalletTransaction
from app.database.session import DatabaseSession
from app.providers.relay import duration_range
from app.providers.savor_video import VIDEOS
from app.jobs.policy import LANGUAGES, MARKETS, generation_options, read_setting
from app.jobs.publication import OUTPUT_RETENTION, output_details
from app.media.intake import MAX_PRODUCT_IMAGES

from app.providers.wan3 import RATIOS
from app.storage.oss import AssetStorage

router = APIRouter(prefix="/videos", tags=["视频"])
JOB_DELAY = timedelta(minutes=30)


class VideoOption(BaseModel):
    value: str
    label: str


class ModelChoice(VideoOption):
    series: str = ""
    variant: str = ""
    seconds_by_resolution: dict[str, tuple[int, int]] = {}
    model_id: str
    prices: dict[str, int]
    seconds: tuple[int, int] | None = None
    video_mode: str | None = None
    unit: str
    resolutions: list[str]
    ratios: list[str]


def available_models(database, owner=None):
    for group, channel, item in offerings(database, owner):
        if item["capability"] == "video" and item.get("video_mode"):
            role = "wan"
        elif item["capability"] == "text" and (DEVELOPMENT or item["director_verified"]):
            role = "glm"
        else:
            continue
        route = group + "::" + item["model"]
        preset = VIDEOS.get(item["model"]) if role == "wan" and channel["provider"] == "savorheart" else None
        limits = {}
        if preset:
            for size in preset.sizes:
                span = duration_range({"provider": channel["provider"], "model": item["model"]}, size)
                if span != preset.seconds:
                    limits[size] = span
        yield role, route, ModelChoice(
            series=preset.series if preset else "", variant=preset.variant if preset else "",
            seconds_by_resolution=limits,
            model_id=item["public_id"],
            value=opaque_id(route) if DEVELOPMENT else item["public_id"],
            video_mode=item.get("video_mode"),
            seconds=duration_range({"provider": channel["provider"], "model": item["model"]}) if item.get("video_mode") == "happywan" else None,
            label=(channel_label(group) + " · " if DEVELOPMENT else "") + model_label(item["name"]),
            prices=item["prices"], unit=item["unit"],
            resolutions=item.get("resolutions", []), ratios=item.get("ratios", []),
        )


class VideoOptions(BaseModel):
    default_video: str
    default_director: str
    prices: dict[str, int]
    directors: list[ModelChoice]
    videos: list[ModelChoice]
    video_mode: str
    model_id: str
    min_duration_ms: int
    max_duration_ms: int
    priced_resolutions: list[str]
    markets: list[VideoOption]
    languages: list[VideoOption]
    resolutions: list[VideoOption]
    ratios: tuple[str, ...]


class VideoQuoteInput(BaseModel):
    director_choice: str = ""
    video_choice: str = ""

    def selection(self, database):
        requested = {"glm": self.director_choice, "wan": self.video_choice}
        defaults = read_setting(database, "relay-routing")
        routes = {}
        for role, route, option in available_models(database):
            if not requested[role] and route == defaults.get(role):
                requested[role] = option.value
            if requested[role] != option.value:
                continue
            if role == "wan" and ((option.resolutions and self.resolution not in option.resolutions)
                                  or (option.ratios and self.ratio not in option.ratios)):
                raise ApiError(422, "VIDEO_OPTIONS", "请重新选择模型支持的分辨率和画幅。")
            routes[role] = route
        if any(value and role not in routes for role, value in requested.items()):
            raise ApiError(409, "MODEL_UNAVAILABLE", "模型已下架，请重新选择。")
        return routes

    project_id: UUID
    video_asset_id: UUID
    image_asset_ids: list[UUID] = Field(min_length=1, max_length=MAX_PRODUCT_IMAGES)
    market: Literal["PH", "MY", "TH", "VN", "SG", ""]
    language: Literal["en", "zh", "th", "vi", "ms"]
    resolution: Literal["480p", "720p", "1080p"]
    ratio: Literal["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"]
    brief: Annotated[str, StringConstraints(pattern=r"^[^\x00]*$")]


class VideoQuoteResponse(BaseModel):
    model_id: str
    video_mode: str
    quote_id: UUID
    duration_ms: int
    billable_seconds: int
    billing_unit: str
    unit_price_fen: int
    total_fen: int
    pricing: dict
    available_balance_fen: int
    can_generate: bool
    expires_in: int


class CreateJobInput(BaseModel):
    quote_id: UUID
    recover_only: bool = False
    idempotency_key: str
    preview_id: UUID

    @field_validator("idempotency_key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("请提供提交编号。")
        return value


class VideoJobResponse(BaseModel):
    average_seconds: float | None = None
    elapsed_seconds: float | None = None
    job_id: UUID
    status: Literal["queued", "generating", "review", "completed", "failed", "closed"]
    progress: int
    stage: str | None
    current_segment: int | None
    total_segments: int
    message: str | None
    frozen_fen: int
    quote_id: UUID
    project_id: UUID | None
    created_at: datetime
    output_id: UUID | None = None
    duration_ms: int | None = None
    resolution: str | None = None
    charged_fen: int | None = None
    available_balance_fen: int | None = None
    retention_days: int | None = None


class VideoOutputResponse(BaseModel):
    can_reuse: bool = False
    output_id: UUID
    job_id: UUID
    project_id: UUID | None
    cover_url: str | None
    duration_ms: int
    resolution: str
    ratio: str
    charged_fen: int
    created_at: datetime
    expires_at: datetime
    retention_days: int


class DownloadResponse(BaseModel):
    url: str


class VideoExportResponse(BaseModel):
    task_id: UUID
    resolution: str | None
    status: Literal["queued", "running", "ready", "failed"]
    error: str | None = None
    download_url: str | None = None


@router.get("/options", operation_id="getVideoOptions")
def get_video_options(database: DatabaseSession, request: Request) -> VideoOptions:
    director, resolutions, models = generation_options(database)
    mode = models["wan"].get("video_mode") or "happywan"
    model = model_label(models["wan"].get("public_id", ""))
    span = duration_range(models["wan"]) if mode == "happywan" else None
    # 首页也会匿名读取选项，只有本机开发环境绑定固定账号。
    choices = list(available_models(database, request.app.state.developer if DEVELOPMENT else None))
    defaults = read_setting(database, "relay-routing")
    selected = {role: choice.value for role, route, choice in choices if defaults.get(role) == route}
    default = next((c for role, route, c in choices if role == "wan" and route == defaults.get(role)), None)
    prices = default.prices if default else {}
    return VideoOptions(
        default_director=selected.get("glm", ""), default_video=selected.get("wan", ""), prices=prices,
        directors=[item for role, _, item in choices if role == "glm"],
        videos=[item for role, _, item in choices if role == "wan"],
        video_mode=mode, model_id=model, min_duration_ms=span[0] * 1000 if span else 2000,
        max_duration_ms=span[1] * 1000 if span else (45000 if mode == "happywan" else 44997),
        priced_resolutions=[r for r in resolutions if default and (not default.resolutions or r in default.resolutions)
                            and ("call" in prices or r in prices)],
        markets=[VideoOption(value=value, label=label) for value, label in MARKETS.items()
                 if not value or not director.markets or value in director.markets],
        languages=[VideoOption(value=value, label=label) for value, label in LANGUAGES.items()
                   if not director.languages or value in director.languages],
        resolutions=[VideoOption(value=value, label=value.upper()) for value in resolutions],
        ratios=RATIOS,
    )


class EstimateInput(BaseModel):
    choice: str
    resolution: str
    seconds: int = Field(gt=0)


@router.post("/estimate")
def estimate_video(body: EstimateInput, database: DatabaseSession, user: CurrentUser):
    from app.billing.memberships import member_price
    for role, _, model in available_models(database, user.id):
        if role == "wan" and model.value == body.choice:
            price = model.prices.get("call" if model.unit == "call" else body.resolution)
            if price is not None:
                return member_price(database, user.id, model.model_id, model.unit, body.resolution, price,
                                    body.seconds if model.unit == "second" else 1)
    raise ApiError(422, "PRICE_MISSING", "所选模型或规格尚未定价。")


@router.post("/quote", operation_id="quoteVideo", responses={
    401: {"model": ErrorResponse}, 404: {"model": ErrorResponse},
})
def quote_video(body: VideoQuoteInput, database: DatabaseSession, user: CurrentUser) -> VideoQuoteResponse:
    quote, balance = create_quote(
        database, owner_id=user.id, project_id=body.project_id, asset_ids=[body.video_asset_id, *body.image_asset_ids],
        market=body.market, language=body.language, resolution=body.resolution, ratio=body.ratio, brief=body.brief, selection=body.selection(database),
    )
    result = VideoQuoteResponse(
        model_id=quote.model_id, video_mode=quote.video_mode,
        quote_id=quote.id, duration_ms=quote.duration_ms, billable_seconds=quote.billable_seconds,
        billing_unit="second" if quote.routing["sale"]["unit"] == "second" else "call",
        unit_price_fen=quote.unit_price_fen, total_fen=quote.total_fen, pricing=quote.pricing, available_balance_fen=balance,
        can_generate=DEVELOPMENT or balance >= quote.total_fen, expires_in=int(QUOTE_LIFETIME.total_seconds()),
    )
    database.commit()
    return result


@router.post("/jobs", operation_id="createVideoJob", status_code=201, responses={
    200: {"model": VideoJobResponse}, 401: {"model": ErrorResponse}, 404: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
})
def create_video_job(
    body: CreateJobInput, response: Response, database: DatabaseSession, user: CurrentUser,
) -> VideoJobResponse:
    job, order, quote, created = queue_generation(
        database, owner_id=user.id, quote_id=body.quote_id, idempotency_key=body.idempotency_key,
        preview_id=body.preview_id, recover_only=body.recover_only,
    )
    result = _job_response(database, job, order, quote)
    database.commit()
    if not created:
        response.status_code = 200
    return result


@router.get("/jobs")
def list_open_video_jobs(response: Response, database: DatabaseSession, user: CurrentUser,
                         project_id: UUID | None = None, active_only: bool = False) -> list[VideoJobResponse]:
    query = job_details().where(Order.owner_id == user.id, VideoJob.status != "completed")
    if active_only:
        query = query.where(VideoJob.status.in_(("queued", "generating", "review")))
    if project_id:
        query = query.where(Quote.project_id == project_id)
    response.headers["Cache-Control"] = "no-store"
    return [_job_response(database, *row, timing=False)
            for row in database.execute(query.order_by(VideoJob.created_at.desc()))]


@router.get("/jobs/{job_id}", operation_id="getVideoJob", responses={
    401: {"model": ErrorResponse}, 404: {"model": ErrorResponse},
})
def get_video_job(job_id: UUID, response: Response, database: DatabaseSession, user: CurrentUser) -> VideoJobResponse:
    details = database.execute(job_details().where(VideoJob.id == job_id, Order.owner_id == user.id)).one_or_none()
    if details is None:
        raise ApiError(404, "VIDEO_JOB_NOT_FOUND", "视频任务不存在。")
    response.headers["Cache-Control"] = "no-store"
    return _job_response(database, *details)


@router.get("/outputs", operation_id="listVideoOutputs", responses={
    401: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
def list_video_outputs(
    response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
    project_id: UUID | None = None,
) -> list[VideoOutputResponse]:
    query = (
        output_details().outerjoin(DirectorPlan, DirectorPlan.job_id == VideoJob.id)
        .add_columns(DirectorPlan.outline["creation"].is_not(None))
        .where(Order.owner_id == user.id, Order.status == "settled", VideoOutput.review != "rejected")
        .order_by(VideoOutput.created_at.desc(), VideoOutput.id.desc())
    )
    if project_id:
        query = query.where(Quote.project_id == project_id)
    rows = database.execute(query)
    now = datetime.now(UTC)
    response.headers["Cache-Control"] = "no-store"
    return [VideoOutputResponse(
        can_reuse=can_reuse, output_id=output.id, job_id=job.id, project_id=quote.project_id, duration_ms=output.duration_ms,
        cover_url=storage.sign_download(output.cover_key, output.expires_at)
        if output.expires_at > now else None,
        resolution=quote.resolution, ratio=quote.ratio, charged_fen=0 if DEVELOPMENT else quote.total_fen, created_at=output.created_at,
        expires_at=output.expires_at, retention_days=OUTPUT_RETENTION.days,
    ) for output, job, quote, can_reuse in rows]


@router.get("/outputs/{output_id}/download", operation_id="getVideoOutputDownloadUrl", responses={
    401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}, 503: {"model": ErrorResponse},
})
def get_video_output_download(
    output_id: UUID, response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
) -> DownloadResponse:
    output = downloadable_output(database, output_id, user.id)
    response.headers["Cache-Control"] = "no-store"
    return DownloadResponse(url=storage.sign_download(output.video_key, output.expires_at))


def downloadable_output(database, output_id, owner_id):
    return _downloadable_output(database, output_id, owner_id, lock=False)


def _downloadable_output(database, output_id, owner_id, *, lock: bool):
    query = output_details().where(
        VideoOutput.id == output_id, VideoOutput.expires_at > datetime.now(UTC), VideoOutput.review != "rejected",
        Order.owner_id == owner_id, Order.status == "settled",
    )
    if lock:
        query = query.with_for_update(of=VideoOutput)
    output = database.scalars(query).one_or_none()
    if output is None:
        raise ApiError(404, "VIDEO_OUTPUT_NOT_FOUND", "成片不存在或已过期。")
    return output


@router.post("/outputs/{output_id}/variant", response_model=VideoExportResponse, status_code=202)
def download_variant(
    output_id: UUID, response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
    resolution: Literal["480p", "720p", "1080p"] | None = None,
) -> VideoExportResponse:
    output = _downloadable_output(database, output_id, user.id, lock=True)
    export = database.scalar(
        select(VideoExport).where(
            VideoExport.output_id == output.id, VideoExport.owner_id == user.id,
            VideoExport.resolution == resolution,
            VideoExport.expires_at > datetime.now(UTC),
            VideoExport.status.in_(("queued", "running", "ready")),
        ).order_by(VideoExport.created_at.desc()).limit(1)
    )
    if export is None:
        now = datetime.now(UTC)
        export = VideoExport(
            owner_id=user.id, output_id=output.id, resolution=resolution,
            status="queued", created_at=now, expires_at=output.expires_at,
        )
        database.add(export)
        database.flush()
        response.status_code = 201
    result = _export_response(database, export, storage)
    database.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/exports/{export_id}", response_model=VideoExportResponse)
def get_video_export(
    export_id: UUID, response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
) -> VideoExportResponse:
    export = _owned_export(database, export_id, user.id)
    result = _export_response(database, export, storage)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/exports/{export_id}/download", response_model=DownloadResponse)
def get_video_export_download(
    export_id: UUID, response: Response, database: DatabaseSession, user: CurrentUser, storage: AssetStorage,
) -> DownloadResponse:
    export = _owned_export(database, export_id, user.id)
    if export.status != "ready" or export.result_key is None:
        raise ApiError(409, "EXPORT_NOT_READY", export.error or "去重视频尚未准备好。")
    _downloadable_output(database, export.output_id, user.id, lock=False)
    response.headers["Cache-Control"] = "no-store"
    return DownloadResponse(url=storage.sign_download(export.result_key, export.expires_at))


def _owned_export(database, export_id, owner_id):
    export = database.scalar(select(VideoExport).where(
        VideoExport.id == export_id, VideoExport.owner_id == owner_id,
    ))
    if export is None or export.expires_at <= datetime.now(UTC):
        raise ApiError(404, "VIDEO_EXPORT_NOT_FOUND", "导出任务不存在或已过期。")
    return export


def _export_response(database, export: VideoExport, storage) -> VideoExportResponse:
    url = None
    if export.status == "ready" and export.result_key is not None:
        _downloadable_output(database, export.output_id, export.owner_id, lock=False)
        url = storage.sign_download(export.result_key, export.expires_at)
    return VideoExportResponse(
        task_id=export.id, resolution=export.resolution, status=export.status, error=export.error, download_url=url,
    )


def _job_response(database: DatabaseSession, job: VideoJob, order: Order, quote: Quote, *, timing=True) -> VideoJobResponse:
    status = job.status
    message = public_message(job.message)
    if status in ("queued", "generating") and datetime.now(UTC) - job.created_at > JOB_DELAY:
        message = f"生成延迟。{message}" if message else "生成延迟，请稍候。"
    result = VideoJobResponse(
        job_id=job.id, status=status, progress=job.progress, stage=job.stage, current_segment=job.current_segment,
        total_segments=job.total_segments, message=message, frozen_fen=quote.total_fen if not DEVELOPMENT and order.status == "frozen" else 0,
        quote_id=quote.id, project_id=quote.project_id, created_at=job.created_at,
    )
    if timing and status in ("queued", "generating"):
        result.elapsed_seconds = max(0, (datetime.now(UTC) - job.created_at).total_seconds())
        result.average_seconds = database.scalar(
            select(func.avg(func.extract("epoch", Order.finished_at - VideoJob.created_at)))
            .select_from(VideoJob).join(Order, Order.id == VideoJob.order_id).join(Quote, Quote.id == Order.quote_id)
            .where(VideoJob.status == "completed", Order.status == "settled", Quote.model_id == quote.model_id,
                   Order.finished_at.is_not(None))
        )
    if status == "completed":
        output, balance = database.execute(
            select(VideoOutput, WalletTransaction.available_after_fen)
            .join(VideoJob, VideoJob.id == VideoOutput.job_id)
            .outerjoin(WalletTransaction, and_(
                WalletTransaction.order_id == VideoJob.order_id, WalletTransaction.type == "consume",
            ))
            .where(VideoOutput.job_id == job.id)
        ).one()
        result.output_id = output.id
        result.duration_ms = output.duration_ms
        result.resolution = quote.resolution
        result.charged_fen = 0 if DEVELOPMENT else quote.total_fen
        result.available_balance_fen = balance
        result.retention_days = OUTPUT_RETENTION.days
    return result
