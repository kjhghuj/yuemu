import json
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

MODEL = "glm-5.4"
CHAT_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions"


class DirectorResponseError(RuntimeError):
    pass


class DirectorContentFiltered(DirectorResponseError):
    """供应商拦截本次内容。"""


@dataclass(frozen=True, slots=True)
class DirectorResponse:
    document: dict
    request_id: str | None
    usage: dict | None


def request_director_json(
    client: httpx.Client,
    api_key: str,
    *,
    system_prompt: str,
    instruction: str,
    video_url: str | None,
    image_urls: Sequence[str],
) -> DirectorResponse:
    content = []
    if video_url is not None:
        content.append({"type": "video_url", "video_url": {"url": video_url}})
    content.extend({"type": "image_url", "image_url": {"url": url}} for url in image_urls)
    content.append({"type": "text", "text": f"{instruction}\n请返回 JSON 对象。"})
    payload = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": content},
        ],
        "response_format": {"type": "json_object"},
        "stream": False,
    }
    try:
        response = client.post(
            CHAT_URL, json=payload, headers={"Authorization": f"Bearer {api_key}"}, follow_redirects=False
        )
        response.raise_for_status()
        body = response.json()
        choice = body["choices"][0]
        finish = choice["finish_reason"]
        if finish in ("sensitive", "content_filter") or (finish != "stop" and body.get("content_filter")):
            raise DirectorContentFiltered("智谱内容审核拦截了本次导演请求。")
        if finish != "stop":
            raise DirectorResponseError("智谱未返回完整的导演方案。")
        answer = choice["message"]["content"]
        if isinstance(answer, str) and api_key and api_key in answer:
            raise DirectorResponseError("导演答复含连接凭据，已拒绝。")
        document = json.loads(answer)
    except httpx.HTTPStatusError as error:
        raise DirectorResponseError(f"智谱请求返回 HTTP {error.response.status_code}。") from error
    except (httpx.RequestError, IndexError, KeyError, TypeError, ValueError) as error:
        raise DirectorResponseError("智谱未返回可读取的导演方案。") from error

    if not isinstance(document, dict):
        raise DirectorResponseError("导演方案须为 JSON 对象。")
    request_id = body.get("request_id") or body.get("id")
    usage = body.get("usage")
    return DirectorResponse(
        document, request_id if isinstance(request_id, str) else None, usage if isinstance(usage, dict) else None
    )
