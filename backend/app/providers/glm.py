import json
import re
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass

import httpx
from httpx_sse import EventSource
from pydantic_core import from_json

from app.providers.director_channel import DEFAULT_ENDPOINT, DirectorChannel
from app.providers.endpoint import ChannelError, public_stream

MODEL = "glm-5.3-flash"
CHAT_URL = DEFAULT_ENDPOINT + "/chat/completions"


class DirectorResponseError(RuntimeError):
    pass


class DirectorTransportError(DirectorResponseError):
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
    client: httpx.Client, api_key: str | DirectorChannel, *, stream: bool = False,
    stage: str = "", ordinal: int = 1, attempt: int = 1, **inputs,
) -> DirectorResponse:
    def send(channel, update=None):
        result = next(director_events(client, channel, stream=stream, emit_reply=False, update=update, **inputs))
        assert isinstance(result, DirectorResponse)
        if stage and re.search(r"https?://|data:", json.dumps(result.document, ensure_ascii=False), re.I):
            raise DirectorResponseError("导演方案包含临时链接或数据地址，请重新生成。")
        return result

    if stage and isinstance(api_key, DirectorChannel) and api_key.progress:
        return api_key.progress.run(stage, ordinal, attempt, send)
    return send(api_key)


def _safe_reply(answer: str, key: str) -> str:
    document = from_json(answer, allow_partial="trailing-strings")
    return _safe_text(document.get("reply") if isinstance(document, dict) else None, key)


def _safe_text(text, key: str, *, partial=True) -> str:
    if not isinstance(text, str):
        return ""
    lower = text.lower()
    for marker in (key.lower(), "https://", "http://", "data:", "\x00"):
        if marker and marker in lower:
            raise DirectorResponseError("导演回复包含无法保存的链接或内容。")
    if partial:
        hidden = max((i for marker in (key.lower(), "https://", "http://", "data:")
                      for i in range(1, len(marker)) if lower.endswith(marker[:i])), default=0)
        if hidden:
            return text[:-hidden]
    return text


def visible_fields(document, key: str, *, partial=True) -> dict:
    # 只透出镜头白名单。字段乱序时按同一镜头更新，跨包的链接或密钥前缀暂不显示。
    if not isinstance(document, dict):
        return {}
    segments = document.get("segments")
    draft = isinstance(segments, list) and segments and isinstance(segments[0], dict)
    rows = segments[0].get("shots") if draft else document.get("scenes")
    summary = _safe_text(document.get("summary"), key, partial=partial)
    shots = []
    for row in rows if isinstance(rows, list) else ():
        if not isinstance(row, dict):
            continue
        shot = {name: row[name] for name in ("start_ms", "end_ms") if type(row.get(name)) is int}
        for name in ("direction", "replacement") if draft else ("summary",):
            shot[name] = _safe_text(row.get(name), key, partial=partial)
        shots.append(shot)
    return {"summary": summary, "shots": shots}


def _check_finish(finish: str | None, body: dict, provider: str) -> None:
    if finish in ("sensitive", "content_filter") or (finish != "stop" and body.get("content_filter")):
        raise DirectorContentFiltered(f"{provider}内容审核拦截了本次导演请求。")
    if finish == "length":
        raise DirectorResponseError(f"{provider}输出达到长度上限，方案被截断，请精简创作要求后重试。")
    if finish != "stop":
        raise DirectorResponseError(f"{provider}未返回完整的导演方案。")


def director_events(
    client: httpx.Client,
    api_key: str | DirectorChannel,
    *,
    system_prompt: str,
    instruction: str,
    video_url: str | None,
    image_urls: Sequence[str],
    stream: bool = True,
    emit_reply: bool = True,
    update: Callable[[dict], None] | None = None,
) -> Iterator[str | DirectorResponse]:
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
        "stream": stream,
    }
    try:
        connection = public_stream(
            "POST", channel.endpoint + "/chat/completions", key, client.timeout, payload,
        ) if channel else client.stream(
            "POST", CHAT_URL, json=payload, headers={"Authorization": f"Bearer {key}"}, follow_redirects=False
        )
        with connection as response:
            if not response.is_success:
                response.read()
                response.raise_for_status()
            if stream and "text/event-stream" in response.headers.get("content-type", ""):
                answer, shown, finish, body = "", "", None, {}
                last = None
                stream_id = stream_usage = None
                for event in EventSource(response).iter_sse():
                    if event.data.strip() == "[DONE]":
                        break
                    if not event.data.strip():
                        continue
                    body = event.json()
                    if not isinstance(body, dict) or "error" in body:
                        raise DirectorTransportError(f"{provider}对话流异常中断。")
                    stream_id = body.get("request_id") or body.get("id") or stream_id
                    stream_usage = body.get("usage") or stream_usage
                    if not body.get("choices"):
                        continue
                    choice = body["choices"][0]
                    if choice.get("finish_reason"):
                        finish = choice["finish_reason"]
                        _check_finish(finish, body, provider)
                    chunk = (choice.get("delta") or {}).get("content")
                    if chunk:
                        answer += chunk
                        if update and answer.lstrip().startswith("{"):
                            fields = visible_fields(from_json(answer, allow_partial="trailing-strings"), key)
                            if fields != last:
                                update(fields)
                                last = fields
                        if emit_reply and answer.strip():
                            partial = _safe_reply(answer, key)
                            if partial.startswith(shown) and partial != shown:
                                yield partial[len(shown):]
                                shown = partial
                if not finish:
                    raise DirectorTransportError(f"{provider}未返回完整的导演方案。")
                _check_finish(finish, body, provider)
                body = {"request_id": stream_id, "usage": stream_usage}
            else:
                response.read()
                body = response.json()
                choice = body["choices"][0]
                _check_finish(choice["finish_reason"], body, provider)
                answer = choice["message"]["content"]
        if not isinstance(answer, str) or not answer.strip():
            raise DirectorResponseError(f"{provider}未返回方案正文。")
        if key and key in answer:
            raise DirectorResponseError("导演答复含连接凭据，已拒绝。")
        try:
            document = json.loads(answer)
        except json.JSONDecodeError as error:
            raise DirectorResponseError(f"{provider}返回的方案不是有效 JSON（第 {error.lineno} 行，第 {error.colno} 列）。") from None
        if key and key in json.dumps(document, ensure_ascii=False):
            raise DirectorResponseError("导演答复含连接凭据，已拒绝。")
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
        cls = DirectorRejected if 400 <= status < 500 else DirectorTransportError
        raise cls(f"{provider} HTTP {status}{suffix}。{message}") from error
    except httpx.TimeoutException as error:
        raise DirectorTransportError(f"{provider}请求超时，请稍后重试。") from error
    except httpx.RequestError as error:
        raise DirectorTransportError(f"{provider}网络请求失败，请检查渠道连接。") from error
    except (IndexError, KeyError, TypeError, ValueError, AttributeError) as error:
        raise DirectorResponseError(f"{provider}未返回可读取的导演方案。") from error

    if not isinstance(document, dict):
        raise DirectorResponseError("导演方案须为 JSON 对象。")
    request_id = body.get("request_id") or body.get("id")
    usage = body.get("usage")
    yield DirectorResponse(
        document, request_id if isinstance(request_id, str) else None, usage if isinstance(usage, dict) else None
    )
