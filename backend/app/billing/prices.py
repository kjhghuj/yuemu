"""按公共模型和计费规格取成交单价，采购价来自实际渠道。"""
from sqlalchemy import select

from app.database.models import PriceRule
from app.providers.wan3 import RESOLUTIONS


def specs(unit):
    return RESOLUTIONS if unit == "second" else (unit,)


def price_book(database):
    result = {}
    for row in database.scalars(select(PriceRule)):
        result.setdefault(row.model_id, {})[row.resolution] = row.unit_price_fen
    return result


def unit_price(database, public_id, unit, resolution):
    spec = resolution if unit == "second" else unit
    if spec not in specs(unit):
        return None
    rule = database.get(PriceRule, (public_id, spec))
    return rule.unit_price_fen if rule else None


def purchase_cost(item, resolution):
    if item["unit"] == "second":
        return item.get("costs", {}).get(resolution)
    return item.get("cost")
