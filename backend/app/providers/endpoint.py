"""自定义模型端点的地址校验与请求。"""
import socket
from collections.abc import Iterator
from contextlib import contextmanager
from ipaddress import ip_address

import httpx


class ChannelError(RuntimeError):
    pass


def validate_public_url(value: str) -> str:
    try:
        url = httpx.URL(value.strip())
    except (httpx.InvalidURL, ValueError):
        raise ChannelError("请检查端点地址。") from None
    if (url.scheme != "https" or not url.host or url.userinfo or url.query or url.fragment
            or "?" in value or "#" in value or "\\" in value or "%" in url.host):
        raise ChannelError("请填写公网 HTTPS 端点，不含账号、查询参数或片段。")
    return str(url)


def normalize_endpoint(value: str, *, video: bool = False) -> str:
    base = validate_public_url(value).rstrip("/").removesuffix("/models").rstrip("/")
    if video:
        return base.removesuffix("/videos").rstrip("/")
    return base.removesuffix("/chat/completions").rstrip("/")


def public_address(url: httpx.URL) -> str:
    try:
        records = socket.getaddrinfo(url.host, url.port or 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError, OverflowError):
        raise ChannelError("无法解析模型端点域名。") from None
    addresses = [ip_address(record[4][0]) for record in records]
    if not addresses or any(not addr.is_global or addr.is_multicast or addr.is_reserved for addr in addresses):
        raise ChannelError("模型端点必须使用公网 HTTPS 地址。")
    return str(addresses[0])


@contextmanager
def public_stream(method: str, address: str, key: str, timeout: httpx.Timeout,
                  payload: dict | None = None, *, extra_headers=None, **kwargs) -> Iterator[httpx.Response]:
    url = httpx.URL(address)
    if url.scheme != "https" or not url.host or url.userinfo or "%" in url.host or "\\" in address:
        raise ChannelError("需要公网 HTTPS 地址。")
    # 每次请求固定到已校验的公网地址，保留原主机名做 TLS 校验，避免跨渠道复用连接。
    target = url.copy_with(host=public_address(url))
    headers = httpx.Headers(extra_headers or {})
    for name in ("authorization", "cookie", "proxy-authorization", "content-length", "transfer-encoding", "connection"):
        headers.pop(name, None)
    headers["Host"] = url.netloc.decode("ascii")
    if key:
        headers["Authorization"] = f"Bearer {key}"
    with httpx.Client(timeout=timeout, trust_env=False, follow_redirects=False) as client:
        with client.stream(method, target, headers=headers, json=payload, **kwargs,
                           extensions={"sni_hostname": url.raw_host.decode("ascii")}) as response:
            yield response
