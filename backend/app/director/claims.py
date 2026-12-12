"""SV3.0 对口播数字与商品功效宣称的确定性校验。"""
import re

from app.editing.edit_spec import edit_text

_NUMBER = r'\d+(?:[.,]\d+)*'
_UNIT = r'(?:[%％]|美元|折|元|小时|分钟|倍|天|毫升|千克|克|厘米|毫米|ml\b|kg\b|g\b|cm\b|mm\b|hours?\b|days?\b)'
_NUM = re.compile(_NUMBER + r'(?:\s*' + _UNIT + ')?', re.I)
_UNIT_CLAIM = re.compile(_NUMBER + r'\s*' + _UNIT, re.I)
_HARD_CLAIM = re.compile(r'认证|治愈|保证|包治|销量第一|零风险|终身保修|绝对有效|免运费|免费|最低价|折扣|\b(?:certified|guaranteed|cures?|best[- ]selling|free shipping|clinically proven|risk[- ]free)\b', re.I)


_PREFIX_PRICE = re.compile(r"(?:[¥￥$€£₱฿₫]|\b(?:RM|SGD|MYR|PHP|CNY|RMB|USD|VND|THB))\s*\d+(?:[.,]\d+)*", re.I)


def _claim_missing(voice, visual, used, facts):
    # A narrow deterministic guard, not a language-model claim verifier. Other semantics
    # stay explicitly reviewable. Numbers are checked in ad copy, not camera ordinals.
    canon=lambda s: re.sub(r'\s+','',s.casefold())
    authority=canon(facts)
    if any(canon(fact) not in authority for fact in used): return True
    known_numbers={canon(x.group()) for x in _NUM.finditer(facts)}
    return (any(canon(x.group()) not in known_numbers for x in _NUM.finditer(voice)) or
            any(canon(x.group()) not in known_numbers for x in _UNIT_CLAIM.finditer(visual)) or
            any(canon(x.group()) not in authority for x in _HARD_CLAIM.finditer(voice + '\n' + visual)))


def unsupported_claim(voice: str, visual: str, used: list, facts: str) -> bool:
    if not isinstance(used, list) or len(used) > 8:
        return True
    try:
        excerpts = [edit_text(fact, 200, "核准事实", required=True).strip() for fact in used]
    except ValueError:
        return True
    def price_token(value: str) -> str:
        return "".join(value.casefold().split()).replace("￥", "¥")

    allowed_prices = {price_token(value.group()) for value in _PREFIX_PRICE.finditer(facts)}
    if any(price_token(value.group()) not in allowed_prices for value in _PREFIX_PRICE.finditer(voice + "\n" + visual)):
        return True
    return _claim_missing(voice, visual, excerpts, facts)
