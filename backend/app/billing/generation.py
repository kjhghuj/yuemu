import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import DEVELOPMENT
from app.api.errors import ApiError
from app.billing.wallets import lock_wallet, record_movement
from app.database.models import Asset, DirectorPreview, Order, Project, Quote, QuoteAsset, VideoJob, Wallet
from app.editing.timeline import TimelineError, VideoMode, required_segment_count
from app.billing.prices import unit_price, uses_purchase_price
from app.billing.memberships import member_price
from app.jobs.policy import generation_snapshot, lock_catalog, missing_model_keys
from app.jobs.segments import attach_plan
from app.providers.relay import check_duration

QUOTE_LIFETIME = timedelta(minutes=10)


def generation_inputs(database: Session, owner_id: UUID, project_id: UUID, asset_ids: list[UUID],
                      resolution: str, market: str, language: str, selection=None) -> tuple[dict, tuple[Asset, ...]]:
    project = database.scalar(select(Project.id).where(
        Project.id == project_id, Project.owner_id == owner_id,
    ).with_for_update(read=True, key_share=True))
    if project is None:
        raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")

    config = generation_snapshot(database, owner_id, resolution, market, language, selection)
    assets = _validate_inputs(database, owner_id, asset_ids, config["video_mode"])
    if config["video_mode"] == "happywan":
        check_duration(config["wan_channel"], (assets[0].duration_ms + 999) // 1000, resolution)
    return config, assets


def preview_inputs(asset_ids: list[UUID], market: str, language: str, resolution: str, ratio: str, brief: str,
                   config: dict) -> dict:
    return dict(assets=list(map(str, asset_ids)), market=market, language=language, resolution=resolution,
                ratio=ratio, brief=brief, instruction=config["instruction"], channel=config.get("director_channel"),
                video_mode=config["video_mode"], routing=quote_routing(config))


def quote_routing(config):
    return {key: config.get(key) for key in ("selection", "routes", "wan_channel", "director_channel", "sale", "instruction")}


def video_price(database, owner, config, resolution):
    price = unit_price(database, config["display"], config["sale"]["unit"], resolution)
    if price is not None and uses_purchase_price(database, owner):
        return config["purchase_fen"]
    return price


def video_pricing(database, owner, config, resolution, price, duration_ms):
    unit = config["sale"]["unit"]
    units = (duration_ms + 999) // 1000 if unit == "second" else 1
    return member_price(database, owner, config["display"], unit, resolution, price, units)


def create_quote(
    database: Session, *, owner_id: UUID, project_id: UUID, asset_ids: list[UUID], market: str,
    language: str, resolution: str, ratio: str, brief: str, selection=None,
) -> tuple[Quote, int]:
    config, assets = generation_inputs(database, owner_id, project_id, asset_ids, resolution, market, language, selection)
    duration_ms = assets[0].duration_ms
    model = config["display"]
    price = video_price(database, owner_id, config, resolution)
    if price is None:
        raise ApiError(422, "VIDEO_PRICE_UNAVAILABLE", f"{model} 的 {resolution} 尚未定价，可预览提示词，暂不能下单。")
    wallet = database.get(Wallet, owner_id)
    now = datetime.now(UTC)
    quote = Quote(
        model_id=model, video_mode=config["video_mode"], routing=quote_routing(config),
        owner_id=owner_id, project_id=project_id, market=market, language=language, resolution=resolution,
        ratio=ratio, brief=brief, duration_ms=duration_ms, unit_price_fen=price,
        created_at=now, expires_at=now + QUOTE_LIFETIME,
    )
    quote.pricing = video_pricing(database, owner_id, config, resolution, price, duration_ms)
    quote.total_fen = quote.pricing["total"]
    database.add(quote)
    database.flush()
    database.add_all(QuoteAsset(quote_id=quote.id, position=index, asset_id=asset_id)
                     for index, asset_id in enumerate(asset_ids))
    return quote, wallet.available_fen if wallet is not None else 0


def queue_generation(
    database: Session, *, owner_id: UUID, quote_id: UUID, idempotency_key: str,
    preview_id: UUID, recover_only: bool = False,
) -> tuple[VideoJob, Order, Quote, bool]:
    # 同一账号的资金变化和幂等判断都在锁住钱包后完成。
    lock_catalog(database)
    wallet = lock_wallet(database, owner_id)
    digest = hashlib.sha256(idempotency_key.encode()).hexdigest()
    existing = database.execute(
        job_details().where(Order.owner_id == owner_id, Order.idempotency_digest == digest)
    ).one_or_none()
    if existing is not None:
        job, order, quote = existing
        if quote.id != quote_id:
            raise ApiError(409, "JOB_REQUEST_CONFLICT", "此提交编号已用于其他报价，请重新提交。")
        return job, order, quote, False

    quote = database.scalar(select(Quote).where(Quote.id == quote_id, Quote.owner_id == owner_id))
    if recover_only:
        # 在同一钱包锁下作废未建单报价，阻止迟到的原请求再冻结余额。
        if quote is not None and not database.scalar(select(Order.id).where(Order.quote_id == quote_id)):
            quote.expires_at = datetime.now(UTC)
            database.commit()
        raise ApiError(409, "JOB_NOT_SUBMITTED", "未查到上次订单，请按当前素材重新核价并确认。")
    if quote is None:
        raise ApiError(404, "QUOTE_NOT_FOUND", "报价不存在，请重新获取报价。")
    if database.scalar(select(Order.id).where(Order.quote_id == quote_id)) is not None:
        raise ApiError(409, "QUOTE_USED", "报价已使用，请重新获取报价。")

    now = datetime.now(UTC)
    if quote.expires_at <= now:
        raise ApiError(409, "QUOTE_EXPIRED", "报价已过期，请重新获取报价。")
    # 项目可能在报价后被删除。持有项目行锁直至任务及资金同时写入。
    if quote.project_id is None or database.scalar(select(Project.id).where(
        Project.id == quote.project_id, Project.owner_id == owner_id,
    ).with_for_update(read=True, key_share=True)) is None:
        raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")
    asset_ids = list(database.scalars(
        select(QuoteAsset.asset_id).where(QuoteAsset.quote_id == quote_id).order_by(QuoteAsset.position)
    ))
    _validate_inputs(database, owner_id, asset_ids, quote.video_mode)
    now = datetime.now(UTC)
    if quote.expires_at <= now:
        raise ApiError(409, "QUOTE_EXPIRED", "报价已过期，请重新获取报价。")

    config = generation_snapshot(database, owner_id, quote.resolution, quote.market, quote.language, quote.routing.get("selection"))
    if config["video_mode"] == "happywan":
        check_duration(config["wan_channel"], quote.billable_seconds, quote.resolution)
    if (quote.routing != quote_routing(config)
            or (quote.model_id, quote.video_mode) != (config["display"], config["video_mode"])):
        raise ApiError(409, "VIDEO_MODEL_CHANGED", "视频模型已切换，请重新预览并获取报价。")
    price = video_price(database, owner_id, config, quote.resolution)
    if price is None:
        raise ApiError(422, "VIDEO_PRICE_UNAVAILABLE", "该规格已停止定价。")
    pricing = video_pricing(database, owner_id, config, quote.resolution, price, quote.duration_ms)
    if pricing != quote.pricing:
        raise ApiError(409, "VIDEO_PRICE_CHANGED",
                       f"权益或报价变化，原价款 {quote.total_fen} 分，现应付 {pricing['total']} 分，请重新确认。")
    if not DEVELOPMENT and wallet.available_fen < quote.total_fen:
        raise ApiError(422, "WALLET_INSUFFICIENT_FUNDS", "余额不足，请先充值。")
    if missing_model_keys(config["keys"]):
        raise ApiError(503, "MODEL_KEY_MISSING", "生成服务尚未配置模型密钥，请联系管理员。未冻结余额。")
    preview = database.get(DirectorPreview, preview_id)
    if (not preview or preview.project_id != quote.project_id or preview.inputs != preview_inputs(
        asset_ids, quote.market, quote.language, quote.resolution, quote.ratio, quote.brief, config,
    )):
        raise ApiError(409, "DIRECTOR_PREVIEW_CHANGED", "素材、生成参数或导演设置已改变，请重新预览。")
    order = Order(owner_id=owner_id, quote_id=quote_id, idempotency_digest=digest, status="frozen", created_at=now)
    database.add(order)
    database.flush()
    job = VideoJob(
        generation_config={k: v for k, v in config.items() if k != "keys"},
        order_id=order.id, status="queued", progress=0, total_segments=required_segment_count(quote.duration_ms, quote.video_mode),
        message="排队中", created_at=now,
    )
    database.add(job)
    database.flush()
    attach_plan(database, job, preview.plan)
    if not DEVELOPMENT:
        wallet.available_fen -= quote.total_fen
        wallet.frozen_fen += quote.total_fen
        record_movement(database, wallet, kind="freeze", amount=quote.total_fen, now=now,
                        note=f"生成任务冻结 · 原价 {pricing['base']} 分 · 优惠 {pricing['saving']} 分", order_id=order.id)
    database.flush()
    return job, order, quote, True


def job_details():
    return select(VideoJob, Order, Quote).join(Order, Order.id == VideoJob.order_id).join(Quote, Quote.id == Order.quote_id)


def _validate_inputs(database: Session, owner_id: UUID, asset_ids: list[UUID], video_mode: VideoMode) -> tuple[Asset, ...]:
    assets = {
        asset.id: asset for asset in database.scalars(
            select(Asset).where(Asset.id.in_(asset_ids), Asset.owner_id == owner_id, Asset.status == "ready")
            .order_by(Asset.id).with_for_update(read=True, key_share=True)
        )
    }
    now = datetime.now(UTC)
    video = assets.get(asset_ids[0])
    if video is None or video.kind != "video" or video.duration_ms is None or video.expires_at <= now:
        raise ApiError(422, "VIDEO_ASSET_UNAVAILABLE", "参考视频不可用，请重新上传。")
    try:
        required_segment_count(video.duration_ms, video_mode)
    except TimelineError as error:
        raise ApiError(422, "VIDEO_DURATION_INVALID", str(error)) from error

    seen = set()
    for asset_id in asset_ids[1:]:
        image = assets.get(asset_id)
        if image is None or image.kind != "image" or image.sha256 is None or image.expires_at <= now:
            raise ApiError(422, "IMAGE_ASSET_UNAVAILABLE", "商品图片不可用，请重新上传。")
        if image.sha256 in seen:
            raise ApiError(422, "IMAGE_ASSET_DUPLICATE", "商品图片中有重复文件。")
        seen.add(image.sha256)
    return tuple(assets[key] for key in asset_ids)
