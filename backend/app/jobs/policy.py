import os
from typing import Annotated, Literal
from uuid import UUID

from cryptography.fernet import Fernet
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.config import DEVELOPMENT
from app.billing.prices import purchase_cost
from app.editing.timeline import VideoMode
from app.database.models import CanvasRun, CostRecord, Order, ProviderAttempt, SystemSetting, VideoJob, VideoSegment
from app.providers.glm import MODEL as GLM_MODEL
from app.providers.privacy import exposes_channel
from app.providers.wan3 import RESOLUTIONS

MARKETS = {"PH": "菲律宾", "MY": "马来西亚", "TH": "泰国", "VN": "越南", "SG": "新加坡", "": "未指定"}
LANGUAGES = {"en": "英语", "zh": "中文", "th": "泰语", "vi": "越南语", "ms": "马来语"}
MODELS = {"glm": "导演", "wan": "视频"}


class GenerationLimits(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    site_concurrency: int = Field(default=3, gt=0)
    user_concurrency: int = Field(default=1, gt=0)
    daily_budget_fen: int | None = Field(default=None, ge=0)
    director_daily_chats: int = Field(default=30, ge=0)
    director_daily_analyses: int = Field(default=10, ge=0)
    director_chat_concurrency: int = Field(default=1, gt=0)
    director_analysis_concurrency: int = Field(default=1, gt=0)
    director_daily_budget_fen: int = Field(default=10_000, ge=0)
    paused_resolutions: list[Literal["480p", "720p", "1080p"]] = []


class ChannelBalance(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    balance_fen: int
    alert_fen: int = Field(ge=0)


class RetryBudget(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    max_job_fen: int = Field(ge=0)
    unit_price_fen: dict[str, Annotated[int, Field(gt=0)]]

    @field_validator("unit_price_fen")
    @classmethod
    def complete_rates(cls, rates: dict[str, int]) -> dict[str, int]:
        if set(rates) != set(RESOLUTIONS):
            raise ValueError("请填写全部清晰度的采购单价。")
        return rates


class ChannelSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    balances: dict[str, ChannelBalance] = {}
    wan_retry: RetryBudget | None = None


class Director(BaseModel):
    id: Literal["default"] = "default"
    name: str = "SV3.0 电商导演"
    enabled: StrictBool = True
    note: str | None = None
    prompt: str = Field(default="按原片镜头和节奏展示参考商品。", pattern=r"\S")
    edit_rules: str = ""
    languages: list[str] = []
    markets: list[str] = []


def read_setting(database: Session, key: str) -> dict:
    row = database.get(SystemSetting, key)
    return row.value if row else {}


def model_cipher() -> Fernet:
    try:
        return Fernet(os.environ["YUMU_MODEL_ENCRYPTION_KEY"])
    except (KeyError, ValueError):
        raise ApiError(503, "MODEL_KEY_UNAVAILABLE", "模型密钥加密配置不可用。") from None


def missing_model_keys(keys: dict[str, str]) -> list[str]:
    return [name for name in MODELS if not keys.get(name)]


def model_key(keys: dict[str, str], name: Literal["glm", "wan"]) -> str:
    if token := keys.get(name):
        return model_cipher().decrypt(token).decode()
    raise ApiError(503, "MODEL_KEY_MISSING", f"{MODELS[name]}模型密钥尚未配置。")


def lock_catalog(database: Session, *, exclusive: bool = False) -> None:
    # 与渠道保存共用锁，先锁目录再锁订单或钱包，不跨网络调用持锁。
    database.execute(select(SystemSetting.key).where(SystemSetting.key == "relay:lock").with_for_update(read=not exclusive))


def route_active(database: Session, route) -> bool:
    group, revision, model = route
    channel = read_setting(database, "relay:" + group)
    return bool(channel.get("enabled") and channel.get("encrypted_key") and any(
        item["model"] == model and item.get("revision") == revision and (DEVELOPMENT or item["published"])
        for item in channel["models"]
    ))


def canvas_routes_active(database: Session, config: dict) -> bool:
    routes = [config]
    if "analysis" in config and "design" not in config:
        routes.append(config["analysis"])
    return all(route_active(database, (cfg["group"], cfg["revision"], cfg["model"])) for cfg in routes)


def channel_token(database: Session, group: str, endpoint: str) -> str:
    channel = read_setting(database, "relay:" + group)
    if channel.get("endpoint") != endpoint or not channel.get("encrypted_key"):
        raise ApiError(409, "CHANNEL_CHANGED", "原渠道地址或密钥已失效，请核对渠道任务。")
    return channel["encrypted_key"]


def today_model_cost(database: Session) -> int:
    start = func.date_trunc("day", func.now(), "Asia/Shanghai")
    director = select(func.sum(CostRecord.director_fen)).join(Order).where(Order.finished_at >= start)
    wan = (select(func.sum(ProviderAttempt.cost_fen)).join(VideoSegment).join(VideoJob).join(Order)
           .where(Order.finished_at >= start))
    return int(database.scalar(select(
        func.coalesce(director.scalar_subquery(), 0) + func.coalesce(wan.scalar_subquery(), 0)
    )))


def today_direct_cost(database: Session) -> int:
    # 画布任务单独结算。只把电商直接生成的采购估算计入接单预算。
    start = func.date_trunc("day", func.now(), "Asia/Shanghai")
    cost = CanvasRun.config["cost"].as_integer() * CanvasRun.config["units"].as_integer()
    return database.scalar(select(func.sum(cost)).where(
        CanvasRun.config["yumu"].as_boolean().is_(True), CanvasRun.status == "completed", CanvasRun.updated_at >= start,
    )) or 0


def video_resolutions(database: Session, limits: GenerationLimits) -> list[str]:
    if limits.daily_budget_fen is not None and today_model_cost(database) + today_direct_cost(database) >= limits.daily_budget_fen:
        return []
    return [r for r in RESOLUTIONS if r not in limits.paused_resolutions]


def generation_options(database: Session, selection=None) -> tuple[Director, list[str], dict]:
    settings = dict(database.execute(
        select(SystemSetting.key, SystemSetting.value)
        .where(SystemSetting.key.in_(["limits", "director"]))
    ).all())
    limits = GenerationLimits(**settings.get("limits", {}))
    director = Director(**settings.get("director", {}))
    models = {key: {} for key in MODELS}
    route = {**read_setting(database, "relay-routing"), **(selection or {})}
    for role, capability in (("glm", "text"), ("wan", "video")):
        if not route.get(role):
            continue
        group, _, model = route[role].partition("::")
        channel = read_setting(database, "relay:" + group)
        item = next((m for m in channel.get("models", []) if m["model"] == model and m["capability"] == capability
                     and m.get("public_id") and not exposes_channel(m["public_id"]) and (role != "wan" or m.get("video_mode"))
                     and (DEVELOPMENT or m["published"]
                          and (role != "glm" or m["director_verified"]))), None)
        if not item or not channel.get("enabled") or not channel.get("encrypted_key"):
            models[role] = {"enabled": False}
            continue
        models[role] = {
            **item, "enabled": True, "group": group, "provider": channel["provider"],
            "endpoint": channel["endpoint"], "encrypted_key": channel["encrypted_key"],
            "revision": item["revision"],
        }
    resolutions = video_resolutions(database, limits) if director.enabled else []
    return director, resolutions, models


def apply_model_channel(snapshot: dict, name: str, row: dict) -> None:
    snapshot["keys"][name] = row["encrypted_key"]
    endpoint, model = row["endpoint"], row["model"]
    snapshot["routes"][name] = [row["group"], row["revision"], model]
    if name == "wan":
        snapshot["video_mode"] = row["video_mode"]
        snapshot["wan_channel"] = {"endpoint": endpoint, "model": model, "provider": row["provider"]}
        snapshot["display"] = row["public_id"]
        snapshot["sale"] = {"unit": row["unit"]}
    else:
        snapshot["director_channel"] = {"endpoint": endpoint, "model": model}
        if row.get("director_upload") and row["provider"] != "zhipu":
            snapshot["director_upload"] = row["provider"]


def generation_snapshot(database: Session, owner_id: UUID, resolution: str, market: str, language: str, selection=None) -> dict:
    director, resolutions, models = generation_options(database, selection)
    for role, label in (("glm", "导演"), ("wan", "视频")):
        if not models[role].get("group"):
            raise ApiError(409, "MODEL_UNAVAILABLE", f"请先在渠道管理中启用并选择{label}模型。")
    if resolution not in resolutions:
        raise ApiError(409, "GENERATION_PAUSED", "当前清晰度已暂停接单，请稍后再试。")
    if (market and director.markets and market not in director.markets) or (
        director.languages and language not in director.languages
    ):
        raise ApiError(422, "DIRECTOR_UNAVAILABLE", "当前导演不支持该市场或语言。")
    snapshot = {
        "instruction": "\n".join(filter(None, (director.prompt, director.edit_rules))),
        "keys": {}, "routes": {}, "selection": selection or {},
    }
    for name, row in models.items():
        apply_model_channel(snapshot, name, row)
    snapshot["purchase_fen"] = purchase_cost(models["wan"], resolution)
    retry = read_setting(database, "channels").get("wan_retry")
    if retry:
        snapshot["wan_retry"] = {
            "max_job_fen": retry["max_job_fen"], "unit_price_fen": retry["unit_price_fen"][resolution],
        }
    return snapshot
