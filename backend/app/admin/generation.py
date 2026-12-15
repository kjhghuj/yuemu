import os
from typing import Literal

import httpx
from fastapi import APIRouter
from pydantic import BaseModel, Field, SecretStr, StrictBool
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.database.models import SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import (
    ENDPOINTS, LANGUAGES, MARKETS, MODELS, ChannelSettings, Director, GenerationLimits, model_cipher, read_setting,
)
from app.providers.endpoint import ChannelError, normalize_endpoint, public_address

router = APIRouter()


class ModelInfo(BaseModel):
    id: Literal["glm", "wan"]
    name: str = Field(pattern=r"\S")
    provider: str
    endpoint: str
    model: str
    enabled: StrictBool
    note: str | None = None


class ModelResponse(ModelInfo):
    api_key_masked: str | None
    default_endpoint: str
    default_model: str


class ModelUpdate(ModelInfo):
    api_key: SecretStr | None = None


class ModelInput(BaseModel):
    models: list[ModelUpdate] = Field(min_length=1)


class DirectorInput(BaseModel):
    directors: list[Director] = Field(min_length=1, max_length=1)


def _save(database: DatabaseSession, key: str, data: dict) -> None:
    database.execute(insert(SystemSetting).values(key=key, value=data).on_conflict_do_update(
        index_elements=[SystemSetting.key], set_={"value": data},
    ))


def _mask(key: str) -> str | None:
    if not key:
        return None
    return "****" + (key[-4:] if len(key) > 4 else "")


@router.get("/models")
def list_models(database: DatabaseSession) -> list[ModelResponse]:
    response = []
    for name, (provider, model) in MODELS.items():
        saved = read_setting(database, name)
        response.append(ModelResponse(
            id=name, name=saved.get("name", model), provider=provider, model=saved.get("model", model),
            endpoint=saved.get("endpoint", ENDPOINTS[name]), default_endpoint=ENDPOINTS[name], default_model=model,
            enabled=saved.get("enabled", True), note=saved.get("note"),
            api_key_masked=saved.get("mask") or _mask(os.getenv(f"YUMU_WORKER_{name.upper()}_API_KEY", "")),
        ))
    return response


@router.put("/models")
def save_models(body: ModelInput, database: DatabaseSession, admin: Admin) -> list[ModelResponse]:
    if len({item.id for item in body.models}) != len(body.models):
        raise ApiError(422, "DUPLICATE_MODEL", "请勿重复配置同一模型。")
    for item in sorted(body.models, key=lambda row: row.id):
        if item.provider != MODELS[item.id][0]:
            raise ApiError(422, "MODEL_UNSUPPORTED", "不支持该模型协议。")
        model = item.model.strip()
        if not model or not model.isprintable() or " " in model:
            raise ApiError(422, "INVALID_MODEL_ID", "请填写不含空格的模型 ID。")
        try:
            endpoint = normalize_endpoint(item.endpoint, video=item.id == "wan")
        except ChannelError as error:
            raise ApiError(422, "MODEL_ENDPOINT", str(error)) from None
        key = item.api_key.get_secret_value().strip() if item.api_key else ""
        if key and (not key.isascii() or not key.isprintable() or " " in key):
            raise ApiError(422, "INVALID_MODEL_KEY", "请检查密钥是否含有空格或非法字符。")
        if key and any(key in value for value in (item.endpoint, model, item.name, item.note or "")):
            raise ApiError(422, "INVALID_MODEL_KEY", "密钥只能填入 API Key 输入框。")
        database.execute(insert(SystemSetting).values(key=item.id, value={}).on_conflict_do_nothing())
        row = database.get(SystemSetting, item.id, with_for_update=True)
        if endpoint != row.value.get("endpoint", ENDPOINTS[item.id]):
            if not key:
                raise ApiError(422, "MODEL_KEY_REQUIRED", "切换端点时请重新填写对应的 API Key。")
            try:
                public_address(httpx.URL(endpoint))
            except ChannelError as error:
                raise ApiError(422, "MODEL_ENDPOINT", str(error)) from None
        values = {**row.value, "name": item.name, "enabled": item.enabled, "note": item.note,
                  "endpoint": endpoint, "model": model}
        if key:
            values.update(encrypted_key=model_cipher().encrypt(key.encode()).decode(), mask=_mask(key))
        row.value = values
        audit(database, admin, "更新模型渠道", item.id)
    database.flush()
    result = list_models(database)
    database.commit()
    return result


@router.get("/directors")
def list_directors(database: DatabaseSession) -> list[Director]:
    return [Director(**read_setting(database, "director"))]


@router.put("/directors")
def save_directors(body: DirectorInput, database: DatabaseSession, admin: Admin) -> list[Director]:
    director = body.directors[0]
    if set(director.languages) - LANGUAGES.keys() or set(director.markets) - MARKETS.keys():
        raise ApiError(422, "DIRECTOR_OPTIONS_INVALID", "请使用已支持的市场和语言。")
    _save(database, "director", director.model_dump())
    audit(database, admin, "保存导演设置", director.id)
    database.commit()
    return body.directors


@router.get("/limits")
def get_limits(database: DatabaseSession) -> GenerationLimits:
    return GenerationLimits(**read_setting(database, "limits"))


@router.get("/channels")
def get_channels(database: DatabaseSession) -> ChannelSettings:
    return ChannelSettings(**read_setting(database, "channels"))


@router.put("/channels")
def set_channels(body: ChannelSettings, database: DatabaseSession, admin: Admin) -> ChannelSettings:
    _save(database, "channels", body.model_dump())
    audit(database, admin, "更新渠道余额及重做费用控制", body.model_dump_json())
    database.commit()
    return body


@router.put("/limits")
def set_limits(body: GenerationLimits, database: DatabaseSession, admin: Admin) -> GenerationLimits:
    _save(database, "limits", body.model_dump())
    audit(database, admin, "修改生成并发和接单限制", body.model_dump_json())
    database.commit()
    return body
