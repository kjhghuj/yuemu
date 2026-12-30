import base64
import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from PIL import Image, ImageOps

from app.media.intake import MAX_PRODUCT_IMAGES
from app.editing.timeline import VideoMode
from app.providers.endpoint import ChannelError, public_stream

MODEL = "wan-3.0-value2"
RESOLUTIONS = ("480p", "720p", "1080p")
RATIOS = ("9:16", "16:9", "1:1", "4:3", "3:4", "21:9")
BASE_URL = "https://api.savorheart.com/v1"
TASK_ID = re.compile(r"[A-Za-z0-9_-]+")
BALANCE_REJECTED = "提交失败，请重试"
_REJECTIONS = {
    400: "视频请求未通过校验，请检查生成参数或联系管理员。",
    401: "服务验证失败，请联系管理员。",
    403: "服务拒绝访问，请联系管理员。",
    404: "请求的服务或资源不存在，请联系管理员。",
    413: "提交内容过大，请减小素材大小。",
    415: "不支持此媒体格式，请更换素材。",
    422: "请检查生成参数和参考素材。",
    429: "请求过于频繁，请稍后重试。",
}
_LOW_BALANCE = re.compile(
    r"余额不足|额度不足|账户欠费|insufficient[ _-](?:user[ _-])?(?:balance|quota|funds|credits?)\b|"
    r"not enough (?:balance|credits?)\b", re.I,
)


class Wan3Error(RuntimeError):
    pass


class Wan3SubmissionUnknown(Wan3Error):
    """提交请求已发起，但任务号未得到确认。"""


class VideoRejected(Wan3Error):
    """渠道明确拒绝本次请求，无需重复提交。"""


def balance_error(body: dict) -> bool:
    error = body.get("error")
    fields = [body.get("code"), body.get("type"), body.get("message"), body.get("error_message"), error]
    if isinstance(error, dict):
        fields.extend(error.get(key) for key in ("code", "type", "message", "user_message"))
    return any(isinstance(value, str) and _LOW_BALANCE.search(value) for value in fields)


@dataclass(frozen=True, slots=True)
class WanParameters:
    model: str
    seconds: int
    resolution: str
    aspect_ratio: str


@dataclass(frozen=True, slots=True)
class Wan3Status:
    status: str
    progress: float | None
    error: str | None = None


def product_jpegs(paths: Sequence[Path]) -> Iterator[bytes]:
    if not 1 <= len(paths) <= MAX_PRODUCT_IMAGES:
        raise ValueError("请提供 1 到 6 张已校验的商品图。")

    for path in paths:
        with Image.open(path) as original, BytesIO() as buffer:
            image = ImageOps.exif_transpose(original).convert("RGB")
            image.thumbnail((2_400, 2_400))
            image.save(buffer, "JPEG", quality=93)
            if buffer.tell() > 10_000_000:
                raise ValueError("商品图编码后超过 10 MB 上限。")
            yield buffer.getvalue()


def encode_product_references(paths: Sequence[Path]) -> tuple[str, ...]:
    return tuple("data:image/jpeg;base64," + base64.b64encode(data).decode("ascii") for data in product_jpegs(paths))


class Wan3Client:
    def __init__(self, client: httpx.Client, api_key: str, *, endpoint: str = BASE_URL, model: str = MODEL,
                 video_mode: VideoMode = "wan3"):
        self.client = client
        self.api_key = api_key
        self.endpoint = endpoint
        self.model = model
        self.video_mode = video_mode

    def submit(
        self,
        *,
        prompt: str,
        seconds: int,
        resolution: str,
        ratio: str,
        images: Sequence[str],
        silent_video_url: str,
    ) -> str:
        minimum, maximum = (2, 45) if self.video_mode == "happywan" else (3, 15)
        if not prompt.strip() or type(seconds) is not int or not minimum <= seconds <= maximum:
            raise ValueError(f"请提供已校验的导演提示词和 {minimum} 到 {maximum} 整秒的生成时长。")
        if resolution not in RESOLUTIONS or ratio not in RATIOS:
            raise ValueError("视频分辨率或画幅无效。")
        if not 1 <= len(images) <= MAX_PRODUCT_IMAGES:
            raise ValueError("请按商品主图、辅助图的顺序提供 1 到 6 张商品图。")
        reference = urlsplit(silent_video_url)
        if reference.scheme != "https" or not reference.hostname or reference.username or reference.password:
            raise ValueError("请提供已校验参考片的 HTTPS 地址。")

        payload = {
            **asdict(WanParameters(self.model, seconds, resolution, ratio)),
            "prompt": prompt,
            "images": list(images),
            "videos": [silent_video_url],
        }
        try:
            body = self._request_json("POST", f"{self.endpoint}/videos", payload)
            task_id = body.get("id")
            if not isinstance(task_id, str) or not TASK_ID.fullmatch(task_id):
                raise Wan3Error("提交响应缺少有效任务号。")
        except VideoRejected:
            raise
        except Wan3Error as error:
            raise Wan3SubmissionUnknown("视频提交结果待核查，请在供应商确认任务后恢复。") from error
        return task_id

    def get_status(self, task_id: str) -> Wan3Status:
        body = self._request_json("GET", self._task_url(task_id))
        status = body.get("status")
        if status not in ("queued", "in_progress", "completed", "failed", "cancelled", "canceled", "expired"):
            raise Wan3Error("视频服务返回未知任务状态。")
        progress = body.get("progress")
        try:
            percent = float(progress) if not isinstance(progress, bool) else None
        except (TypeError, ValueError, OverflowError):
            percent = None
        if percent is not None and not 0 <= percent <= 100:
            percent = None
        reason = BALANCE_REJECTED if status == "failed" and balance_error(body) else None
        return Wan3Status(status, percent, reason)

    @contextmanager
    def open_output(self, task_id: str) -> Iterator[httpx.Response]:
        with self._stream("GET", f"{self._task_url(task_id)}/content") as response:
            response.raise_for_status()
            yield response

    def _task_url(self, task_id: str) -> str:
        if not TASK_ID.fullmatch(task_id):
            raise ValueError("视频任务号无效。")
        return f"{self.endpoint}/videos/{task_id}"

    def _stream(self, method: str, url: str, payload: dict | None = None):
        if self.endpoint != BASE_URL:
            return public_stream(method, url, self.api_key, self.client.timeout, payload)
        return self.client.stream(method, url, json=payload, follow_redirects=False,
                                  headers={"Authorization": f"Bearer {self.api_key}"})

    def _check_post_error(self, response: httpx.Response, *, video: bool = False) -> None:
        try:
            detail = response.json()
        except ValueError:
            detail = {"message": response.text} if response.headers.get("content-type", "").startswith("text/plain") else {}
        body = detail if isinstance(detail, dict) else {}
        # 有受理凭据时不能仅凭提交响应的错误码解冻并引导重试。
        if body.get("id") or body.get("task_id") or body.get("status") in (
            "queued", "processing", "in_progress", "pending", "running", "completed",
        ):
            return
        if response.status_code == 402 or balance_error(body):
            raise VideoRejected(BALANCE_REJECTED)
        if reason := _REJECTIONS.get(response.status_code):
            if not video:
                raise VideoRejected("提交失败，请检查输入内容或稍后重试。")
            # 同一个 400 也可能是模型暂停服务，不向页面透传模型名、链接或错误原文。
            error = body.get("error")
            message = error.get("message") if isinstance(error, dict) else body.get("message")
            if isinstance(error, dict) and error.get("code") == "VIDEO_BILLING_MODE_UNSUPPORTED":
                reason = "当前视频模型不支持所选计费方式，请联系管理员核对按次或按秒设置。"
            if isinstance(error, dict) and error.get("code") == "VIDEO_RESOLUTION_UNSUPPORTED":
                reason = "当前视频模型不支持所选分辨率，请更换分辨率。"
            if isinstance(message, str) and message.startswith(f"当前模型 {self.model} 暂时不可用"):
                reason = "当前视频模型暂时不可用，请更换模型或稍后重试。"
            raise VideoRejected(f"{reason}未取得视频任务号（HTTP {response.status_code}）。")

    def _request_json(self, method: str, url: str, payload: dict | None = None) -> dict:
        try:
            with self._stream(method, url, payload) as response:
                response.read()
                if method == "POST" and response.is_error:
                    self._check_post_error(response)
                response.raise_for_status()
                body = response.json()
        except httpx.HTTPStatusError as error:
            raise Wan3Error(f"视频服务请求返回 HTTP {error.response.status_code}。") from None
        except (ChannelError, httpx.RequestError, ValueError):
            raise Wan3Error("视频服务暂未返回可读取的响应。") from None
        if not isinstance(body, dict):
            raise Wan3Error("视频服务返回了错误响应。")
        if method == "POST" and not body.get("id") and not body.get("task_id"):
            if body.get("status") in (None, "error", "failed") and balance_error(body):
                raise VideoRejected(BALANCE_REJECTED)
            if body.get("error") or body.get("status") == "failed":
                raise VideoRejected("提交失败，请检查输入内容或稍后重试。")
        return body
