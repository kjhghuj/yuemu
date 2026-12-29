import secrets
from datetime import UTC, datetime
from pydantic import SecretStr, NonNegativeInt
from sqlalchemy import BigInteger, func
from sqlalchemy.dialects.postgresql import insert
from app.billing.memberships import BEIJING, expiry, discounted, credit, periods, preview, purchase, residual, fen
from app.billing.wallets import lock_wallet
from app.database.models import CanvasRun, Order, Quote, WalletTransaction, User
from app.database.models import MembershipOrder as Period, MembershipCode as Code, MembershipEntry as Entry
from app.redemption.codes import _digest, _secret
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter
from pydantic import BaseModel, Field, PositiveInt
from sqlalchemy import select, update

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.api.relays import catalog
from app.providers.privacy import exposes_channel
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
            if not model or exposes_channel(model):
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


@admin.post("/simulation")
def simulation(terms: Terms, database: DatabaseSession):
    now = datetime.now(BEIJING)
    try:
        end = expiry(now, terms.model_dump(), now.day)
    except (ValueError, OverflowError):
        raise ApiError(422, "INVALID_TERM", "请核对期限。") from None
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    rules = {(r.model, r.unit, r.spec): r.model_dump() for r in terms.rules}
    savings = {}

    def count(owner, model, unit, resolution, price, units):
        spec = resolution if unit in ("second", "video_call") else unit
        rule = rules.get((model, unit, spec))
        if rule:
            savings[owner] = savings.get(owner, 0) + price * units - discounted(rule, price, units)

    refunded = select(WalletTransaction.order_id).where(WalletTransaction.type == "refund",
                                                       WalletTransaction.order_id.is_not(None))
    for q in database.scalars(select(Quote).join(Order).where(Order.status == "settled",
            Order.finished_at >= start, Order.id.not_in(refunded))):
        unit = q.routing["sale"]["unit"]
        count(q.owner_id, q.model_id, unit, q.resolution, q.unit_price_fen, q.billable_seconds if unit == "second" else 1)
    for run in database.scalars(select(CanvasRun).where(CanvasRun.status == "completed", CanvasRun.updated_at >= start)):
        cfg = run.config
        count(run.owner_id, cfg["public_id"], cfg["unit"], run.payload["options"].get("resolution"),
              cfg["price"], cfg["units"])
        if analysis := cfg.get("analysis"):
            count(run.owner_id, analysis["public_id"], "call", None, analysis["price"], 1)
    return dict(start=now, end=end, accounts=len(savings), total=sum(savings.values()),
                covered=sum(value >= terms.price for value in savings.values()))


@admin.post("/plans")
def save(body: Edit, database: DatabaseSession, user: Admin):
    database.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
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
        database.execute(update(Plan).where(Plan.package == package, Plan.state == "停售").values(state="历史"))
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


class Batch(BaseModel):
    plan: UUID
    count: PositiveInt
    value: NonNegativeInt | None = None


@admin.post("/codes")
def issue(body: Batch, database: DatabaseSession, user: Admin):
    lock_catalog(database)
    plan = database.get(Plan, body.plan)
    if not plan or plan.state != "在售":
        raise ApiError(409, "PLAN_CHANGED", "请刷新在售套餐。")
    batch = uuid4()
    value = plan.terms["price"] if body.value is None else body.value
    secret = _secret()
    codes = ["YM-" + secrets.token_urlsafe(24) for _ in range(body.count)]
    stock = [Code(batch=batch, plan=plan.id, value=value, issuer=user.id,
                  digest=_digest(secret, code), inventory=uuid4()) for code in codes]
    database.add_all(stock)
    inventory = [row.inventory for row in stock]
    audit(database, user, f"发放会员码 {body.count} 张，每张折算 {value} 分", str(batch))
    database.commit()
    return dict(batch=batch, codes=codes, inventory=inventory)


@admin.post("/codes/{inventory}/disable")
def disable(inventory: UUID, database: DatabaseSession, user: Admin):
    row = database.scalar(select(Code).where(Code.inventory == inventory).with_for_update())
    if not row or row.used_by or row.disabled:
        raise ApiError(409, "CODE_CHANGED", "会员码已核销或已停用。")
    row.disabled = True
    audit(database, user, "停用会员码", str(inventory))
    database.commit()


class Intent(BaseModel):
    plan: UUID | None = None
    code: SecretStr | None = None


class Confirm(Intent):
    request: UUID
    receipt: dict


def checkout(body, db, owner):
    if bool(body.plan) == bool(body.code):
        raise ApiError(422, "INVALID_SELECTION", "请选择套餐或输入会员码。")
    lock_catalog(db)
    wallet = lock_wallet(db, owner)
    digest = _digest(_secret(), body.code.get_secret_value().strip()) if body.code else None
    if isinstance(body, Confirm):
        prior = db.scalar(select(Period).where(Period.owner == owner, Period.request == body.request))
        if prior:
            if (prior.code != digest or (body.plan and prior.plan != body.plan)
                    or body.receipt != {k: v for k, v in prior.receipt.items() if k != "parts"}):
                raise ApiError(409, "REQUEST_CONFLICT", "此请求编号已用于其他订单。")
            return dict(id=prior.id)
    code = db.get(Code, digest, with_for_update=True) if digest else None
    if digest and (not code or code.disabled or code.used_by):
        raise ApiError(409, "INVALID_CODE", "会员码无效、已停用或已使用。")
    plan = db.get(Plan, code.plan if code else body.plan)
    if not plan or (not code and plan.state != "在售"):
        raise ApiError(409, "PLAN_CHANGED", "套餐已变更，请重新选择。")
    now = datetime.now(UTC)
    if isinstance(body, Confirm):
        row = purchase(db, wallet, plan, code, body.request, body.receipt, now)
        result = dict(id=row.id)
        db.commit()
        return result
    receipt, parts, start, end, _, _ = preview(db, wallet, plan, code, now)
    return dict(receipt=receipt, parts=parts, start=start, end=end, terms=plan.terms)


@router.post("/preview")
def estimate(body: Intent, database: DatabaseSession, user: CurrentUser):
    return checkout(body, database, user.id)


@router.post("/confirm")
def confirm(body: Confirm, database: DatabaseSession, user: CurrentUser):
    return checkout(body, database, user.id)


@router.get("/requests/{key}")
def lookup(key: UUID, database: DatabaseSession, user: CurrentUser):
    return dict(id=database.scalar(select(Period.id).where(Period.owner == user.id, Period.request == key)))


@router.get("/identity")
def identity(database: DatabaseSession, user: CurrentUser):
    now = datetime.now(UTC)
    current = database.scalar(select(Plan).join(Period, Period.plan == Plan.id).where(
        Period.owner == user.id, ~Period.closed, Period.starts <= now, Period.ends > now))
    return current.terms if current else None


@router.get("/me")
def account(database: DatabaseSession, user: CurrentUser):
    now = datetime.now(UTC)
    active = periods(database, user.id, now)
    current = next((row for row in active if row.starts <= now), None)
    return dict(credit=credit(database, user.id), current=database.get(Plan, current.plan).terms if current else None,
                ends=active[-1].ends if active else None, plans=plans(database, True),
                last_order=active[-1].id if active else None,
                unsubscribed=bool(active and active[-1].unsubscribed_at),
                orders=orders(database, user.id), entries=list(database.scalars(
                    select(Entry).where(Entry.owner == user.id).order_by(Entry.created.desc()))))



def usage(db, owner):
    refunded = select(WalletTransaction.id).where(
        WalletTransaction.order_id == Order.id, WalletTransaction.type == "refund").exists()
    video_period = Quote.pricing["period"].astext
    video = select(
        Order.owner_id, video_period.label("period"),
        func.sum(Quote.pricing["saving"].astext.cast(BigInteger)).filter(
            Order.status == "settled", ~refunded).label("saved"),
        func.count().filter(Order.status == "frozen").label("pending"),
    ).join_from(Order, Quote, Order.quote_id == Quote.id).where(video_period.is_not(None)).group_by(
        Order.owner_id, video_period)
    pricing = CanvasRun.config["pricing"]
    canvas_period = pricing["period"].astext
    canvas = select(
        CanvasRun.owner_id, canvas_period.label("period"),
        func.sum(pricing["saving"].astext.cast(BigInteger)).filter(CanvasRun.status == "completed"),
        func.count().filter(CanvasRun.status.not_in(("completed", "failed", "cancelled", "canceled"))),
    ).where(canvas_period.is_not(None)).group_by(CanvasRun.owner_id, canvas_period)
    if owner:
        video = video.where(Order.owner_id == owner)
        canvas = canvas.where(CanvasRun.owner_id == owner)
    totals = {}
    for user, period, saved, pending in db.execute(video.union_all(canvas)):
        item = totals.setdefault((user, period), dict(saved=0, pending=0))
        item["saved"] += int(saved or 0)
        item["pending"] += pending
    return totals


def orders(db, owner=None):
    now = datetime.now(UTC)
    totals = usage(db, owner)
    query = (select(Period, Plan, User.email, Code.batch).join(Plan, Plan.id == Period.plan)
             .join(User, User.id == Period.owner).outerjoin(Code, Code.digest == Period.code))
    if owner:
        query = query.where(Period.owner == owner)
    results = []
    for row, plan, email, batch in db.execute(query.order_by(Period.created.desc())):
        state = "已结清" if row.closed else "已到期" if row.ends <= now else "待生效" if row.starts > now else "生效中"
        results.append(dict(id=row.id, owner=row.owner, email=email, terms=plan.terms, starts=row.starts,
                            ends=row.ends, state=state, receipt=row.receipt, unsubscribed_at=row.unsubscribed_at,
                            batch=batch,
                            residual=0 if row.closed else fen(residual(row, now)),
                            **totals.get((row.owner, str(row.id)), dict(saved=0, pending=0))))
    return results


@admin.get("/orders")
def history(database: DatabaseSession):
    batches = database.execute(select(Code.batch, Code.plan, Code.value, Code.issuer, func.count().label("issued"),
                                      func.count(Code.used_by).label("used"))
                               .group_by(Code.batch, Code.plan, Code.value, Code.issuer))
    stock = database.execute(select(Code.batch, Code.inventory, Code.used_by, Code.disabled))
    return dict(orders=orders(database), stock=[dict(r._mapping) for r in stock], batches=[dict(r._mapping) for r in batches],
                entries=list(database.scalars(select(Entry).order_by(Entry.created.desc()))))


class Subscription(BaseModel):
    last_order: UUID
    subscribed: bool


@router.post("/subscription")
def subscription(body: Subscription, database: DatabaseSession, user: CurrentUser):
    lock_wallet(database, user.id)
    now = datetime.now(UTC)
    active = periods(database, user.id, now)
    if not active or active[-1].id != body.last_order:
        raise ApiError(409, "MEMBERSHIP_CHANGED", "已购期次已变化，请刷新后重新确认。")
    last = active[-1]
    if body.subscribed:
        last.unsubscribed_at = None
    elif not last.unsubscribed_at:
        last.unsubscribed_at = now
    database.commit()


@admin.post("/reminders")
def configure(days: list[NonNegativeInt], database: DatabaseSession, user: Admin):
    database.merge(SystemSetting(key="membership:reminders", value={"days": sorted(set(days), reverse=True)}))
    audit(database, user, "调整会员到期提醒", str(days))
    database.commit()

