"""导演渠道使用 OpenAI 兼容的模型列表和多模态对话协议。"""
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.jobs.director import AnalysisProgress

import httpx

from app.providers.endpoint import ChannelError, public_stream

DEFAULT_ENDPOINT = "https://open.bigmodel.cn/api/paas/v4"


@dataclass(frozen=True, slots=True)
class DirectorChannel:
    endpoint: str
    api_key: str = field(repr=False)
    model: str
    progress: 'AnalysisProgress | None' = field(default=None, repr=False, compare=False)

    def request(self, timeout: httpx.Timeout, payload: dict | None = None) -> httpx.Response:
        url = self.endpoint + ("/models" if payload is None else "/chat/completions")
        with public_stream("GET" if payload is None else "POST", url, self.api_key, timeout, payload) as response:
            response.read()
            return response

    def list_models(self, timeout: httpx.Timeout) -> dict[str, dict]:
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
        return {
            row["id"].strip(): row.get("prices", {}) for row in rows if isinstance(row, dict)
            and isinstance(row.get("id"), str) and row["id"].strip() and self.api_key not in row["id"]
        }
