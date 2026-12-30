import hashlib
import math
import os
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

from app.editing.timeline import MAX_SOURCE_MS, MIN_SEGMENT_MS, SEGMENT_LIMIT_MS, Segment
from app.jobs import heavy
from app.media.intake import (
    MOV_INPUT, TRACK_TOLERANCE_MS, MediaValidationError, VideoInfo, validate_encoded_video, video_artifact_path,
)

REFERENCE_FPS = 30
MIN_REFERENCE_SIDE = 240
MAX_REFERENCE_SIDE = 1_280
MAX_REFERENCE_BYTES = 10_000_000
PROXY_FPS = 12
MAX_PROXY_SIDE = 480
MAX_PROXY_BYTES = 5 * 1_024 * 1_024


@dataclass(frozen=True, slots=True)
class WanReference:
    path: Path
    duration_ms: int
    size_bytes: int
    sha256: str
    video_info: VideoInfo


def prepare_wan_reference(
    source: Path, source_info: VideoInfo, segment: Segment, destination: Path, *, include_audio: bool = True,
) -> WanReference:
    """按同一原片时间轴裁出视频模型使用的画面和可选音轨。"""
    start, end = segment.start_ms, segment.end_ms
    whole = segment.video_mode == "happywan"
    maximum = MAX_SOURCE_MS if whole else SEGMENT_LIMIT_MS - 1
    max_bytes = 30_000_000 if whole else MAX_REFERENCE_BYTES
    if whole and (start != 0 or end != source_info.duration_ms):
        raise MediaValidationError("全片模式的参考片必须覆盖完整原片。")
    if type(start) is not int or type(end) is not int or not MIN_SEGMENT_MS <= end - start <= maximum:
        raise MediaValidationError(f"参考片时长须在 2 秒至 {maximum / 1000:g} 秒之间。")
    destination = video_artifact_path(destination)
    frame_filter = (
        f"{_contain_picture(MAX_REFERENCE_SIDE)},"
        f"scale='min(max(iw,{MIN_REFERENCE_SIDE}),{MAX_REFERENCE_SIDE})':"
        f"'min(max(ih,{MIN_REFERENCE_SIDE}),{MAX_REFERENCE_SIDE})':"
        "force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,"
        f"pad='max(iw,{MIN_REFERENCE_SIDE})':'max(ih,{MIN_REFERENCE_SIDE})':(ow-iw)/2:(oh-ih)/2,setsar=1"
    )
    encoder = (
        "-profile:v", "high", "-level:v", "4.0", "-preset", "fast",
        "-color_range", "tv", "-crf", "19", "-maxrate", "4M", "-bufsize", "4M",
    )
    with TemporaryDirectory(prefix="yumu-wan-reference-", dir=destination.parent) as directory:
        stage = Path(directory) / "reference.mp4"
        encoded = _encode_clip(
            source, source_info, start, end, stage, REFERENCE_FPS, frame_filter, encoder,
            with_audio=include_audio and source_info.has_audio,
        )
        size = stage.stat().st_size
        if size > max_bytes:
            raise MediaValidationError(f"参考片超过 {max_bytes // 1_000_000} MB，未提交生成。")
        if (
            not size or not MIN_REFERENCE_SIDE <= min(encoded.width, encoded.height)
            or max(encoded.width, encoded.height) > MAX_REFERENCE_SIDE
            or not MIN_SEGMENT_MS <= encoded.duration_ms <= maximum
        ):
            raise MediaValidationError("参考片未通过时长、尺寸或文件大小校验。")

        with stage.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        os.link(stage, destination)
    return WanReference(destination, encoded.duration_ms, size, digest, encoded)


def prepare_director_proxy(
    source: Path, source_info: VideoInfo, start_ms: int, end_ms: int, destination: Path
) -> Path:
    """Create the original low-bitrate, picture-only proxy for visual review."""
    destination = video_artifact_path(destination)
    encoder = ("-preset", "veryfast", "-crf", "30", "-maxrate", "550k", "-bufsize", "550k")
    with TemporaryDirectory(prefix="yumu-director-proxy-", dir=destination.parent) as directory:
        stage = Path(directory) / "proxy.mp4"
        encoded = _encode_clip(
            source, source_info, start_ms, end_ms, stage, PROXY_FPS, _contain_picture(MAX_PROXY_SIDE), encoder,
            with_audio=False,
        )
        if not 0 < stage.stat().st_size <= MAX_PROXY_BYTES or max(encoded.width, encoded.height) > MAX_PROXY_SIDE:
            raise MediaValidationError("导演无声复核片未通过尺寸或文件大小校验。")
        os.link(stage, destination)
    return destination


def _contain_picture(limit: int) -> str:
    return (
        f"scale=w='max(2,2*round(min(min(ih*dar,{limit}),dar*{limit})/2))':"
        f"h='max(2,2*round(min(min(ih,{limit}),{limit}/dar)/2))',setsar=1"
    )


def _encode_clip(
    source: Path, info: VideoInfo, start_ms: int, end_ms: int, stage: Path, fps: int,
    frame_filter: str, encoder: tuple[str, ...], *, with_audio: bool,
) -> VideoInfo:
    if (
        type(start_ms) is not int or type(end_ms) is not int
        or not 0 <= start_ms < end_ms <= info.duration_ms or end_ms - start_ms < MIN_SEGMENT_MS
    ):
        raise MediaValidationError("视频片段须位于原片时间轴内且时长至少 2 秒。")

    duration_ms = end_ms - start_ms
    frames = (duration_ms * fps + 500) // 1_000
    rate = Fraction(frames * 1_000, duration_ms)
    grid = f"{rate.numerator}/{rate.denominator}"
    offset = info.origin_seconds + Fraction(start_ms, 1_000)
    hold_ms = info.video_start_ms - start_ms

    # 先在同一原片时钟上做 fps 采样，保留剪点前的帧供变帧率素材对齐。
    video_filter = (
        f"settb=AVTB,setpts=PTS-({float(offset):.9f})/TB,"
        f"tpad=stop_mode=clone:stop=-1,fps=fps={grid}:start_time=0:round=up,"
        f"trim=end_frame={frames},setpts=PTS-STARTPTS,{frame_filter},format=yuv420p"
    )
    if hold_ms > 0:
        video_filter += f",drawbox=x=0:y=0:w=iw:h=ih:t=fill:color=black:enable='lt(t,{hold_ms / 1000:.6f})'"
    audio = ("-an",)
    if with_audio:
        # 先按原片时钟补齐音轨延迟，再取对应的半开区间，避免分段后提前起声。
        audio_filter = (
            f"asetpts=PTS-({float(info.origin_seconds):.9f})/TB,aresample=48000:async=1:first_pts=0,"
            f"apad,atrim=start={start_ms}ms:end={end_ms}ms,asetpts=PTS-STARTPTS"
        )
        audio = ("-map", f"0:{info.audio_index}", "-af", audio_filter, "-ac", "2", "-c:a", "aac", "-b:a", "128k")
    try:
        heavy.run(
            [
                "ffmpeg", "-v", "error", "-nostdin", "-xerror", "-copyts", *MOV_INPUT,
                "-i", str(source.resolve(strict=True)), "-map", f"0:{info.video_index}", "-map_metadata", "-1",
                "-map_chapters", "-1", *audio, "-sn", "-dn", "-vf", video_filter,
                "-c:v", "libx264", *encoder, "-pix_fmt", "yuv420p", "-r", grid,
                "-video_track_timescale", str(math.lcm(rate.numerator, 1_000)),
                "-movie_timescale", "48000", "-movflags", "+faststart", "-f", "mp4", str(stage),
            ],
            capture_output=True,
            check=True,
        )
    except subprocess.CalledProcessError as error:
        raise MediaValidationError("无法从原片编码参考视频。") from error

    encoded = validate_encoded_video(stage)
    if (
        encoded.video_codec != "h264" or encoded.video_pixel_format != "yuv420p" or encoded.has_audio != with_audio
        or with_audio and (
            encoded.audio_codec != "aac" or encoded.audio_start_ms != 0 or encoded.audio_end_ms is None
            or abs(encoded.audio_end_ms - duration_ms) > TRACK_TOLERANCE_MS
        )
        or encoded.video_frames != frames or abs(encoded.duration_ms - duration_ms) > TRACK_TOLERANCE_MS
        or encoded.video_end_ms is None or abs(encoded.video_end_ms - duration_ms) > TRACK_TOLERANCE_MS
    ):
        raise MediaValidationError("参考视频未通过时间轴、编码或音轨校验。")
    return encoded
