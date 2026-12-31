"""后台按匿名编号管理模型与价格，连接配置只能由服务端维护。"""
from decimal import Decimal
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.config import DEVELOPMENT
from app.billing.prices import price_book, purchase_cost, specs, update_automatic_prices, uses_purchase_price
from app.billing.savorheart import (
    SYNC_KEY, fetch_prices, match_price, options, pricing_url, sync_prices, tier_rates, uses_savor_pricing,
)
from app.database.models import DirectorCall, SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import lock_catalog, model_cipher, read_setting
from app.jobs.queue import stop_pending
from app.jobs.settings import ModelRequestSettings
from app.providers.director_channel import DirectorChannel
from app.providers.endpoint import ChannelError
from app.providers.privacy import channel_label, exposes_channel, opaque_id, private_markers
from app.providers.wan3 import BASE_URL, RESOLUTIONS
from app.providers.savor_video import VIDEOS
from app.providers.relay import SAVOR_IMAGE, duration_range, reference_modes

router = APIRouter()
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
    auto_costs: list[Literal["480p", "720p", "1080p", "call", "image"]] = []
    published: bool = False


class ChannelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cost_version: str | None = None
    enabled: bool
    models: list[Listing]

    @field_validator("models")
    @classmethod
    def check_labels(cls, models):
        for item in models:
            if any(exposes_channel(value) for value in (item.model, item.name, item.public_id)):
                raise ApiError(422, "RELAY_MODEL", "模型 ID 和名称不能包含渠道、链接或凭据信息。")
        return models


def catalog(database):
    return {row.key.removeprefix("relay:"): row.value for row in database.scalars(select(SystemSetting).where(
        SystemSetting.key.startswith("relay:"), SystemSetting.key != "relay:lock").order_by(SystemSetting.key))}


def channel_by_id(rows, identifier):
    for code, row in rows.items():
        if opaque_id(code) == identifier:
            return code, row
    raise ApiError(404, "RELAY_MISSING", "找不到该渠道。")


def model_label(model):
    return "model-" + opaque_id(model)[:16] if exposes_channel(model) else model


def listing(item):
    row = Listing.model_validate(item)
    row.model = model_label(row.model)
    if exposes_channel(row.name):
        row.name = row.model
    if exposes_channel(row.public_id):
        row.public_id, row.published = "", False
    return row


@router.get("/admin/relays")
def list_relays(database: DatabaseSession, admin: Admin):
    return [{"id": opaque_id(code), "name": channel_label(code), "enabled": row["enabled"],
             "configured": bool(row.get("encrypted_key")), "has_pricing": row["provider"] == "g7zy" or bool(pricing_url(row)),
             "can_upload": row["provider"] != "zhipu", "audio_options": row["provider"] == "beeftv",
             "cost_version": row.get("cost_version"), "models": [listing(item) for item in row["models"]]}
            for code, row in catalog(database).items()]


@router.get("/admin/relays/director-usage")
def director_usage(database: DatabaseSession, admin: Admin):
    rows = database.execute(select(
        DirectorCall.model, func.count().label("calls"),
        func.sum(DirectorCall.estimated_fen).label("estimate"),
        func.count().filter(DirectorCall.estimated_fen.is_(None)).label("unknown"),
    ).group_by(DirectorCall.model).order_by(DirectorCall.model)).mappings().all()
    return [{**row, "model": model_label(row["model"])} for row in rows]


def sync_report(report):
    if not report:
        return {}
    return {"at": report["at"], "daily": report["daily"], "matched": report["matched"],
            "updated": len(report["sales"]), "skipped": [s for s in report["skipped"] if not exposes_channel(s)]}


@router.get("/admin/relays/prices/sync")
def price_status(database: DatabaseSession, admin: Admin):
    return sync_report(read_setting(database, SYNC_KEY))


@router.post("/admin/relays/prices/sync")
def sync_model_prices(database: DatabaseSession, admin: Admin):
    report = sync_prices(database)
    audit(database, admin, "同步采购价和售价", report["at"])
    database.commit()
    return sync_report(report)


@router.get("/admin/relays/prices/suggestions")
def suggestions(public_id: str, database: DatabaseSession, admin: Admin):
    sources = {(m["model"], m["unit"], tuple(m.get("resolutions", []))) for channel in catalog(database).values()
               if uses_savor_pricing(channel) for m in channel["models"] if m.get("public_id") == public_id}
    if not sources:
        return []
    database.rollback()
    return [{k: choice[k] for k in ("ratio", "rates", "prices")}
            for item in fetch_prices() for model, unit, resolutions in sources if model == item["model"]
            for choice in options(item, unit, resolutions)]


def discover(saved):
    token = saved.get("encrypted_key")
    if not token:
        raise ApiError(422, "RELAY_KEY", "请先在服务器配置渠道。")
    try:
        channel = DirectorChannel(saved["endpoint"], model_cipher().decrypt(token).decode(), "")
        markers = private_markers(channel.api_key, channel.endpoint)
        models = channel.list_models(httpx.Timeout(ModelRequestSettings().request_timeout_seconds))
        return {model: models[model] for model in sorted(models)
                if not exposes_channel(model, markers) and model.isprintable() and not any(c.isspace() for c in model)}
    except ChannelError:
        raise ApiError(502, "RELAY_LIST", "无法更新模型，请核对服务端配置和访问权限。") from None


def video_rates(prices):
    rates = {}
    if not isinstance(prices, dict):
        return rates
    for size in specs("second"):
        price = prices.get(size)
        if not isinstance(price, dict) or price.get("currency") != "CNY":
            continue
        for unit, key in (("video_call", "per_video"), ("second", "per_second")):
            value = price.get(key)
            if type(value) not in (int, float) or value <= 0:
                continue
            fen = Decimal(str(value)) * 100
            if not fen.is_finite() or fen != int(fen):
                return {}
            rates.setdefault(unit, {})[size] = int(fen)
    return rates


def apply_model_defaults(row, official, price):
    if official and row.model == SAVOR_IMAGE:
        row.capability = "image"
        if row.name == row.model:
            row.name = "商品图 Flare"
    elif row.cost is None and not row.costs:
        if official and (preset := VIDEOS.get(row.model)):
            row.capability, row.video_mode = "video", "happywan"
            row.unit, row.resolutions = preset.unit, list(preset.sizes)
            if row.name == row.model:
                suffix = "（按次）" if preset.unit == "video_call" else ""
                row.name = f"{preset.series} {preset.variant}{suffix}"
        elif price and "openai-video" in price["endpoints"] and len(price["variants"]) <= 1:
            expression = (price["variants"] or [price])[0]["expression"]
            for unit in ("second", "video_call"):
                rates = tier_rates(expression, unit)
                sizes = [size for size in specs(unit) if size in rates]
                if sizes:
                    row.capability, row.unit, row.resolutions = "video", unit, sizes
                    break
        elif price and "image-generation" in price["endpoints"]:
            row.capability = "image"
            if match_price(price, {"capability": "image", "unit": "image"}):
                row.unit = "image"


def price_preview(item):
    # 上游分组名、插件名和计费表达式均可能带有站点信息，只给页面数值。
    rules = item["variants"] or [item]
    return {"model": item["model"], "groups": list(item["groups"].values()),
            "price": item["price"], "ratio": item["ratio"], "completion": item["completion"],
            "tiers": [{"rates": rates, "unit": unit} for rule in rules for unit in ("second", "video_call")
                      if (rates := tier_rates(rule["expression"], unit))]}


@router.post("/admin/relays/{identifier}/update-models")
def update_models(identifier: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    _, channel = channel_by_id(catalog(database), identifier)
    database.rollback()
    available = discover(channel)
    official = channel["provider"] == "savorheart" and channel["endpoint"] == BASE_URL
    prices, price_error = {}, ""
    url = pricing_url(channel)
    inline_prices = channel["provider"] == "g7zy" and not url
    if url:
        try:
            prices = {p["model"]: p for p in fetch_prices(url)}
        except ApiError:
            price_error = "无法更新采购价，请核对服务端配置。"

    existing = {m.model: m for m in body.models}
    added, missing = [], []
    linked = filled = classified = 0
    for model in available:
        row = existing.get(model)
        if row is None:
            row = Listing(model=model, name=model, capability="other")
            added.append(row)
        price = prices.get(model)
        rates = video_rates(available[model]) if inline_prices else {}
        if row.capability == "other":
            if len(rates) == 1 and row.cost is None and not row.costs:
                row.capability, row.video_mode = "video", "happywan"
                row.unit = next(iter(rates))
                row.resolutions = list(rates[row.unit])
            else:
                apply_model_defaults(row, official, price)
            classified += row.capability != "other"
        if not row.public_id:
            row.public_id = model
            linked += 1
        if not prices and not inline_prices:
            continue
        tiered = row.unit in ("second", "video_call")
        costs = row.costs if tiered else {row.unit: row.cost}
        required = row.resolutions if tiered and row.resolutions else specs(row.unit)
        if inline_prices and not set(required).issubset(rates.get(row.unit, {})):
            if available[model] or row.capability == "video":
                missing.append(model)
            continue
        automatic = [key for key in required if costs.get(key) is None or key in row.auto_costs]
        if not automatic:
            continue
        choice = {"costs": rates[row.unit]} if inline_prices else match_price(price, row.model_dump(), allow_unclassified=True)
        if not choice:
            missing.append(model)
            continue
        updates = {key: choice["costs"][key] for key in automatic}
        if all(costs.get(key) == value for key, value in updates.items()):
            continue
        row.auto_costs = automatic
        costs.update(updates)
        if not tiered:
            row.cost = costs[row.unit]
        filled += 1
    return {"models": added + body.models, "total": len(available), "linked": linked, "classified": classified,
            "filled": filled, "missing": missing, "price_error": price_error,
            "prices": [price_preview(prices[model]) for model in available if model in prices]}


@router.put("/admin/relays/{identifier}")
def save(identifier: str, body: ChannelInput, database: DatabaseSession, admin: Admin):
    database.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
    lock_catalog(database, exclusive=True)
    rows = catalog(database)
    code, saved = channel_by_id(rows, identifier)
    if saved.get("cost_version") != body.cost_version:
        raise ApiError(409, "COST_CHANGED", "渠道配置或采购价已更新，请刷新后再编辑。")
    if saved["provider"] == "zhipu" and any(m.capability not in ("text", "other") for m in body.models):
        raise ApiError(422, "MODEL_PROTOCOL", "当前渠道仅支持文本和导演模型。")
    if body.enabled and not saved.get("encrypted_key"):
        raise ApiError(422, "RELAY_KEY", "启用前请在服务器配置渠道。")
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
    originals = {model_label(m["model"]): m["model"] for m in saved["models"]}
    seen = set()
    for item in body.models:
        item.name = item.name.strip()
        item.model = originals.get(item.model, item.model)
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
        if public_id and not exposes_channel(public_id) and public_id in prices and (
                public_id not in definitions or definitions[public_id][2] != model["unit"]):
            raise ApiError(409, "MODEL_PRICED", f"请先在价格管理清空 {model_label(public_id)} 的全部售价并保存，再更改计费单位或移除最后一个关联。")
    for item in body.models:
        if item.public_id in prices and not set(prices[item.public_id]).issubset(specs(item.unit)):
            raise ApiError(409, "MODEL_PRICED", f"{item.public_id} 已有其他计费单位的售价，请核对公共 ID 和计费单位。")
    value = {**saved, **body.model_dump(), "revision": uuid4().hex}
    previous = {m["model"]: m for m in saved["models"]}
    for item in value["models"]:
        old = previous.get(item["model"], {})
        changed = any(
            old.get(k) != v for k, v in item.items() if k not in ("name", "cost", "costs", "auto_costs", "published")
        )
        item["revision"] = uuid4().hex if changed or not old.get("revision") else old["revision"]
    database.merge(SystemSetting(key="relay:" + code, value=value))
    database.flush()
    rows[code] = value
    affected = {m.get("public_id") for channel in (saved, value) for m in channel["models"]}
    update_automatic_prices(database, rows.values(), affected)
    stop_pending(database, code)
    audit(database, admin, "保存模型渠道", channel_label(code))
    database.commit()
    return list_relays(database, admin)


def offerings(database, owner=None):
    book = price_book(database)
    at_cost = uses_purchase_price(database, owner)
    for code, channel in catalog(database).items():
        if channel["enabled"] and channel.get("encrypted_key"):
            for item in channel["models"]:
                if item.get("public_id") and not exposes_channel(item["public_id"]) and item["capability"] in CAPABILITIES and (DEVELOPMENT or item["published"]):
                    prices = book.get(item["public_id"], {})
                    allowed = specs(item["unit"])
                    if item["unit"] in ("second", "video_call") and item.get("resolutions"):
                        allowed = item["resolutions"]
                    prices = {k: prices[k] for k in allowed if k in prices}
                    if at_cost:
                        prices = {k: cost for k in prices if (cost := purchase_cost(item, k)) is not None}
                    yield code, channel, {**item, "prices": prices}


def video_specs(channel, item):
    video = {"provider": channel["provider"], "model": item["model"]}
    seconds = duration_range(video)
    sizes = item.get("resolutions", [])
    return {
        "reference_modes": reference_modes(channel["provider"], item["model"]),
        "resolutions": sizes, "ratios": item.get("ratios", []), "seconds": seconds,
        "seconds_by_resolution": {
            size: span for size in (sizes or RESOLUTIONS) if (span := duration_range(video, size)) != seconds
        },
    }


@router.get("/relays")
def published(database: DatabaseSession, user: CurrentUser):
    route = read_setting(database, "relay-routing")
    return [{"group": opaque_id(code) if DEVELOPMENT else "platform", "channel": channel_label(code) if DEVELOPMENT else "平台",
             "studio": studio_role(code, channel, item, route),
             "model": item["public_id"], "capability": item["capability"],
             "prices": item["prices"], "unit": item["unit"], "revision": item["revision"],
             **(video_specs(channel, item) if item["capability"] == "video" else {})}
            for code, channel, item in offerings(database, user.id) if item["prices"]]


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


def route_choices(database):
    for group, channel, item in offerings(database):
        route = group + "::" + item["model"]
        for role in ecommerce_roles(channel, item):
            yield route, {"id": opaque_id(route), "label": channel_label(group) + " · " + item["public_id"],
                          "role": role}


@router.get("/admin/relay-routing")
def routing(database: DatabaseSession, admin: Admin):
    saved = Routing(**read_setting(database, "relay-routing")).model_dump()
    return {"choices": [choice for _, choice in route_choices(database)],
            **{role: opaque_id(route) if route else "" for role, route in saved.items()}}


@router.put("/admin/relay-routing")
def save_routing(body: Routing, database: DatabaseSession, admin: Admin):
    lock_catalog(database, exclusive=True)
    choices = {(c["role"], c["id"]): route for route, c in route_choices(database)}
    routes = {}
    for role, selected in body.model_dump().items():
        if selected and (role, selected) not in choices:
            raise ApiError(409, "MODEL_UNAVAILABLE", "该渠道模型已不可用，请重新选择。")
        routes[role] = choices[role, selected] if selected else ""
    database.merge(SystemSetting(key="relay-routing", value=routes))
    audit(database, admin, "选择电商分析、视频和画图模型")
    database.commit()
    return routing(database, admin)
