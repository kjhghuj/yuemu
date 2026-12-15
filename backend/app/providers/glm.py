import json
import re
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

from app.providers.director_channel import DEFAULT_ENDPOINT, DirectorChannel
from app.providers.endpoint import ChannelError

MODEL = "glm-5.4"
CHAT_URL = DEFAULT_ENDPOINT + "/chat/completions"


class DirectorResponseError(RuntimeError):
    pass


class DirectorRejected(DirectorResponseError):
    """供应商明确拒绝请求，不能当成草案格式错误继续调用。"""


class DirectorContentFiltered(DirectorRejected):
    """供应商拦截本次内容。"""


@dataclass(frozen=True, slots=True)
class DirectorResponse:
    document: dict
    request_id: str | None
    usage: dict | None


def request_director_json(
    client: httpx.Client,
    api_key: str | DirectorChannel,
    *,
    system_prompt: str,
    instruction: str,
    video_url: str | None,
    image_urls: Sequence[str],
) -> DirectorResponse:
    channel = api_key if isinstance(api_key, DirectorChannel) else None
    key = channel.api_key if channel else api_key
    provider = "导演模型" if channel else "智谱"
    content = []
    if video_url is not None:
        content.append({"type": "video_url", "video_url": {"url": video_url}})
    content.extend({"type": "image_url", "image_url": {"url": url}} for url in image_urls)
    content.append({"type": "text", "text": f"{instruction}\n请返回 JSON 对象。"})
    payload = {
        "model": channel.model if channel else MODEL,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": content},
        ],
        "response_format": {"type": "json_object"},
        "stream": False,
    }
    try:
        response = channel.request(client.timeout, payload) if channel else client.post(
            CHAT_URL, json=payload, headers={"Authorization": f"Bearer {key}"}, follow_redirects=False
        )
        response.raise_for_status()
        body = response.json()
        choice = body["choices"][0]
        finish = choice["finish_reason"]
        if finish in ("sensitive", "content_filter") or (finish != "stop" and body.get("content_filter")):
            raise DirectorContentFiltered(f"{provider}内容审核拦截了本次导演请求。")
        if finish != "stop":
            raise DirectorResponseError(f"{provider}未返回完整的导演方案。")
        answer = choice["message"]["content"]
        if isinstance(answer, str) and key and key in answer:
            raise DirectorResponseError("导演答复含连接凭据，已拒绝。")
        document = json.loads(answer)
    except ChannelError as error:
        raise DirectorRejected(str(error)) from None
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        try:
            detail = error.response.json()["error"]
            code = str(detail.get("code", ""))
            message = detail.get("message", "")
        except (ValueError, KeyError, TypeError, AttributeError):
            code, message = "", ""
        suffix = f"（{code}）" if re.fullmatch(r"[0-9]+", code) and key not in code else ""
        if (not isinstance(message, str) or key in message or re.search(
            r"https?://|data:|bearer|[A-Za-z0-9_-]{20,}", message, re.I,
        )):
            message = ""
        cls = DirectorRejected if 400 <= status < 500 else DirectorResponseError
        raise cls(f"{provider} HTTP {status}{suffix}。{message}") from error
    except (httpx.RequestError, IndexError, KeyError, TypeError, ValueError) as error:
        raise DirectorResponseError(f"{provider}未返回可读取的导演方案。") from error

    if not isinstance(document, dict):
        raise DirectorResponseError("导演方案须为 JSON 对象。")
    request_id = body.get("request_id") or body.get("id")
    usage = body.get("usage")
    return DirectorResponse(
        document, request_id if isinstance(request_id, str) else None, usage if isinstance(usage, dict) else None
    )
