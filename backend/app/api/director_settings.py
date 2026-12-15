import httpx
from fastapi import APIRouter
from pydantic import BaseModel, SecretStr, ValidationError
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert

from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.database.models import DirectorChannelSetting
from app.database.session import DatabaseSession
from app.jobs.policy import model_cipher
from app.jobs.settings import ModelRequestSettings
from app.providers.director_channel import DEFAULT_ENDPOINT, DirectorChannel
from app.providers.endpoint import ChannelError, normalize_endpoint, public_address
from app.providers.glm import MODEL

router = APIRouter(prefix="/videos/director", tags=["AI 导演"])


class ChannelInput(BaseModel):
    endpoint: str
    api_key: SecretStr | None = None


class ChannelUpdate(ChannelInput):
    model: str


class ChannelInfo(BaseModel):
    endpoint: str = DEFAULT_ENDPOINT
    model: str = MODEL
    has_api_key: bool = False


def _connection(body: ChannelInput, saved: DirectorChannelSetting | None) -> DirectorChannel:
    try:
        endpoint = normalize_endpoint(body.endpoint)
    except ChannelError as error:
        raise ApiError(422, "DIRECTOR_ENDPOINT", str(error)) from None
    key = body.api_key.get_secret_value().strip() if body.api_key else ""
    if not key:
        if not saved or saved.endpoint != endpoint:
            raise ApiError(422, "DIRECTOR_KEY_REQUIRED", "请为此端点填写 API Key。")
        key = model_cipher().decrypt(saved.encrypted_key).decode()
    if not key.isascii() or not key.isprintable() or " " in key:
        raise ApiError(422, "DIRECTOR_KEY_INVALID", "请检查 API Key 是否包含空格或无效字符。")
    model = body.model.strip() if isinstance(body, ChannelUpdate) else ""
    if key in endpoint or key in model:
        raise ApiError(422, "DIRECTOR_SECRET", "请勿将 API Key 填入端点或模型名称。")
    return DirectorChannel(endpoint, key, model)


@router.get("/settings")
def read_channel(database: DatabaseSession, user: CurrentUser) -> ChannelInfo:
    saved = database.get(DirectorChannelSetting, user.id)
    return ChannelInfo(endpoint=saved.endpoint, model=saved.model, has_api_key=True) if saved else ChannelInfo()


@router.post("/models")
def list_models(body: ChannelInput, database: DatabaseSession, user: CurrentUser) -> list[str]:
    channel = _connection(body, database.get(DirectorChannelSetting, user.id))
    database.commit()
    try:
        return channel.list_models(httpx.Timeout(ModelRequestSettings().request_timeout_seconds))
    except ValidationError:
        raise ApiError(503, "DIRECTOR_UNAVAILABLE", "导演服务尚未配置。") from None
    except ChannelError as error:
        raise ApiError(502, "DIRECTOR_MODELS", str(error)) from None


@router.put("/settings")
def save_channel(body: ChannelUpdate, database: DatabaseSession, user: CurrentUser) -> ChannelInfo:
    channel = _connection(body, database.get(DirectorChannelSetting, user.id))
    if not channel.model or not channel.model.isprintable():
        raise ApiError(422, "DIRECTOR_MODEL", "请选择模型或填写模型 ID。")
    try:
        public_address(httpx.URL(channel.endpoint))
    except ChannelError as error:
        raise ApiError(422, "DIRECTOR_ENDPOINT", str(error)) from None
    values = dict(endpoint=channel.endpoint, model=channel.model,
                  encrypted_key=model_cipher().encrypt(channel.api_key.encode()).decode())
    database.execute(insert(DirectorChannelSetting).values(owner_id=user.id, **values).on_conflict_do_update(
        index_elements=[DirectorChannelSetting.owner_id], set_=values,
    ))
    database.commit()
    return ChannelInfo(endpoint=channel.endpoint, model=channel.model, has_api_key=True)


@router.delete("/settings")
def reset_channel(database: DatabaseSession, user: CurrentUser) -> ChannelInfo:
    database.execute(delete(DirectorChannelSetting).where(DirectorChannelSetting.owner_id == user.id))
    database.commit()
    return ChannelInfo()
