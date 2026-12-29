"""赏心公开价按分组倍率折算采购价，售价使用平台统一加价规则。"""
import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from math import isfinite

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app.api.errors import ApiError
from app.billing.prices import automatic_price, specs
from app.database.models import PriceRule, SystemSetting
from app.jobs.policy import lock_catalog, read_setting
from app.providers.endpoint import ChannelError, public_stream, validate_public_url
from app.providers.wan3 import BASE_URL

PRICING_URL = "https://www.savorheart.com/api/pricing"
SYNC_KEY = "savorheart-price-sync"
CHINA = timezone(timedelta(hours=8))


def pricing_url(channel):
    official = channel["provider"] == "savorheart" and channel["endpoint"] == BASE_URL
    return channel.get("pricing_url", PRICING_URL if official else "")


def uses_savor_pricing(channel):
    return channel["provider"] == "savorheart" and channel["endpoint"] == BASE_URL and pricing_url(channel) == PRICING_URL


def fetch_prices(url=PRICING_URL):
    try:
        with public_stream("GET", validate_public_url(url), "", httpx.Timeout(15)) as response:
            response.raise_for_status()
            response.read()
            payload = response.json()
        if not payload["success"] or not payload["data"]:
            raise ValueError
        rows = [{
            "model": item["model_name"],
            "groups": {group: payload["group_ratio"].get(group) for group in item["enable_groups"]},
            "price": item["model_price"] if item["quota_type"] == 1 else None,
            "ratio": item.get("model_ratio"),
            "completion": item.get("completion_ratio"),
            "endpoints": item.get("supported_endpoint_types", []),
            "expression": item.get("billing_expr"),
            "variants": [{"name": v["plugin_key"], "expression": v.get("billing_expr")}
                         for v in item.get("billing_plugin_variants", [])],
        } for item in payload["data"]]
        if len({row["model"] for row in rows}) != len(rows):
            raise ValueError
        for row in rows:
            if not isinstance(row["model"], str) or not isinstance(row["endpoints"], list):
                raise ValueError
            for value in (row["price"], row["ratio"], row["completion"], *row["groups"].values()):
                if value is not None and (isinstance(value, bool) or not isfinite(value) or value < 0):
                    raise ValueError
            if any(not isinstance(variant["name"], str) for variant in row["variants"]):
                raise ValueError
            for rule in (row, *row["variants"]):
                if rule["expression"] is not None and not isinstance(rule["expression"], str):
                    raise ValueError
        return rows
    except ChannelError as error:
        raise ApiError(422, "RELAY_PRICING", f"价格 API 地址无效。{error}") from None
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise ApiError(502, "RELAY_PRICING", "无法读取价格，请检查价格 API 地址和价目表格式。") from None


def tier_rates(expression, unit):
    factor = 'u("seconds") * ' if unit == "second" else ""
    tiers = re.findall(r'tier\("(\d+[pk])", ' + re.escape(factor) + r'(\d+(?:\.\d+)?)\)', expression or "")
    terms = [f'tier("{size}", {factor}{rate})' for size, rate in tiers]
    rule = "".join(f'u("resolution") == "{size}" ? {term} : '
                   for (size, _), term in zip(tiers[:-1], terms[:-1]))
    if terms and rule + terms[-1] == expression:
        return {size: Decimal(rate) for size, rate in tiers}
    return {}


def options(item, unit, resolutions=()):
    variants = item["variants"] or [{"name": item["model"], "expression": item["expression"]}]
    for variant in variants:
        expr = variant["expression"]
        if unit in ("second", "video_call"):
            rates = tier_rates(expr, unit)
            # 只同步本渠道明确支持的档位，缺少任一必需档位时整项跳过。
            required = resolutions or specs(unit)
            if not set(required).issubset(rates):
                continue
            rates = {size: rates[size] for size in required}
        elif unit == "image" and (match := re.fullmatch(
                r'\(tier\("base", fixed\((\d+(?:\.\d+)?)\)\)\) \* image_count', expr or "")):
            rates = {"image": Decimal(match[1])}
        elif unit == "call" and item["price"] and not expr:
            rates = {"call": Decimal(str(item["price"]))}
        else:
            continue
        for group, ratio in item["groups"].items():
            if not ratio:
                continue
            exact = {k: v * Decimal(str(ratio)) for k, v in rates.items()}
            costs = {k: int((v * 100).to_integral_value(rounding=ROUND_HALF_UP)) for k, v in exact.items()}
            prices = {k: automatic_price(cost) for k, cost in costs.items()}
            if min(prices.values()) > 0:
                yield dict(model=item["model"], variant=variant["name"], group=group, ratio=ratio,
                           rates=rates, costs=costs, prices=prices)


def match_price(item, model, *, allow_unclassified=False):
    if not allow_unclassified and model["capability"] == "other":
        return None
    if not item or len(item["groups"]) != 1 or len(item["variants"]) > 1:
        return None
    choice = next(options(item, model["unit"], model.get("resolutions")), None)
    if choice and min(choice["costs"].values()) > 0:
        return choice
    return None


def sync_prices(database, *, daily=False):
    started = datetime.now(CHINA).isoformat()
    last = read_setting(database, SYNC_KEY)
    if daily and last.get("at", "")[:10] == started[:10]:
        return last
    if not database.scalar(select(SystemSetting.key).where(
        SystemSetting.key.startswith("relay:"),
        SystemSetting.value["provider"].as_string() == "savorheart",
        SystemSetting.value["enabled"].as_boolean(),
        SystemSetting.value["endpoint"].as_string() == BASE_URL,
        func.coalesce(SystemSetting.value["pricing_url"].as_string(), PRICING_URL) == PRICING_URL,
    ).limit(1)):
        if daily:
            return last
        raise ApiError(422, "RELAY_PRICING", "没有启用支持自动同步价格的渠道。")
    # 拉取期间不占用目录锁。并发拉取完成后只接受更新的快照。
    database.rollback()
    prices = {row["model"]: row for row in fetch_prices()}
    database.execute(insert(SystemSetting).values(key="relay:lock", value={}).on_conflict_do_nothing())
    lock_catalog(database, exclusive=True)
    last = read_setting(database, SYNC_KEY)
    if last.get("at", "") >= started or (daily and last.get("at", "")[:10] == started[:10]):
        return last

    channels = list(database.scalars(select(SystemSetting).where(
        SystemSetting.key.startswith("relay:"), SystemSetting.key != "relay:lock")))
    sales = {}
    skipped = []
    matched = 0
    for row in channels:
        channel = row.value
        if not channel["enabled"]:
            continue
        source = uses_savor_pricing(channel)
        models = []
        for model in channel["models"]:
            name = model["model"]
            public = model.get("public_id")
            sale = None
            if source:
                if choice := match_price(prices.get(name), model):
                    costs, sale = choice["costs"], choice["prices"]
                    if model["unit"] in ("second", "video_call"):
                        model = {**model, "costs": costs}
                    else:
                        model = {**model, "cost": costs[model["unit"]]}
                    matched += 1
                    if not public:
                        skipped.append(name + " 未关联公共 ID，仅更新采购价")
                else:
                    skipped.append(name + " 无唯一可用的计费规则，保留原价")
            if public:
                sales.setdefault(public, []).append(sale)
            models.append(model)
        if source and models != channel["models"]:
            row.value = {**channel, "models": models, "cost_version": started}

    updated = {}
    for public, candidates in sorted(sales.items()):
        if not any(candidates):
            continue
        if any(value != candidates[0] for value in candidates):
            skipped.append(public + " 关联多个渠道且价格来源不一致，保留原售价")
            continue
        for size, fen in candidates[0].items():
            rule = database.get(PriceRule, (public, size))
            if rule and rule.mode != "auto":
                reason = "保留手动售价" if rule.mode == "manual" else "已停用，保持未定价"
                skipped.append(f"{public} {size} {reason}")
                continue
            if rule:
                rule.unit_price_fen = fen
            else:
                database.add(PriceRule(model_id=public, resolution=size, mode="auto", unit_price_fen=fen))
            updated.setdefault(public, {})[size] = fen
    report = dict(at=started, daily=daily, matched=matched, sales=updated, skipped=skipped)
    database.merge(SystemSetting(key=SYNC_KEY, value=report))
    return report
