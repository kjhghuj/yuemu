import os
from typing import Literal

from cryptography.fernet import Fernet
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.database.models import CostRecord, Order, ProviderAttempt, SystemSetting, VideoJob, VideoSegment
from app.providers.glm import MODEL as GLM_MODEL
from app.providers.wan3 import MODEL as WAN_MODEL, RESOLUTIONS

MARKETS = {"PH": "菲律宾", "MY": "马来西亚", "TH": "泰国", "VN": "越南", "SG": "新加坡", "": "未指定"}
LANGUAGES = {"en": "英语", "zh": "中文", "th": "泰语", "vi": "越南语", "ms": "马来语"}
MODELS = {"glm": ("智谱", GLM_MODEL), "wan": ("SavorHeart", WAN_MODEL)}


class GenerationLimits(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    site_concurrency: int = Field(default=3, gt=0)
    user_concurrency: int = Field(default=1, gt=0)
    daily_budget_fen: int | None = Field(default=None, ge=0)
    paused_resolutions: list[Literal["480p", "720p", "1080p"]] = []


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


def today_model_cost(database: Session) -> int:
    start = func.date_trunc("day", func.now(), "Asia/Shanghai")
    director = select(func.sum(CostRecord.director_fen)).join(Order).where(Order.finished_at >= start)
    wan = (select(func.sum(ProviderAttempt.cost_fen)).join(VideoSegment).join(VideoJob).join(Order)
           .where(Order.finished_at >= start))
    return int(database.scalar(select(
        func.coalesce(director.scalar_subquery(), 0) + func.coalesce(wan.scalar_subquery(), 0)
    )))


def generation_options(database: Session) -> tuple[Director, list[str], dict]:
    settings = dict(database.execute(
        select(SystemSetting.key, SystemSetting.value)
        .where(SystemSetting.key.in_(["limits", "director", *MODELS]))
    ).all())
    limits = GenerationLimits(**settings.get("limits", {}))
    director = Director(**settings.get("director", {}))
    models = {key: settings.get(key, {}) for key in MODELS}
    enabled = director.enabled and all(model.get("enabled", True) for model in models.values())
    if limits.daily_budget_fen is not None and today_model_cost(database) >= limits.daily_budget_fen:
        enabled = False
    resolutions = [r for r in RESOLUTIONS if enabled and r not in limits.paused_resolutions]
    return director, resolutions, models


def generation_snapshot(database: Session, resolution: str, market: str, language: str) -> dict:
    director, resolutions, models = generation_options(database)
    if resolution not in resolutions:
        raise ApiError(409, "GENERATION_PAUSED", "当前清晰度已暂停接单，请稍后再试。")
    if (director.markets and market not in director.markets) or (
        director.languages and language not in director.languages
    ):
        raise ApiError(422, "DIRECTOR_UNAVAILABLE", "当前导演不支持该市场或语言。")
    return {
        "instruction": "\n".join(filter(None, (director.prompt, director.edit_rules))),
        "keys": {name: row["encrypted_key"] for name, row in models.items() if row.get("encrypted_key")},
    }
