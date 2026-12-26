from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from uuid import uuid4

from dateutil.relativedelta import relativedelta
from sqlalchemy import select, func

from app.api.errors import ApiError
from app.billing.wallets import record_movement
from app.database.messages import notify
from app.database.models import MembershipEntry as Entry, MembershipOrder as Period, MembershipPlan as Plan

BEIJING = timezone(timedelta(hours=8))


def fen(value):
    return int(value.to_integral_value(rounding=ROUND_HALF_UP))


def credit(db, owner):
    return int(db.scalar(select(func.sum(Entry.delta)).where(Entry.owner == owner)) or 0)


def periods(db, owner, now):
    return list(db.scalars(select(Period).where(Period.owner == owner, ~Period.closed, Period.ends > now)
                           .order_by(Period.starts)))


def expiry(start, terms, day):
    count = terms["duration"]
    if terms["unit"] == "天":
        return start + timedelta(days=count)
    months = count if terms["unit"] == "月" else count * 12
    return start + relativedelta(months=months, day=day)


def residual(row, now):
    total = row.ends - row.starts
    left = max(timedelta(), row.ends - max(now, row.starts))
    return Decimal(row.receipt["basis"]) * (left // timedelta(microseconds=1)) / (total // timedelta(microseconds=1))


def preview(db, wallet, plan, code, now):
    owner = wallet.user_id
    now = now.astimezone(BEIJING)
    active = periods(db, owner, now)
    last = active[-1] if active else None
    switching = last and db.get(Plan, last.plan).tier != plan.tier
    if switching and any(p.refund and p.refund["status"] == "待审核" for p in active):
        raise ApiError(409, "REFUND_PENDING", "请先处理待审核的退款申请。")
    previous = last.ends.astimezone(BEIJING) if last else None
    start = previous if last and not switching else now
    terms = plan.terms
    anchor = last.anchor if last and not switching and terms["unit"] != "天" else start.day
    try:
        end = expiry(start, terms, anchor)
    except (ValueError, OverflowError):
        raise ApiError(422, "TERM_INVALID", "套餐期限超出可用日期范围。") from None
    if terms["unit"] == "天":
        anchor = end.day
    parts = []
    total = Decimal(0)
    for row in active if switching else []:
        value = residual(row, now)
        total += value
        parts.append(dict(id=str(row.id), basis=row.receipt["basis"], amount=fen(value),
                          start=row.starts.isoformat(), end=row.ends.isoformat(),
                          remaining=(row.ends - max(row.starts, now)).total_seconds()))
    offset = fen(total)
    before = credit(db, owner)
    price = 0 if code else terms["price"]
    used = min(before + offset, price)
    cash = price - used
    receipt = dict(plan=str(plan.id), operation="换级" if switching else "续费" if last else "开通",
                   previous=previous.isoformat() if previous else None, prior=[str(p.id) for p in active],
                   basis=code.value if code else price, cash=cash, used=used, before=before, offset=offset,
                   after=before + offset - used, wallet=wallet.available_fen - cash,
                   source="会员码" if code else "钱包")
    return receipt, parts, start, end, anchor, active


def movement(db, wallet, row, kind, cash, delta, now):
    balance = credit(db, row.owner) + delta
    tx = None
    if cash:
        if wallet.available_fen + cash < 0:
            raise ApiError(422, "WALLET_INSUFFICIENT_FUNDS", "余额不足，请先充值。")
        wallet.available_fen += cash
        tx = record_movement(db, wallet, kind="refund" if cash > 0 else "consume", amount=abs(cash),
                             now=now, note=f"会员{kind} · {row.id}")
        db.flush()
    db.add(Entry(owner=row.owner, purchase=row.id, kind=kind, movement=tx.id if tx else None,
                 delta=delta, balance=balance))


def purchase(db, wallet, plan, code, request, confirmed, now):
    receipt, parts, start, end, anchor, active = preview(db, wallet, plan, code, now)
    if confirmed != receipt:
        raise ApiError(409, "MEMBERSHIP_CHANGED", "金额或权益已变更，请重新预览后确认。")
    if parts:
        for old in active:
            old.closed = True
    if code:
        code.used_by = wallet.user_id
    row = Period(id=uuid4(), request=request, owner=wallet.user_id, plan=plan.id, starts=start, ends=end,
                 anchor=anchor, code=code.digest if code else None, receipt={**receipt, "parts": parts})
    db.add(row)
    db.flush()
    movement(db, wallet, row, "购买", -receipt["cash"], receipt["after"] - receipt["before"], now)
    title = plan.terms["name"] + "会员" + receipt["operation"] + "成功"
    notify(db, row.owner, f"member:{row.id}", "会员", title,
           f"有效期至 {end:%Y-%m-%d %H:%M}（北京时间）。", "/membership")
    return row


def reminders(db):
    from app.database.models import Message, SystemSetting
    settings = db.get(SystemSetting, "membership:reminders")
    days = settings.value["days"] if settings else [7, 3, 1, 0]
    now = datetime.now(BEIJING)
    latest = select(Period.owner, func.max(Period.ends).label("expiry")).where(
        ~Period.closed).group_by(Period.owner).subquery()
    for row in db.scalars(select(Period).join(latest, (Period.owner == latest.c.owner)
                          & (Period.ends == latest.c.expiry)).where(~Period.closed)):
        end = row.ends.astimezone(BEIJING)
        day = next((d for d in sorted(days) if (end - now).total_seconds() <= d * 86400
                    and (end - row.created).total_seconds() >= d * 86400 and (end > now or d == 0)), None)
        if day is None:
            continue
        key = f"expiry:{row.id}:{day}"
        if db.get(Message, (row.owner, key)):
            continue
        from app.billing.wallets import lock_wallet
        lock_wallet(db, row.owner)
        expiry_time = db.scalar(select(func.max(Period.ends)).where(Period.owner == row.owner, ~Period.closed))
        if expiry_time == end:
            title = "会员已到期" if not day else "会员即将到期"
            notify(db, row.owner, key, "会员", title, f"到期时间 {end:%Y-%m-%d %H:%M}（北京时间），可手动续费。",
                   "/membership")



def discounted(rule, price, units):
    base = price * units
    if not rule:
        return base
    return min(base, (base * rule["discount"] + 5000) // 10000, (rule["price"] or price) * units)


def member_price(db, owner, model, unit, resolution, price, units):
    now = datetime.now(BEIJING)
    current = db.execute(select(Period, Plan).join(Plan, Plan.id == Period.plan).where(
        Period.owner == owner, ~Period.closed, Period.starts <= now, Period.ends > now)).first()
    spec = resolution if unit in ("second", "video_call") else unit
    rules = current[1].terms["rules"] if current else []
    rule = next((r for r in rules if (r["model"], r["spec"], r["unit"]) == (model, spec, unit)), None)
    if not any(r["model"] == model and r["exclusive"] for r in rules):
        restricted = [p.terms["name"] for p in db.scalars(select(Plan).where(Plan.state.in_(["在售", "停售"])))
                      if any(r["model"] == model and r["exclusive"] for r in p.terms["rules"])]
        if restricted:
            raise ApiError(422, "MEMBER_REQUIRED", "该模型仅限以下会员等级使用：" + "、".join(sorted(set(restricted))))
    base = price * units
    total = discounted(rule, price, units)
    if total <= 0:
        raise ApiError(422, "INVALID_PRICE", "折后金额不足一分，请联系管理员检查定价。")
    return dict(base=base, saving=base-total, total=total, unit=unit, price=price,
                period=str(current[0].id) if current else None, version=str(current[1].id) if current else None)

