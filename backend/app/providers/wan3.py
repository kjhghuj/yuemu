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
from app.providers.endpoint import ChannelError, public_stream

MODEL = "wan-3.0-value2"
RESOLUTIONS = ("480p", "720p", "1080p")
RATIOS = ("9:16", "16:9", "1:1", "4:3", "3:4", "21:9")
BASE_URL = "https://api.savorheart.com/v1"
TASK_ID = re.compile(r"[A-Za-z0-9_-]+")


class Wan3Error(RuntimeError):
    pass


class Wan3SubmissionUnknown(Wan3Error):
    """提交请求已发起，但任务号未得到确认。"""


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


def encode_product_references(paths: Sequence[Path]) -> tuple[str, ...]:
    if not 1 <= len(paths) <= MAX_PRODUCT_IMAGES:
        raise ValueError("请提供 1 到 6 张已校验的商品图。")

    images = []
    for path in paths:
        with Image.open(path) as original, BytesIO() as buffer:
            image = ImageOps.exif_transpose(original).convert("RGB")
            image.thumbnail((2_400, 2_400))
            image.save(buffer, "JPEG", quality=93)
            if buffer.tell() > 10_000_000:
                raise ValueError("商品图编码后超过 SavorHeart 的 10 MB 上限。")
            images.append("data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"))
    return tuple(images)


class Wan3Client:
    def __init__(self, client: httpx.Client, api_key: str, *, endpoint: str = BASE_URL, model: str = MODEL):
        self.client = client
        self.api_key = api_key
        self.endpoint = endpoint
        self.model = model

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
        if not prompt.strip() or type(seconds) is not int or not 3 <= seconds <= 15:
            raise ValueError("请提供已校验的导演提示词和 3 到 15 整秒的生成时长。")
        if resolution not in RESOLUTIONS or ratio not in RATIOS:
            raise ValueError("Wan3 分辨率或画幅无效。")
        if not 1 <= len(images) <= MAX_PRODUCT_IMAGES:
            raise ValueError("请按商品主图、辅助图的顺序提供 1 到 6 张商品图。")
        reference = urlsplit(silent_video_url)
        if reference.scheme != "https" or not reference.hostname or reference.username or reference.password:
            raise ValueError("请提供已校验无声参考片的 HTTPS 地址。")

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
        except Wan3Error as error:
            raise Wan3SubmissionUnknown("Wan3 提交结果待核查，请在供应商确认任务后恢复。") from error
        return task_id

    def get_status(self, task_id: str) -> Wan3Status:
        body = self._request_json("GET", self._task_url(task_id))
        status = body.get("status")
        if status not in ("queued", "in_progress", "completed", "failed", "cancelled", "canceled", "expired"):
            raise Wan3Error("SavorHeart 返回未知任务状态。")
        progress = body.get("progress")
        try:
            percent = float(progress) if not isinstance(progress, bool) else None
        except (TypeError, ValueError, OverflowError):
            percent = None
        if percent is not None and not 0 <= percent <= 100:
            percent = None
        return Wan3Status(status, percent)

    @contextmanager
    def open_output(self, task_id: str) -> Iterator[httpx.Response]:
        with self._stream("GET", f"{self._task_url(task_id)}/content") as response:
            response.raise_for_status()
            yield response

    def _task_url(self, task_id: str) -> str:
        if not TASK_ID.fullmatch(task_id):
            raise ValueError("Wan3 任务号无效。")
        return f"{self.endpoint}/videos/{task_id}"

    def _stream(self, method: str, url: str, payload: dict | None = None):
        if self.endpoint != BASE_URL:
            return public_stream(method, url, self.api_key, self.client.timeout, payload)
        return self.client.stream(method, url, json=payload, follow_redirects=False,
                                  headers={"Authorization": f"Bearer {self.api_key}"})

    def _request_json(self, method: str, url: str, payload: dict | None = None) -> dict:
        try:
            with self._stream(method, url, payload) as response:
                response.raise_for_status()
                response.read()
                body = response.json()
        except httpx.HTTPStatusError as error:
            raise Wan3Error(f"SavorHeart 请求返回 HTTP {error.response.status_code}。") from error
        except (ChannelError, httpx.RequestError, ValueError) as error:
            raise Wan3Error("SavorHeart 暂未返回可读取的响应。") from error
        if not isinstance(body, dict) or body.get("error"):
            raise Wan3Error("SavorHeart 返回了错误响应。")
        return body
