"""平台渠道目录。仅后台可维护密钥，画布按公开名称选择模型。"""
from typing import Literal

import httpx
from fastapi import APIRouter
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.config import DEVELOPMENT
from app.database.models import SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import model_cipher, read_setting
from app.jobs.settings import ModelRequestSettings
from app.providers.director_channel import DirectorChannel
from app.providers.endpoint import ChannelError, normalize_endpoint
from app.providers.wan3 import BASE_URL

router = APIRouter()
Provider = Literal["savorheart", "beeftv", "g7zy"]
DEFAULTS = {
    "savorheart": ("赏心", BASE_URL),
    "beeftv": ("BeefTV", "https://beeftv.cn/v1"),
    "g7zy": ("见微灵矩", "https://transefr.api.g7zy.com/v1"),
}
CAPABILITIES = ("text", "image", "video", "audio")


class Listing(BaseModel):
    model: str = Field(pattern=r"^\S+$")
    name: str = Field(pattern=r"\S")
    capability: Literal["text", "image", "video", "audio", "other"]
    unit: Literal["call", "image", "second"] = "call"
    cost: int = Field(ge=0)
    price: int = Field(ge=0)
    published: bool = False


class ChannelInput(BaseModel):
    endpoint: str
    key: SecretStr | None = None
    enabled: bool
    models: list[Listing]


def catalog(database):
    return {code: {"endpoint": endpoint, "enabled": False, "models": [],
                   **read_setting(database, "relay:" + code)} for code, (_, endpoint) in DEFAULTS.items()}


@router.get("/admin/relays")
def list_relays(database: DatabaseSession, admin: Admin):
    return [{**{k: v for k, v in row.items() if k != "encrypted_key"}, "id": code,
             "name": DEFAULTS[code][0], "configured": bool(row.get("encrypted_key"))}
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


@router.post("/admin/relays/{code}/discover")
def discover(code: Provider, body: ChannelInput, database: DatabaseSession, admin: Admin):
    endpoint, token = credentials(code, body, catalog(database)[code])
    if not token:
        raise ApiError(422, "RELAY_KEY", "请先填写密钥。")
    database.rollback()
    try:
        channel = DirectorChannel(endpoint, model_cipher().decrypt(token).decode(), "")
        return channel.list_models(httpx.Timeout(ModelRequestSettings().request_timeout_seconds))
    except ChannelError as error:
        raise ApiError(502, "RELAY_LIST", str(error)) from None


@router.put("/admin/relays/{code}")
def save(code: Provider, body: ChannelInput, database: DatabaseSession, admin: Admin):
    database.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
    database.get(SystemSetting, "relay:lock", with_for_update=True)
    rows = catalog(database)
    endpoint, token = credentials(code, body, rows[code])
    if body.enabled and not token:
        raise ApiError(422, "RELAY_KEY", "启用渠道前请配置密钥。")
    occupied = {m["name"] for k, c in rows.items() if k != code and c["enabled"]
                for m in c["models"] if m["published"]}
    seen = set()
    for item in body.models:
        item.name = item.name.strip()
        if item.model in seen or "::" in item.name or not item.name.isprintable():
            raise ApiError(422, "RELAY_MODEL", "模型 ID 重复或名称无效。")
        seen.add(item.model)
        if (item.unit == "image" and item.capability != "image"
                or item.unit == "second" and item.capability != "video"):
            raise ApiError(422, "RELAY_UNIT", "按张仅用于图片，按秒仅用于视频。")
        if item.published and body.enabled and item.capability in CAPABILITIES:
            if not item.price or item.name in occupied:
                raise ApiError(422, "RELAY_PRICE", f"{item.name} 需设置售价，并使用唯一的发布名称。")
            occupied.add(item.name)
    value = dict(body.model_dump(exclude={"key"}), endpoint=endpoint, encrypted_key=token)
    database.merge(SystemSetting(key="relay:" + code, value=value))
    audit(database, admin, "保存模型中转站", code)
    database.commit()
    return list_relays(database, admin)


def offerings(database):
    for code, channel in catalog(database).items():
        if channel["enabled"] and channel.get("encrypted_key"):
            for item in channel["models"]:
                if item["capability"] in CAPABILITIES and (DEVELOPMENT or item["published"] and item["price"]):
                    yield code, channel, item


@router.get("/relays")
def published(database: DatabaseSession, user: CurrentUser):
    return [{"group": code if DEVELOPMENT else "platform", "channel": DEFAULTS[code][0] if DEVELOPMENT else "平台",
             "model": item["model"] if DEVELOPMENT else item["name"], "capability": item["capability"],
             "price": item["price"], "unit": item["unit"]} for code, _, item in offerings(database)]
