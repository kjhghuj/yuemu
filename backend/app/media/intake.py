import hashlib
import json
import math
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from PIL import Image

from app.editing.timeline import TimelineError, VideoMode, required_segment_count
from app.jobs import heavy

MIB = 1024 * 1024
MAX_VIDEO_BYTES = 512 * MIB
MAX_IMAGE_BYTES = 30 * MIB
MIN_IMAGE_SIDE = 300
MAX_IMAGE_SIDE = 6_000
MAX_PRODUCT_IMAGES = 6
MOV_INPUT = ("-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0")
TRACK_TOLERANCE_MS = 3


class MediaValidationError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class VideoInfo:
    duration_ms: int
    width: int
    height: int
    has_audio: bool
    video_index: int
    video_start_ms: int
    video_end_ms: int | None
    video_codec: str | None
    video_pixel_format: str | None
    audio_index: int | None
    audio_codec: str | None
    audio_start_ms: int | None
    audio_end_ms: int | None
    frame_rate: str | None
    video_frames: int | None
    origin_seconds: Fraction


@dataclass(frozen=True, slots=True)
class ProductImageInfo:
    format: str
    width: int
    height: int
    sha256: str


def validate_audio(path: Path, mime: str) -> int:
    demuxer = {"audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav"}.get(mime, "mov")
    inputs = MOV_INPUT if demuxer == "mov" else ("-protocol_whitelist", "file", "-f", demuxer)
    try:
        if demuxer == "mov":
            probe = heavy.run([
                "ffprobe", "-v", "error", *inputs, "-select_streams", "V", "-show_entries", "stream=index",
                "-of", "csv=p=0", "-i", str(path),
            ], capture_output=True, check=True)
            if probe.stdout.strip():
                raise MediaValidationError("请选择不含视频轨道的音频文件。")
        # 完整解码并从实际输出时间读取长度，不信任客户端或容器声明的时长。
        result = heavy.run([
            "ffmpeg", "-nostdin", "-v", "error", "-xerror", *inputs, "-i", str(path),
            "-map", "0:a:0", "-af", "asetpts=N/SR/TB", "-progress", "pipe:1", "-f", "null", "-",
        ], capture_output=True, check=True)
        times = [int(line[12:]) for line in result.stdout.splitlines()
                 if line.startswith(b"out_time_us=") and line[12:].isdigit()]
        if times and times[-1] > 0:
            return (times[-1] + 999) // 1000
    except subprocess.CalledProcessError:
        pass
    raise MediaValidationError("音频无法解码或没有有效声音轨道，请更换文件。")


def validate_source_video(path: Path, video_mode: VideoMode = "wan3") -> VideoInfo:
    return _validate_video(path, source=True, video_mode=video_mode)


def validate_encoded_video(path: Path, *, expected_ms: int | None = None) -> VideoInfo:
    return _validate_video(path, source=False, expected_ms=expected_ms)


def video_artifact_path(destination: Path) -> Path:
    destination = destination.parent.resolve(strict=True) / destination.name
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(destination)
    if destination.suffix.lower() != ".mp4":
        raise MediaValidationError("处理后的视频文件须为 MP4。")
    return destination


def media_streams(metadata: dict) -> list[dict]:
    # MOV 解复用器也能识别静态图片，封面图也会被报告为视频轨。
    brand = metadata["format"].get("tags", {}).get("major_brand", "").strip().lower()
    if brand.startswith(("3gp", "3g2")) or brand in {"mjp2", "mj2s", "avif", "avis", "heic", "mif1"}:
        raise MediaValidationError("原片须为 MP4 或 MOV 视频。")
    return [
        stream for stream in metadata["streams"]
        if stream["codec_type"] in ("video", "audio") and not stream.get("disposition", {}).get("attached_pic")
    ]


def _validate_video(path: Path, *, source: bool, video_mode: VideoMode = "wan3", expected_ms: int | None = None) -> VideoInfo:
    path = path.resolve(strict=True)
    if not 0 < path.stat().st_size <= MAX_VIDEO_BYTES:
        raise MediaValidationError("原片不能为空，且不能超过 512 MiB。")

    try:
        result = heavy.run(
            (
                "ffprobe", "-v", "error", *MOV_INPUT,
                "-show_entries", "format=start_time,duration:format_tags=major_brand"
                ":stream=index,codec_type,width,height,codec_name,pix_fmt,duration,start_time,duration_ts,start_pts,time_base,avg_frame_rate,nb_frames"
                ":stream_disposition=default,attached_pic:stream_side_data=rotation",
                "-of", "json", "-i", str(path),
            ),
            capture_output=True,
            check=True,
        )
        metadata = json.loads(result.stdout)
        container = metadata["format"]
        streams = media_streams(metadata)

        def preferred_track(kind: str) -> dict | None:
            return max(
                (stream for stream in streams if stream["codec_type"] == kind),
                key=lambda stream: (stream.get("disposition", {}).get("default", 0), -stream["index"]),
                default=None,
            )

        track = preferred_track("video")
        if track is None:
            raise MediaValidationError("原片须包含可解码的视频轨。")
        audio = preferred_track("audio")
        audio_index = audio["index"] if audio is not None else None
        duration_ms, origin, track_starts, track_ends = _source_clock(container, streams, source=source, expected_ms=expected_ms)
        width, height = track["width"], track["height"]
        if not 0 < width or not 0 < height:
            raise MediaValidationError("原片的画面尺寸无效。")
        if any(int(side.get("rotation", 0)) % 180 for side in track.get("side_data_list", ())):
            width, height = height, width
        if source:
            required_segment_count(duration_ms, video_mode)
        heavy.run(
            (
                "ffmpeg", "-nostdin", "-v", "error", "-xerror", *MOV_INPUT,
                "-i", str(path), "-map", f"0:{track['index']}", "-map", "0:a?", "-f", "null", "-",
            ),
            capture_output=True,
            check=True,
        )
    except MediaValidationError:
        raise
    except TimelineError as error:
        raise MediaValidationError(str(error)) from error
    except (subprocess.CalledProcessError, ValueError, KeyError, TypeError, ZeroDivisionError) as error:
        raise MediaValidationError("原片须为可解码的 MP4 或 MOV 视频。") from error

    return VideoInfo(
        duration_ms=duration_ms,
        width=width,
        height=height,
        has_audio=audio is not None,
        video_index=track["index"],
        video_start_ms=track_starts[track["index"]],
        video_end_ms=track_ends.get(track["index"]),
        video_codec=track.get("codec_name"),
        video_pixel_format=track.get("pix_fmt"),
        audio_index=audio_index,
        audio_codec=audio.get("codec_name") if audio is not None else None,
        audio_start_ms=track_starts.get(audio_index),
        audio_end_ms=track_ends.get(audio_index) if audio_index is not None else None,
        frame_rate=track.get("avg_frame_rate"),
        video_frames=int(track["nb_frames"]) if str(track.get("nb_frames", "")).isdigit() else None,
        origin_seconds=origin,
    )


def _source_clock(
    container: dict, streams: list[dict], *, source: bool, expected_ms: int | None = None,
) -> tuple[int, Fraction, dict[int, int], dict[int, int]]:
    def number(raw: str | int | None) -> Fraction | None:
        return None if raw in (None, "N/A") else Fraction(raw)

    def stream_time(track: dict, ticks_key: str, seconds_key: str) -> Fraction | None:
        ticks = number(track.get(ticks_key))
        time_base = number(track.get("time_base"))
        return ticks * time_base if ticks is not None and time_base is not None else number(track.get(seconds_key))

    starts = [stream_time(track, "start_pts", "start_time") for track in streams]
    origin = number(container.get("start_time"))
    if origin is None:
        origin = min((start for start in starts if start is not None), default=Fraction(0))

    start_ms: dict[int, int] = {}
    ends: dict[int, Fraction] = {}
    for track, start in zip(streams, starts):
        offset = start - origin if start is not None else Fraction(0)
        start_ms[track["index"]] = math.floor(offset * 1_000 + Fraction(1, 2))
        duration = stream_time(track, "duration_ts", "duration")
        if duration is not None and duration > 0:
            ends[track["index"]] = offset + duration

    container_duration = number(container.get("duration"))
    total = max((container_duration or Fraction(0), *ends.values()))
    if source and not 2 <= total <= 45:
        raise MediaValidationError("原片时长须为 2～45 秒。")
    if expected_ms is not None:
        if abs(math.ceil(total * 1000) - expected_ms) > TRACK_TOLERANCE_MS:
            raise MediaValidationError("导出时长与目标不符。")
    elif not 2 <= total <= 45:
        raise MediaValidationError("视频时长超出处理范围。")
    end_ms = {index: math.ceil(end * 1_000) for index, end in ends.items()}
    return math.ceil(total * 1_000), origin, start_ms, end_ms


def validate_product_images(paths: Sequence[Path]) -> tuple[ProductImageInfo, ...]:
    if not 1 <= len(paths) <= MAX_PRODUCT_IMAGES:
        raise MediaValidationError("请上传 1 到 6 张商品图片。")

    images: list[ProductImageInfo] = []
    digests: set[str] = set()
    for path in paths:
        if not 0 < path.stat().st_size <= MAX_IMAGE_BYTES:
            raise MediaValidationError("商品图片不能为空，单张不能超过 30 MiB。")
        try:
            with Image.open(path, formats=("JPEG", "PNG", "WEBP")) as image:
                width, height = image.size
                if not all(MIN_IMAGE_SIDE <= side <= MAX_IMAGE_SIDE for side in image.size):
                    raise MediaValidationError("商品图片每边须为 300 到 6000 像素。")
                if 5 * width < 2 * height or 5 * height < 2 * width:
                    raise MediaValidationError("商品图片宽高比须为 0.4 到 2.5。")
                image.load()
                image_format = image.format
        except (OSError, SyntaxError, Image.DecompressionBombError) as error:
            raise MediaValidationError("商品图片须为可解码的 JPG、PNG 或 WebP。") from error

        with path.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        if digest in digests:
            raise MediaValidationError("商品图片中有重复文件。")
        digests.add(digest)
        images.append(ProductImageInfo(image_format, width, height, digest))
    return tuple(images)
