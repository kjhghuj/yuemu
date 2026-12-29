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
ROUTE_PATTERN = re.compile(r'(?:savorheart|beeftv|g7zy|zhipu)(?:-[\w-]+)?::[^\s"\\]+', re.I)


def public_routes(value):
    """画布与导演快照可以嵌套 JSON 字符串，选择值和上下文须使用同一个匿名编号。"""
    if isinstance(value, str) and "::" in value:
        return ROUTE_PATTERN.sub(lambda match: opaque_id(match[0]), value)
    if isinstance(value, dict):
        return {k: public_routes(v) for k, v in value.items()}
    if isinstance(value, list):
        return [public_routes(v) for v in value]
    return value


def private_markers(key: str, endpoint: str) -> tuple[str, ...]:
    host = urlsplit(endpoint).hostname
    return (*PRIVATE_NAMES, *(s.lower() for s in (key, host) if s), "bearer ")


def exposes_channel(text: str, markers=PRIVATE_NAMES) -> bool:
    lower = text.lower()
    return bool(PRIVATE_PATTERN.search(text) or any(marker in lower for marker in markers))


def public_message(text: str | None) -> str | None:
    return "服务暂时不可用，请稍后重试。" if text and exposes_channel(text) else text
