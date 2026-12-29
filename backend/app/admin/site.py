from typing import Literal

from fastapi import APIRouter
from pydantic import AnyHttpUrl, BaseModel, Field, TypeAdapter, field_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.wallet import ProductResponse
from app.database.models import PriceRule, RechargeProduct, SystemSetting
from app.database.session import DatabaseSession
from app.billing.prices import automatic_prices, specs
from app.jobs.policy import lock_catalog
from app.api.relays import catalog
from app.providers.privacy import exposes_channel

router = APIRouter()
public = APIRouter(tags=["站点"])
web_url = TypeAdapter(AnyHttpUrl)


def https_url(value: str) -> str:
    url = web_url.validate_python(value)
    if url.scheme != "https" or url.username or url.password:
        raise ValueError("请填写不含凭据的 HTTPS 地址。")
    return str(url)


class Site(BaseModel):
    logo_url: str | None = None
    home_background: Literal["video", "animation"] = "video"
    support_contact: str | None = None

    @field_validator("logo_url")
    @classmethod
    def validate_logo(cls, value: str | None) -> str | None:
        return https_url(value) if value else None


class SiteProduct(ProductResponse):
    @field_validator("purchase_url")
    @classmethod
    def validate_link(cls, value: str) -> str:
        return https_url(value) if value else ""


class AdminSite(Site):
    products: list[SiteProduct]


class Price(BaseModel):
    model_id: str = Field(pattern=r"^\S+$")
    resolution: str
    mode: Literal["manual", "auto", "disabled"]
    unit_price_fen: int | None = Field(strict=True, gt=0)


class PriceInput(BaseModel):
    unit: str
    prices: list[Price]


@public.get("/site")
def get_site(database: DatabaseSession) -> Site:
    setting = database.get(SystemSetting, "site")
    return Site.model_validate(setting.value) if setting else Site()


@router.get("/site")
def get_admin_site(database: DatabaseSession) -> AdminSite:
    products = database.scalars(select(RechargeProduct).order_by(RechargeProduct.price_fen))
    return AdminSite(**get_site(database).model_dump(), products=[SiteProduct(
        id=f"product-{item.price_fen}", name=f"{item.price_fen // 100} 元兑换码", price_fen=item.price_fen,
        purchase_url=item.purchase_url or "",
    ) for item in products])


@router.put("/site")
def save_site(body: AdminSite, database: DatabaseSession, admin: Admin) -> AdminSite:
    products = list(database.scalars(select(RechargeProduct).order_by(RechargeProduct.price_fen).with_for_update()))
    links = {item.price_fen: item.purchase_url for item in body.products}
    if len(body.products) != len(products) or set(links) != {row.price_fen for row in products}:
        raise ApiError(422, "INVALID_PRODUCTS", "请提交全部面额的购买链接，可留空。")
    for row in products:
        row.purchase_url = links[row.price_fen] or None
    values = body.model_dump(exclude={"products"})
    database.execute(insert(SystemSetting).values(key="site", value=values).on_conflict_do_update(
        index_elements=[SystemSetting.key], set_={"value": values},
    ))
    audit(database, admin, "保存网站设置和购买链接")
    result = get_admin_site(database)
    database.commit()
    return result


@router.get("/prices")
def list_prices(database: DatabaseSession) -> list[Price]:
    rows = database.scalars(select(PriceRule).order_by(PriceRule.model_id, PriceRule.resolution))
    return [Price.model_validate(row, from_attributes=True) for row in rows if not exposes_channel(row.model_id)]


@router.put("/prices")
def save_prices(body: PriceInput, database: DatabaseSession, admin: Admin) -> list[Price]:
    lock_catalog(database, exclusive=True)
    prices = {price.resolution: price for price in body.prices}
    models = {price.model_id for price in body.prices}
    if len(models) != 1:
        raise ApiError(422, "INVALID_PRICES", "请按公共模型分别保存价格。")
    model = models.pop()
    channels = catalog(database).values()
    units = {m["unit"] for row in channels for m in row["models"] if m.get("public_id") == model}
    if units != {body.unit} or len(prices) != len(body.prices) or not prices.keys() <= set(specs(body.unit)):
        raise ApiError(422, "INVALID_PRICES", "模型或计费规格已变更，请刷新后再保存。")
    defaults = automatic_prices(channels, {model})
    for price in body.prices:
        if (price.mode == "manual") != (price.unit_price_fen is not None):
            raise ApiError(422, "INVALID_PRICES", "仅手动定价可填写售价，且金额必须为正数。")
        if price.mode == "auto":
            price.unit_price_fen = defaults.get((model, price.resolution))
        values = price.model_dump()
        database.execute(insert(PriceRule).values(**values).on_conflict_do_update(
            index_elements=["model_id", "resolution"],
            set_={"mode": price.mode, "unit_price_fen": price.unit_price_fen},
        ))
    audit(database, admin, "修改生成单价", model + " " + ", ".join(
        f"{k}={v.mode}:{v.unit_price_fen}" for k, v in prices.items()
    ))
    database.commit()
    return body.prices
