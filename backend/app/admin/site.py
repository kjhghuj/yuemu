from fastapi import APIRouter
from pydantic import AnyHttpUrl, BaseModel, Field, TypeAdapter, field_validator
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.wallet import ProductResponse
from app.database.models import PriceRule, RechargeProduct, SystemSetting
from app.database.session import DatabaseSession
from app.billing.prices import specs
from app.jobs.policy import lock_catalog
from app.api.relays import catalog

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
    announcement: str | None = None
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
    unit_price_fen: int | None = Field(strict=True, gt=0)


class PriceInput(BaseModel):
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
    return [Price.model_validate(row, from_attributes=True) for row in rows]


@router.put("/prices")
def save_prices(body: PriceInput, database: DatabaseSession, admin: Admin) -> list[Price]:
    lock_catalog(database, exclusive=True)
    prices = {price.resolution: price.unit_price_fen for price in body.prices}
    models = {price.model_id for price in body.prices}
    if len(models) != 1:
        raise ApiError(422, "INVALID_PRICES", "请按公共模型分别保存价格。")
    model = models.pop()
    units = {m["unit"] for row in catalog(database).values() for m in row["models"] if m.get("public_id") == model}
    if len(units) != 1 or len(prices) != len(body.prices) or set(prices) != set(specs(units.pop())):
        raise ApiError(422, "INVALID_PRICES", "请关联公共模型，并按当前计费单位提交所有规格。")
    database.execute(delete(PriceRule).where(PriceRule.model_id == model, PriceRule.resolution.not_in(list(prices))))
    for resolution, price in sorted(prices.items()):
        if price is None:
            database.execute(delete(PriceRule).where(PriceRule.model_id == model, PriceRule.resolution == resolution))
        else:
            database.execute(insert(PriceRule).values(model_id=model, resolution=resolution, unit_price_fen=price)
                             .on_conflict_do_update(index_elements=["model_id", "resolution"], set_={"unit_price_fen": price}))
    audit(database, admin, "修改生成单价", model + " " + ", ".join(f"{k}={v}" for k, v in prices.items()))
    database.commit()
    return body.prices
