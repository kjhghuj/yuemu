from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.relays import catalog
from app.database.models import SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import LANGUAGES, MARKETS, ChannelSettings, Director, GenerationLimits, read_setting
from app.providers.privacy import opaque_id

router = APIRouter()


class DirectorInput(BaseModel):
    directors: list[Director] = Field(min_length=1, max_length=1)


def _save(database: DatabaseSession, key: str, data: dict) -> None:
    database.execute(insert(SystemSetting).values(key=key, value=data).on_conflict_do_update(
        index_elements=[SystemSetting.key], set_={"value": data},
    ))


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
    settings = ChannelSettings(**read_setting(database, "channels"))
    settings.balances = {opaque_id(k): v for k, v in settings.balances.items()}
    return settings


@router.put("/channels")
def set_channels(body: ChannelSettings, database: DatabaseSession, admin: Admin) -> ChannelSettings:
    codes = {opaque_id(code): code for code in catalog(database)}
    if body.balances.keys() - codes.keys():
        raise ApiError(422, "CHANNEL_MISSING", "渠道已变更，请刷新。")
    data = body.model_dump()
    data["balances"] = {codes[k]: v for k, v in data["balances"].items()}
    _save(database, "channels", data)
    audit(database, admin, "更新渠道余额及重做费用控制")
    database.commit()
    return body


@router.put("/limits")
def set_limits(body: GenerationLimits, database: DatabaseSession, admin: Admin) -> GenerationLimits:
    _save(database, "limits", body.model_dump())
    audit(database, admin, "修改生成并发和接单限制", body.model_dump_json())
    database.commit()
    return body
