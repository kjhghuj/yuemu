"""按公共模型和计费规格取成交单价，采购价来自实际渠道。"""
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.config import DEVELOPER_EMAIL, DEVELOPMENT
from app.database.models import PriceRule, User
from app.providers.wan3 import RESOLUTIONS


def specs(unit):
    return RESOLUTIONS if unit in ("second", "video_call") else (unit,)


def price_book(database):
    result = {}
    for row in database.scalars(select(PriceRule).where(PriceRule.unit_price_fen.is_not(None))):
        result.setdefault(row.model_id, {})[row.resolution] = row.unit_price_fen
    return result


def unit_price(database, public_id, unit, resolution):
    spec = resolution if unit in ("second", "video_call") else unit
    if spec not in specs(unit):
        return None
    rule = database.get(PriceRule, (public_id, spec))
    return rule.unit_price_fen if rule else None


def purchase_cost(item, resolution):
    if item["unit"] in ("second", "video_call"):
        return item.get("costs", {}).get(resolution)
    return item.get("cost")


def uses_purchase_price(database, owner):
    if not DEVELOPMENT or owner is None:
        return False
    user = database.get(User, owner)
    return bool(user and user.is_admin and not user.is_disabled and user.email == DEVELOPER_EMAIL)


def automatic_price(cost_fen):
    return int((cost_fen * Decimal("1.20")).to_integral_value(rounding=ROUND_HALF_UP))


def automatic_prices(channels, model_ids):
    costs = {}
    for channel in channels:
        if not channel["enabled"]:
            continue
        for model in channel["models"]:
            public = model.get("public_id")
            if not public or public not in model_ids or model["capability"] == "other":
                continue
            unit = model["unit"]
            sizes = model.get("resolutions") if unit in ("second", "video_call") else None
            for size in sizes or specs(unit):
                costs.setdefault((public, size), set()).add(purchase_cost(model, size))
    # 公共模型跨渠道共用售价，采购价冲突时不选取任意一个渠道。
    return {key: automatic_price(cost) if cost else None
            for key, values in costs.items() if len(values) == 1 for cost in values}


def update_automatic_prices(database, channels, model_ids):
    prices = automatic_prices(channels, model_ids)
    if not prices:
        return
    statement = insert(PriceRule).values([
        dict(model_id=model, resolution=size, mode="auto", unit_price_fen=fen)
        for (model, size), fen in prices.items()
    ])
    database.execute(statement.on_conflict_do_update(
        index_elements=[PriceRule.model_id, PriceRule.resolution],
        set_={"unit_price_fen": statement.excluded.unit_price_fen},
        where=(PriceRule.mode == "auto") & PriceRule.unit_price_fen.is_distinct_from(statement.excluded.unit_price_fen),
    ))
