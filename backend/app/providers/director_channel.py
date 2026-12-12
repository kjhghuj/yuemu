"""个人导演渠道使用 OpenAI 兼容的模型列表和多模态对话协议。"""
import socket
from dataclasses import dataclass, field
from ipaddress import ip_address

import httpx

DEFAULT_ENDPOINT = "https://open.bigmodel.cn/api/paas/v4"


class ChannelError(RuntimeError):
    pass


def normalize_endpoint(value: str) -> str:
    try:
        url = httpx.URL(value.strip())
    except (httpx.InvalidURL, ValueError):
        raise ChannelError("请检查端点地址。") from None
    if (url.scheme != "https" or not url.host or url.userinfo or url.query or url.fragment
            or "?" in value or "#" in value or "\\" in value or "%" in url.host):
        raise ChannelError("请填写公网 HTTPS 端点，不含账号、查询参数或片段。")
    return str(url).rstrip("/").removesuffix("/chat/completions").removesuffix("/models").rstrip("/")


def public_address(url: httpx.URL) -> str:
    try:
        records = socket.getaddrinfo(url.host, url.port or 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError, OverflowError):
        raise ChannelError("无法解析导演端点域名。") from None
    addresses = [ip_address(record[4][0]) for record in records]
    if not addresses or any(not addr.is_global or addr.is_multicast or addr.is_reserved for addr in addresses):
        raise ChannelError("导演端点必须使用公网 HTTPS 地址。")
    return str(addresses[0])


@dataclass(frozen=True, slots=True)
class DirectorChannel:
    endpoint: str
    api_key: str = field(repr=False)
    model: str

    def request(self, timeout: httpx.Timeout, payload: dict | None = None) -> httpx.Response:
        url = httpx.URL(self.endpoint + ("/models" if payload is None else "/chat/completions"))
        # 固定到已校验的地址，保留原主机名做 TLS 校验。各渠道独立连接，不复用 Worker 的会话。
        target = url.copy_with(host=public_address(url))
        headers = {"Host": url.netloc.decode("ascii"), "Authorization": f"Bearer {self.api_key}"}
        with httpx.Client(timeout=timeout, trust_env=False, follow_redirects=False) as client:
            return client.request(
                "GET" if payload is None else "POST", target, headers=headers, json=payload,
                extensions={"sni_hostname": url.raw_host.decode("ascii")},
            )

    def list_models(self, timeout: httpx.Timeout) -> list[str]:
        try:
            response = self.request(timeout)
            response.raise_for_status()
            rows = response.json()["data"]
            if not isinstance(rows, list):
                raise ValueError
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            hint = "请检查 API Key 和访问权限。" if status in (401, 403) else "请确认端点支持 GET /models。"
            raise ChannelError(f"获取模型失败，HTTP {status}。{hint}") from None
        except (httpx.RequestError, ValueError, KeyError, TypeError):
            raise ChannelError("无法读取模型列表，请检查端点或手动填写模型 ID。") from None
        return sorted({
            row["id"].strip() for row in rows if isinstance(row, dict)
            and isinstance(row.get("id"), str) and row["id"].strip() and self.api_key not in row["id"]
        })
