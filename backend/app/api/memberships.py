from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter
from pydantic import BaseModel, Field, PositiveInt
from sqlalchemy import select, update

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.relays import catalog
from app.auth.session import CurrentUser
from app.billing.prices import specs, purchase_cost, unit_price
from app.database.models import MembershipPlan as Plan, SystemSetting
from app.database.session import DatabaseSession
from app.jobs.policy import lock_catalog

router = APIRouter(prefix="/membership")
admin = APIRouter(prefix="/membership")


class Rule(BaseModel):
    model: str
    spec: str
    unit: str
    discount: int = Field(gt=0, le=10000)
    price: PositiveInt | None
    exclusive: bool


class Terms(BaseModel):
    name: str
    color: str = Field(pattern=r"^#[a-fA-F0-9]{6}$")
    badge: Literal["星标", "皇冠", "钻石"]
    rank: int
    duration: PositiveInt
    unit: Literal["天", "月", "年"]
    price: PositiveInt
    rules: list[Rule]


class Edit(BaseModel):
    tier: UUID | None = None
    previous: UUID | None = None
    terms: Terms
    publish: bool


def options(db):
    result = {}
    for channel in catalog(db).values():
        for item in channel["models"]:
            model, unit = item.get("public_id"), item["unit"]
            if not model:
                continue
            for spec in specs(unit):
                price = unit_price(db, model, unit, spec)
                if price is None:
                    continue
                key = model, spec, unit
                cost = purchase_cost(item, spec)
                if key in result and (cost is None or (result[key]["cost"] or 0) >= cost):
                    continue
                result[key] = dict(model=model, spec=spec, unit=unit, base=price, cost=cost)
    return list(result.values())


def plans(db, public=False):
    rows = db.scalars(select(Plan).where(Plan.state == "在售" if public else Plan.state != "历史")
                      .order_by(Plan.created.desc()))
    return sorted(rows, key=lambda p: p.terms["rank"])


@router.get("/plans")
def available(database: DatabaseSession, user: CurrentUser):
    return plans(database, True)


@admin.get("/plans")
def manage(database: DatabaseSession):
    setting = database.get(SystemSetting, "membership:reminders")
    return dict(plans=plans(database), models=options(database),
                days=setting.value["days"] if setting else [7, 3, 1, 0])


@admin.post("/plans")
def save(body: Edit, database: DatabaseSession, user: Admin):
    lock_catalog(database, exclusive=True)
    terms = body.terms.model_dump()
    old = database.get(Plan, body.previous, with_for_update=True) if body.previous else None
    if body.previous and (not old or old.state == "历史"):
        raise ApiError(409, "VERSION_CHANGED", "套餐版本已变化，请刷新。")
    if not terms["name"].strip():
        raise ApiError(422, "NAME_REQUIRED", "请填写等级名称。")
    valid = {(m["model"], m["spec"], m["unit"]) for m in options(database)}
    keys = {(r.model, r.spec, r.unit) for r in body.terms.rules}
    if not keys <= valid or len(keys) != len(body.terms.rules):
        raise ApiError(422, "INVALID_RULE", "请检查是否存在重复或未定价的规格。")
    tier = old.tier if old else body.tier or uuid4()
    package = old.package if old else uuid4()
    if body.publish:
        for prior in database.scalars(select(Plan).where(Plan.tier == tier, Plan.state == "在售")):
            prior.state = "历史"
            if prior.package != package:
                shared = {k: terms[k] for k in ("name", "color", "badge", "rank", "rules")}
                database.add(Plan(tier=tier, package=prior.package, state="在售", terms={**prior.terms, **shared}))
    if old and (old.state == "草稿" or body.publish):
        old.state = "历史"
    row = Plan(tier=tier, package=package, terms=terms, state="在售" if body.publish else "草稿")
    database.add(row)
    database.flush()
    audit(database, user, "发布会员套餐" if body.publish else "保存套餐草稿", str(row.id))
    database.commit()


@admin.post("/plans/{key}/stop")
def stop(key: UUID, database: DatabaseSession, user: Admin, whole: bool = False):
    lock_catalog(database, exclusive=True)
    row = database.get(Plan, key)
    if not row or row.state != "在售":
        raise ApiError(409, "PLAN_CHANGED", "套餐不在售。")
    database.execute(update(Plan).where(Plan.state == "在售", Plan.tier == row.tier if whole else Plan.id == key)
                     .values(state="停售"))
    audit(database, user, "停售会员等级" if whole else "停售会员套餐", str(key))
    database.commit()
