"""中转站媒体协议。只有渠道接口携带密钥，签名上传与下载各自校验地址。"""
import base64
import mimetypes
import re
from contextlib import contextmanager
from hashlib import sha256

import httpx

from app.api.errors import ApiError
from app.providers.endpoint import public_stream
from app.providers.savor_video import VIDEOS
from app.providers.wan3 import BALANCE_REJECTED, TASK_ID, VideoRejected, Wan3Client, Wan3Status, Wan3SubmissionUnknown, balance_error

SAVOR_IMAGE = "gpt-image-2.6-flare"


def duration_range(channel, resolution=None):
    if channel.get("provider") == "savorheart" and (preset := VIDEOS.get(channel.get("model"))):
        if channel["model"] == "seedance-2.6-face-t" and resolution == "1080p":
            return (5, 30)
        return preset.seconds
    spans = {
        ("savorheart", "wan-3.0"): (3, 15),
        ("beeftv", "happywan"): (2, 45),
        ("beeftv", "magi-2"): (4, 30),
        ("beeftv", "seedance-2.5-flash"): (4, 30),
        ("g7zy", "seedance_v2.5"): (4, 30),
        ("g7zy", "seedance_v2.6_flash"): (4, 30),
        ("g7zy", "seedance_v2.0_fast"): (4, 15),
        ("g7zy", "jw-happywan"): (4, 45),
    }
    return spans.get((channel.get("provider"), channel.get("model")))


def reference_modes(provider, model):
    if provider == "beeftv" and model in {"happywan", "happywan-prime"}:
        return ["frames", "reference", "audio"]
    if (provider == "savorheart" and model in VIDEOS and model.startswith(("seedance-", "happywan"))
            or provider == "g7zy" and model in {"seedance_v2.5", "seedance_v2.6_flash"}):
        return ["reference", "audio"]
    if (provider == "savorheart" and model in VIDEOS or provider == "g7zy" and model == "jw-happywan"
            or provider == "beeftv" and model in {"magi-2", "seedance-2.5-flash"}):
        return ["reference"]
    return []


def check_duration(channel, seconds, resolution=None):
    span = duration_range(channel, resolution)
    if span and not span[0] <= seconds <= span[1]:
        raise ApiError(422, "MODEL_DURATION", f"所选模型支持 {span[0]} 至 {span[1]} 秒，请调整时长或更换模型。")


class Relay(Wan3Client):
    def __init__(self, client, key, config):
        super().__init__(client, key, endpoint=config["endpoint"], model=config["model"])
        self.provider = config["provider"]
        self.unit = config.get("unit")

    def request(self, path, payload=None, **kwargs):
        method = "POST" if payload is not None or kwargs else "GET"
        with public_stream(method, self.endpoint + path, self.api_key, self.client.timeout,
                           payload, **kwargs) as r:
            r.read()
            if method == "POST" and r.is_error:
                self._check_post_error(r, video=path == "/videos")
            r.raise_for_status()
            return r

    def upload(self, data, mime, *, as_url=False):
        name = "reference" + (mimetypes.guess_extension(mime) or "." + mime.split("/")[1])
        kind = mime.split("/")[0]
        if self.provider == "savorheart":
            return self.request("/media", files={"file": (name, data, mime)}).json()["url"]
        if self.provider == "g7zy":
            slot = self.request("/videos/uploads", {"files": [{"name": name}]}).json()["files"][0]
            headers = slot.get("headers")
        else:
            slot = self.request("/media/uploads", {
                "kind": kind, "bytes": len(data), "sha256": sha256(data).hexdigest(), "mime": mime,
            }).json()
            headers = slot.get("required_headers") or {"Content-Type": mime}
        with public_stream("PUT", slot["upload_url"], "", self.client.timeout,
                           content=data, extra_headers=headers) as r:
            r.read()
            r.raise_for_status()
            if self.provider == "g7zy":
                return r.json()["reference_url" if as_url else "file_id"]
        return self.request("/media/uploads/complete", {"ticket": slot["ticket"]}).json()["url"]

    def prepare(self, media):
        try:
            return [(mime.split("/")[0], self.upload(data, mime)) for data, mime in media]
        except VideoRejected:
            raise
        except Exception as error:
            raise VideoRejected("参考文件上传失败，尚未提交生成。") from error

    def media_task(self, ref, kind, operation, prompt, references, options, frames=False):
        inputs = {"prompt": prompt}
        if references:
            inputs["references"] = [
                {"kind": k, "url": value, "role": ("first_frame" if i == 0 else "last_frame") if frames else "reference"}
                for i, (k, value) in enumerate(references)
            ]
        body = self.request("/media/tasks", {
            "task_ref": str(ref), "media_type": kind, "model": self.model, "operation": operation,
            "async": True, "input": inputs, "options": options,
        }).json()
        self.check_failure(body)
        return str(ref)

    def video(self, ref, prompt, references, options):
        seconds = int(options["seconds"])
        resolution = options.get("resolution")
        ratio = options.get("ratio")
        try:
            if self.provider == "beeftv":
                frames = options.get("mode") == "frames" and bool(references) and all(k == "image" for k, _ in references)
                operation = "image_to_video" if frames else "reference_to_video" if references else "text_to_video"
                params = {"duration": seconds, "resolution": resolution, "ratio": ratio,
                          "generate_audio": options.get("generateAudio", True)}
                return self.media_task(ref, "video", operation, prompt, references, params, frames)
            payload = {"model": self.model, "seconds": seconds, "prompt": prompt, "resolution": resolution}
            headers = {}
            if self.provider == "g7zy":
                payload.update(ratio=ratio, files=[{"file_id": value} for _, value in references])
                payload["billing_mode"] = "per_video" if self.unit in ("video_call", "call") else "per_second"
                headers["Idempotency-Key"] = str(ref)
            else:
                if self.provider == "savorheart":
                    headers["X-Client-Submission-Id"] = str(ref)
                payload["aspect_ratio"] = ratio
                for kind, value in references:
                    payload.setdefault(kind + "s", []).append(value)
                if "generateAudio" in options:
                    payload.update(generate_audio=options["generateAudio"], watermark=options.get("watermark", False))
            body = self.request("/videos", {k: v for k, v in payload.items() if v is not None}, extra_headers=headers).json()
            self.check_failure(body)
            if not TASK_ID.fullmatch(body["id"]):
                raise ValueError
            return body["id"]
        except VideoRejected:
            raise
        except Exception as error:
            raise Wan3SubmissionUnknown("视频提交回执待核查。") from error

    def images(self, prompt, media, options):
        params = {"model": self.model, "prompt": prompt, "n": options["count"]}
        if self.provider == "savorheart" and self.model == SAVOR_IMAGE and options.get("ratio"):
            params["aspect_ratio"] = options["ratio"]
        for name in ("size", "quality", "background"):
            if options.get(name):
                params[name] = options[name]
        if media:
            files = [("image" if len(media) == 1 else "image[]",
                      ("input" + (mimetypes.guess_extension(mime) or ".png"), data, mime))
                     for data, mime in media]
            body = self.request("/images/edits", data=params, files=files).json()
        else:
            body = self.request("/images/generations", params).json()
        self.check_failure(body)
        return body["data"]

    def audio(self, prompt, options):
        if self.provider == "savorheart":
            text = "\n".join(filter(None, (options.get("instructions"), prompt)))
            body = self.request("/chat/completions", {
                "model": self.model, "messages": [{"role": "user", "content": text}],
            }).json()
            content = body["choices"][0]["message"]["content"]
            urls = re.findall(r'https://[^\s<>"()]+', content)
            return [{"url": next((u for u in urls if ".mp3" in u or ".wav" in u), urls[0])}]
        params = {k: options[k] for k in ("voice", "speed", "instructions") if options.get(k)}
        if params.get("speed"):
            params["speed"] = float(params["speed"])
        if options.get("format"):
            params["response_format"] = options["format"]
        response = self.request("/audio/speech", {"model": self.model, "input": prompt, **params})
        return [{"bytes": response.content, "mime": response.headers["content-type"]}]

    def check_failure(self, body, *, polling=False):
        status = body.get("status")
        if status in (None, "error", "failed") and balance_error(body):
            if status != "failed" and (polling or body.get("id") or body.get("task_id")):
                raise Wan3SubmissionUnknown("渠道未确认任务失败。")
            raise VideoRejected(BALANCE_REJECTED)
        if status in ("failed", "cancelled", "canceled", "expired") or not status and body.get("error"):
            raise VideoRejected("生成失败，请检查输入内容或稍后重试。")

    def poll(self, task_id):
        if not TASK_ID.fullmatch(task_id):
            raise ValueError("无效任务编号。")
        prefix = "/media/tasks/" if self.provider == "beeftv" else "/videos/"
        body = self.request(prefix + task_id).json()
        self.check_failure(body, polling=True)
        if body["status"] in ("queued", "processing", "in_progress", "pending", "running"):
            return None
        if body["status"] != "completed":
            raise ValueError("任务状态待核查。")
        if self.provider == "beeftv":
            return body["outputs"]
        if self.provider == "g7zy":
            return [{"url": body.get("download_url") or body["content_url"]}]
        return [{"task": task_id}]

    @contextmanager
    def download(self, output):
        task = output.get("task")
        url = self._task_url(task) + "/content" if task else output["url"]
        key = self.api_key if task else ""
        visited = set()
        while url not in visited:
            visited.add(url)
            with public_stream("GET", url, key, self.client.timeout) as response:
                if response.has_redirect_location:
                    url = str(httpx.URL(url).join(response.headers["location"]))
                    key = ""
                    continue
                response.raise_for_status()
                yield response
                return
        raise ValueError("下载重定向循环。")

    def read_output(self, output):
        if output.get("b64_json"):
            return base64.b64decode(output["b64_json"], validate=True), "image/png"
        if "bytes" in output:
            return output["bytes"], output["mime"]
        with self.download(output) as response:
            return response.read(), response.headers.get("content-type", "")

    def get_status(self, task_id):
        try:
            outputs = self.poll(task_id)
        except VideoRejected as error:
            return Wan3Status("failed", None, str(error))
        return Wan3Status("completed" if outputs else "in_progress", None)

    def open_output(self, task_id):
        return self.download(self.poll(task_id)[0])
