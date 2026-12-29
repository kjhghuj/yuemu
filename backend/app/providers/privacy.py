"""浏览器使用匿名编号。真实渠道、路由和连接凭据只留在服务端。"""
import hmac
import os
import re
from urllib.parse import urlsplit


def opaque_id(value: str) -> str:
    secret = os.environ["YUMU_AUTH_SECRET"].encode()
    return hmac.digest(secret, f"relay:{value}".encode(), "sha256").hex()


def channel_label(code: str) -> str:
    return "渠道 " + opaque_id(code)[:10]


PRIVATE_NAMES = ("savorheart", "赏心", "beeftv", "g7zy", "见微灵矩", "bigmodel.cn", "zhipu", "智谱")
PRIVATE_PATTERN = re.compile(r"https?://|\bbearer\s|\bsk-[\w-]+|\.[a-z]{2,}\b", re.I)


def private_markers(key: str, endpoint: str) -> tuple[str, ...]:
    host = urlsplit(endpoint).hostname
    return (*PRIVATE_NAMES, *(s.lower() for s in (key, host) if s), "bearer ")


def exposes_channel(text: str, markers=PRIVATE_NAMES) -> bool:
    lower = text.lower()
    return bool(PRIVATE_PATTERN.search(text) or any(marker in lower for marker in markers))


def public_message(text: str | None) -> str | None:
    return "服务暂时不可用，请稍后重试。" if text and exposes_channel(text) else text
