"""平台渠道目录。仅后台可维护密钥，画布按公开名称选择模型。"""
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import APIRouter
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.config import DEVELOPMENT
from app.billing.prices import price_book, specs
from app.billing.savorheart import SYNC_KEY, fetch_prices, match_price, options, sync_prices
from app.database.models import DirectorCall, SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import lock_catalog, model_cipher, read_setting
from app.jobs.queue import stop_pending
from app.jobs.settings import ModelRequestSettings
from app.providers.director_channel import DEFAULT_ENDPOINT, DirectorChannel
from app.providers.endpoint import ChannelError, normalize_endpoint
from app.providers.wan3 import BASE_URL
from app.providers.savor_video import VIDEOS
from app.providers.relay import SAVOR_IMAGE

router = APIRouter()
Provider = Literal["savorheart", "beeftv", "g7zy", "zhipu"]
DEFAULTS = {
    "zhipu": ("智谱官方", DEFAULT_ENDPOINT),
    "savorheart": ("赏心", BASE_URL),
    "beeftv": ("BeefTV", "https://beeftv.cn/v1"),
    "g7zy": ("见微灵矩", "https://transefr.api.g7zy.com/v1"),
}
CAPABILITIES = ("text", "image", "video", "audio")


class Listing(BaseModel):
    public_id: str = ""
    model: str = Field(pattern=r"^\S+$")
    name: str = Field(pattern=r"\S")
    capability: Literal["text", "image", "video", "audio", "other", "3d", "search", "upscale", "asr", "separation", "extension"]
    video_mode: Literal["happywan", "wan3"] | None = None
    resolutions: list[Literal["480p", "720p", "1080p"]] = []
    ratios: list[Literal["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"]] = []
    director_verified: bool = False
    director_upload: bool = False
    unit: Literal["call", "image", "second", "video_call"] = "call"
    audio_mode: Literal["synthesize", "generate"] = "synthesize"
    cost: int | None = Field(default=None, ge=0)
    costs: dict[Literal["480p", "720p", "1080p"], int] = {}
    published: bool = False


class ChannelInput(BaseModel):
    cost_version: str | None = None
    name: str = Field(pattern=r"\S")
    endpoint: str
    key: SecretStr | None = None
    enabled: bool
    models: list[Listing]


def catalog(database):
    rows = {code: {"provider": code, "name": name, "endpoint": endpoint, "enabled": False, "models": []}
            for code, (name, endpoint) in DEFAULTS.items()}
    for row in database.scalars(select(SystemSetting).where(
            SystemSetting.key.startswith("relay:"), SystemSetting.key != "relay:lock").order_by(SystemSetting.key)):
        rows[row.key.removeprefix("relay:")] = row.value
    return rows


def channel_by_id(database, code):
    if row := catalog(database).get(code):
        return row
    raise ApiError(404, "RELAY_MISSING", "找不到该渠道。")


@router.post("/admin/relays")
def add_channel(provider: Provider, database: DatabaseSession, admin: Admin):
    code = provider + "-" + uuid4().hex
    name, endpoint = DEFAULTS[provider]
    database.add(SystemSetting(key="relay:" + code, value={
        "name": name + " " + code[-4:], "provider": provider, "endpoint": endpoint, "enabled": False, "models": [],
    }))
    audit(database, admin, "新增渠道分组", code)
    database.commit()
    return next(r for r in list_relays(database, admin) if r["id"] == code)


@router.get("/admin/relays")
def list_relays(database: DatabaseSession, admin: Admin):
    return [{**{k: v for k, v in row.items() if k != "encrypted_key"}, "id": code,
             "configured": bool(row.get("encrypted_key"))}
            for code, row in catalog(database).items()]


def credentials(code, body, saved):
    try:
        endpoint = normalize_endpoint(body.endpoint)
    except ChannelError as error:
        raise ApiError(422, "RELAY_ENDPOINT", str(error)) from None
    key = body.key.get_secret_value().strip() if body.key else ""
    if key:
        if not key.isascii() or not key.isprintable() or " " in key or key in body.model_dump_json(exclude={"key"}):
            raise ApiError(422, "RELAY_KEY", "请检查渠道地址和密钥。")
        return endpoint, model_cipher().encrypt(key.encode()).decode()
    if endpoint != saved.get("endpoint") and saved.get("encrypted_key"):
        raise ApiError(422, "RELAY_KEY", "更换服务地址需重新输入密钥。")
    return endpoint, saved.get("encrypted_key")


@router.get("/admin/relays/director-usage")
def director_usage(database: DatabaseSession, admin: Admin):
    return database.execute(select(
        DirectorCall.model, func.count().label("calls"),
        func.sum(DirectorCall.estimated_fen).label("estimate"),
        func.count().filter(DirectorCall.estimated_fen.is_(None)).label("unknown"),
    ).group_by(DirectorCall.model).order_by(DirectorCall.model)).mappings().all()


@router.get("/admin/relays/savorheart/pricing")
def savorheart_pricing(admin: Admin):
    return fetch_prices()


@router.get("/admin/relays/savorheart/sync")
def price_status(database: DatabaseSession, admin: Admin):
    return read_setting(database, SYNC_KEY)


@router.post("/admin/relays/savorheart/sync")
def sync_savorheart(database: DatabaseSession, admin: Admin):
    report = sync_prices(database)
    audit(database, admin, "同步赏心采购价和售价", report["at"])
    database.commit()
    return report


@router.get("/admin/relays/savorheart/suggestions")
def suggestions(public_id: str, database: DatabaseSession, admin: Admin):
    sources = {(m["model"], m["unit"], tuple(m.get("resolutions", []))) for channel in catalog(database).values()
               if channel["provider"] == "savorheart" for m in channel["models"] if m.get("public_id") == public_id}
    database.rollback()
    return [choice for item in fetch_prices() for model, unit, resolutions in sources if model == item["model"]
            for choice in options(item, unit, resolutions)]


@router.post("/admin/relays/{code}/discover")
def discover(code: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    endpoint, token = credentials(code, body, channel_by_id(database, code))
    if not token:
        raise ApiError(422, "RELAY_KEY", "请先填写密钥。")
    database.rollback()
    try:
        channel = DirectorChannel(endpoint, model_cipher().decrypt(token).decode(), "")
        return channel.list_models(httpx.Timeout(ModelRequestSettings().request_timeout_seconds))
    except ChannelError as error:
        raise ApiError(502, "RELAY_LIST", str(error)) from None


@router.post("/admin/relays/{code}/image-preset")
def image_preset(code: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    if channel_by_id(database, code)["provider"] != "savorheart" or body.endpoint.rstrip("/") != BASE_URL:
        raise ApiError(422, "RELAY_SOURCE", "请使用赏心官方地址拉取电商画图模型。")
    if SAVOR_IMAGE not in discover(code, body, database, admin):
        raise ApiError(422, "MODEL_UNAVAILABLE", f"当前密钥未返回 {SAVOR_IMAGE}，请检查赏心图片分组。")
    return Listing(model=SAVOR_IMAGE, public_id=SAVOR_IMAGE, name="商品图 Flare", capability="image", unit="call")


@router.post("/admin/relays/{code}/video-presets")
def video_presets(code: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    if channel_by_id(database, code)["provider"] != "savorheart" or body.endpoint.rstrip("/") != BASE_URL:
        raise ApiError(422, "RELAY_SOURCE", "请使用赏心官方地址拉取电商视频模型。")
    available = set(discover(code, body, database, admin))
    prices = {p["model"]: p for p in fetch_prices()}
    models = []
    for model, preset in VIDEOS.items():
        if model not in available:
            continue
        suffix = "（按次）" if preset.unit == "video_call" else ""
        row = Listing(model=model, public_id=model, name=f"{preset.series} {preset.variant}{suffix}",
                      capability="video", video_mode="happywan", unit=preset.unit, resolutions=list(preset.sizes))
        if choice := match_price(prices.get(model), row.model_dump()):
            row.costs = choice["costs"]
            models.append(row)
    return {"total": len(available), "models": models}


@router.put("/admin/relays/{code}")
def save(code: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    database.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
    lock_catalog(database, exclusive=True)
    saved = channel_by_id(database, code)
    if saved.get("cost_version") != body.cost_version:
        raise ApiError(409, "COST_CHANGED", "渠道采购价已同步，请刷新后再编辑。")
    rows = catalog(database)
    endpoint, token = credentials(code, body, saved)
    if saved["provider"] == "zhipu" and any(m.capability not in ("text", "other") for m in body.models):
        raise ApiError(422, "MODEL_PROTOCOL", "智谱直连仅支持文本和导演模型。")
    if body.enabled and not token:
        raise ApiError(422, "RELAY_KEY", "启用渠道前请配置密钥。")
    published = set()
    definitions = {}
    for group, channel in rows.items():
        if group == code:
            continue
        for model in channel["models"]:
            if public_id := model.get("public_id"):
                definitions[public_id] = (model["name"], model["capability"], model["unit"])
                if channel["enabled"] and model["published"]:
                    published.add(public_id)
    seen = set()
    for item in body.models:
        item.name = item.name.strip()
        if any(cost < 0 for cost in item.costs.values()):
            raise ApiError(422, "MODEL_COST", "采购成本不能为负数。")
        if item.model in seen or "::" in item.model or "::" in item.name or not item.name.isprintable():
            raise ApiError(422, "RELAY_MODEL", "模型 ID 重复或名称无效。")
        seen.add(item.model)
        if (item.unit == "image" and item.capability != "image"
                or item.unit in ("second", "video_call") and item.capability != "video"
                or item.unit == "video_call" and item.video_mode == "wan3"):
            raise ApiError(422, "RELAY_UNIT", "按张仅用于图片，按秒和分辨率按次仅用于视频，分段模式不能按分辨率计次。")
        if item.capability not in CAPABILITIES:
            item.published = False
        if item.capability != "video":
            item.video_mode = None
        if item.capability != "text":
            item.director_verified = False
            item.director_upload = False
        item.public_id = item.public_id.strip()
        if item.public_id:
            definition = (item.name, item.capability, item.unit)
            if (any(c.isspace() for c in item.public_id) or "::" in item.public_id
                    or definitions.setdefault(item.public_id, definition) != definition):
                raise ApiError(422, "MODEL_MAPPING", "公共 ID 不能有空格或双冒号，同一 ID 的名称、能力和计费单位须一致。")
        if item.published and not item.public_id:
            raise ApiError(422, "MODEL_MAPPING", "发布前请填写公共模型 ID。")
        if item.published and body.enabled:
            if item.public_id in published:
                raise ApiError(422, "MODEL_MAPPING", "同一公共模型只能启用一个发布渠道，请先取消原渠道发布。")
            published.add(item.public_id)
    prices = price_book(database)
    for model in saved["models"]:
        public_id = model.get("public_id")
        if public_id in prices and (public_id not in definitions or definitions[public_id][2] != model["unit"]):
            raise ApiError(409, "MODEL_PRICED", f"请先在价格管理清空 {public_id} 的全部售价并保存，再更改计费单位或移除最后一个关联。")
    for item in body.models:
        if item.public_id in prices and not set(prices[item.public_id]).issubset(specs(item.unit)):
            raise ApiError(409, "MODEL_PRICED", f"{item.public_id} 已有其他计费单位的售价，请核对公共 ID 和计费单位。")
    value = dict(body.model_dump(exclude={"key"}), provider=saved["provider"], endpoint=endpoint, encrypted_key=token, revision=uuid4().hex)
    previous = {m["model"]: m for m in saved["models"]}
    for item in value["models"]:
        old = previous.get(item["model"], {})
        changed = endpoint != saved["endpoint"] or any(
            old.get(k) != v for k, v in item.items() if k not in ("name", "cost", "costs", "published")
        )
        item["revision"] = uuid4().hex if changed or not old.get("revision") else old["revision"]
    database.merge(SystemSetting(key="relay:" + code, value=value))
    database.flush()
    stop_pending(database, code)
    audit(database, admin, "保存模型渠道", code)
    database.commit()
    return list_relays(database, admin)


def offerings(database):
    book = price_book(database)
    for code, channel in catalog(database).items():
        if channel["enabled"] and channel.get("encrypted_key"):
            for item in channel["models"]:
                if item.get("public_id") and item["capability"] in CAPABILITIES and (DEVELOPMENT or item["published"]):
                    prices = book.get(item["public_id"], {})
                    allowed = specs(item["unit"])
                    if item["unit"] in ("second", "video_call") and item.get("resolutions"):
                        allowed = item["resolutions"]
                    yield code, channel, {**item, "prices": {k: prices[k] for k in allowed if k in prices}}


@router.get("/relays")
def published(database: DatabaseSession, user: CurrentUser):
    route = read_setting(database, "relay-routing")
    return [{"group": code if DEVELOPMENT else "platform", "channel": channel["name"] if DEVELOPMENT else "平台",
             "studio": studio_role(code, channel, item, route),
             "model": item["model"] if DEVELOPMENT else item["public_id"], "capability": item["capability"],
             "prices": item["prices"], "unit": item["unit"], "revision": item["revision"]} for code, channel, item in offerings(database) if item["prices"]]


class Routing(BaseModel):
    glm: str = ""
    analysis: str = ""
    wan: str = ""
    image: str = ""


def ecommerce_roles(channel, item):
    if item["capability"] == "text":
        yield "analysis"
        if DEVELOPMENT or item["director_verified"]:
            yield "glm"
    if item["capability"] == "video" and item.get("video_mode"):
        yield "wan"
    if (item["capability"] == "image" and channel["provider"] == "savorheart"
            and item["model"] == SAVOR_IMAGE):
        yield "image"


def studio_role(code, channel, item, route):
    role = "analysis" if item["capability"] == "text" else "image"
    if route.get(role) == code + "::" + item["model"] and role in ecommerce_roles(channel, item):
        return item["capability"]


@router.get("/admin/relay-routing")
def routing(database: DatabaseSession, admin: Admin):
    choices = [{"id": group + "::" + item["model"], "label": channel["name"] + " · " + item["model"],
                "role": role}
               for group, channel, item in offerings(database)
               for role in ecommerce_roles(channel, item)]
    return {"choices": choices, **Routing(**read_setting(database, "relay-routing")).model_dump()}


@router.put("/admin/relay-routing")
def save_routing(body: Routing, database: DatabaseSession, admin: Admin):
    lock_catalog(database, exclusive=True)
    choices = routing(database, admin)["choices"]
    for role in ("glm", "analysis", "wan", "image"):
        selected = getattr(body, role)
        if selected and not any(c["id"] == selected and c["role"] == role for c in choices):
            raise ApiError(409, "MODEL_UNAVAILABLE", "该渠道模型已不可用，请重新选择。")
    database.merge(SystemSetting(key="relay-routing", value=body.model_dump()))
    audit(database, admin, "选择电商分析、视频和画图模型", body.model_dump_json())
    database.commit()
    return routing(database, admin)
