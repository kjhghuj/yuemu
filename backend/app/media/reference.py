import hashlib
import math
import os
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

from app.editing.timeline import MIN_SEGMENT_MS, SEGMENT_LIMIT_MS, Segment
from app.media.intake import MOV_INPUT, MediaValidationError, VideoInfo, validate_source_video

REFERENCE_FPS = 30
MIN_REFERENCE_SIDE = 240
MAX_REFERENCE_SIDE = 1_280
MAX_REFERENCE_BYTES = 10_000_000
TRACK_TOLERANCE_MS = 3


@dataclass(frozen=True, slots=True)
class WanReference:
    path: Path
    duration_ms: int
    size_bytes: int
    sha256: str


def prepare_wan_reference(source: Path, source_info: VideoInfo, segment: Segment, destination: Path) -> WanReference:
    """Cut a checked source timeline and publish a verified Wan3 delivery copy."""
    if (
        type(segment.start_ms) is not int
        or type(segment.end_ms) is not int
        or not 0 <= segment.start_ms < segment.end_ms <= source_info.duration_ms
        or not MIN_SEGMENT_MS <= segment.end_ms - segment.start_ms < SEGMENT_LIMIT_MS
    ):
        raise MediaValidationError("参考片须在原片时间轴内，且实测时长须至少 2 秒、严格小于 15 秒。")

    duration_ms = segment.end_ms - segment.start_ms
    source = source.resolve(strict=True)
    destination = destination.parent.resolve(strict=True) / destination.name
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(destination)
    if destination.suffix.lower() != ".mp4":
        raise MediaValidationError("参考片的输出文件须为 MP4。")

    frames = (duration_ms * REFERENCE_FPS + 500) // 1_000
    rate = Fraction(frames * 1_000, duration_ms)
    grid = f"{rate.numerator}/{rate.denominator}"
    offset = source_info.origin_seconds + Fraction(segment.start_ms, 1_000)
    hold_ms = source_info.video_start_ms - segment.start_ms

    # 原版先在同一原片时钟上做 fps 采样，保留剪点前的帧供变帧率素材对齐。
    video_filter = (
        f"settb=AVTB,setpts=PTS-({float(offset):.9f})/TB,"
        f"tpad=stop_mode=clone:stop=-1,fps=fps={grid}:start_time=0:round=up,"
        f"trim=end_frame={frames},setpts=PTS-STARTPTS,"
        f"scale=w='max(2,2*round(min(min(ih*dar,{MAX_REFERENCE_SIDE}),dar*{MAX_REFERENCE_SIDE})/2))':"
        f"h='max(2,2*round(min(min(ih,{MAX_REFERENCE_SIDE}),{MAX_REFERENCE_SIDE}/dar)/2))',setsar=1,"
        f"scale='min(max(iw,{MIN_REFERENCE_SIDE}),{MAX_REFERENCE_SIDE})':"
        f"'min(max(ih,{MIN_REFERENCE_SIDE}),{MAX_REFERENCE_SIDE})':"
        "force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,"
        f"pad='max(iw,{MIN_REFERENCE_SIDE})':'max(ih,{MIN_REFERENCE_SIDE})':(ow-iw)/2:(oh-ih)/2,"
        "setsar=1,format=yuv420p"
    )
    if hold_ms > 0:
        video_filter += f",drawbox=x=0:y=0:w=iw:h=ih:t=fill:color=black:enable='lt(t,{hold_ms / 1000:.6f})'"

    with TemporaryDirectory(prefix="yumu-wan-reference-", dir=destination.parent) as directory:
        stage = Path(directory) / "reference.mp4"
        try:
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-nostdin", "-xerror", "-copyts", *MOV_INPUT,
                    "-i", str(source), "-map", f"0:{source_info.video_index}", "-map_metadata", "-1",
                    "-map_chapters", "-1", "-an", "-sn", "-dn", "-vf", video_filter,
                    "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.0", "-preset", "fast",
                    "-pix_fmt", "yuv420p", "-color_range", "tv", "-crf", "19", "-maxrate", "4M",
                    "-bufsize", "4M", "-r", grid, "-video_track_timescale", str(math.lcm(rate.numerator, 1_000)),
                    "-movie_timescale", "48000", "-movflags", "+faststart", "-f", "mp4", str(stage),
                ],
                capture_output=True,
                check=True,
            )
        except subprocess.CalledProcessError as error:
            raise MediaValidationError("无法从原片编码无声参考片。") from error

        encoded = validate_source_video(stage)
        size = stage.stat().st_size
        if (
            encoded.video_codec != "h264"
            or encoded.video_pixel_format != "yuv420p"
            or encoded.has_audio
            or encoded.video_frames != frames
            or not 0 < size <= MAX_REFERENCE_BYTES
            or not MIN_REFERENCE_SIDE <= min(encoded.width, encoded.height)
            or max(encoded.width, encoded.height) > MAX_REFERENCE_SIDE
            or not MIN_SEGMENT_MS <= encoded.duration_ms < SEGMENT_LIMIT_MS
            or abs(encoded.duration_ms - duration_ms) > TRACK_TOLERANCE_MS
            or encoded.video_end_ms is None
            or abs(encoded.video_end_ms - duration_ms) > TRACK_TOLERANCE_MS
        ):
            raise MediaValidationError("无声参考片未通过时长、编码或文件大小校验。")

        with stage.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        os.link(stage, destination)

    return WanReference(destination, encoded.duration_ms, size, digest)
