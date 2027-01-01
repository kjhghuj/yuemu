import json
import math
import os
import random
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

from app.editing.edit_spec import validate_window
from app.editing.timeline import Segment, TimelineError, build_timeline
from app.jobs import heavy
from app.media.intake import (
    MOV_INPUT, TRACK_TOLERANCE_MS, MediaValidationError, VideoInfo, validate_encoded_video, validate_source_video,
    video_artifact_path,
)
from app.providers.wan3 import RATIOS, RESOLUTIONS

FPS = 30
SAMPLE_RATE = 48_000


@dataclass(frozen=True, slots=True)
class GeneratedClip:
    path: Path
    segment: Segment
    voice_window: dict[str, int] | None = None
    keep_source_audio: bool = False


@dataclass(frozen=True, slots=True)
class ClipReview:
    info: VideoInfo
    frames: int
    blockers: tuple[str, ...]
    warnings: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class DeliveredVideo:
    path: Path
    info: VideoInfo
    boundaries_ms: tuple[int, ...]


def _aac_tail_overlaps_video(path: Path, info: VideoInfo) -> bool:
    if info.audio_codec != "aac" or info.video_end_ms is None:
        return False
    # 只在音轨超长时核对末包。它必须在画面结束前开始，并覆盖到音轨末尾。
    try:
        result = heavy.run(
            [
                "ffprobe", "-v", "error", *MOV_INPUT, "-select_streams", str(info.audio_index),
                "-read_intervals", f"{float(info.origin_seconds) + info.video_end_ms / 1000:.6f}%",
                "-show_entries", "stream=time_base:packet=pts,duration", "-of", "json", "-i", str(path),
            ],
            capture_output=True, check=True,
        )
        data = json.loads(result.stdout)
        packet = data["packets"][-1]
        tick = Fraction(data["streams"][0]["time_base"])
        start = packet["pts"] * tick - info.origin_seconds
        end = start + packet["duration"] * tick
        return math.ceil(start * 1000) < info.video_end_ms and math.ceil(end * 1000) == info.audio_end_ms
    except (subprocess.CalledProcessError, KeyError, IndexError, TypeError, ValueError, ZeroDivisionError):
        return False


def review_generated_clip(clip: GeneratedClip, *, ratio: str, resolution: str) -> ClipReview:
    canvas = _output_canvas(ratio, resolution)
    info = validate_encoded_video(clip.path)
    segment = clip.segment
    wanted = segment.generation_seconds * 1_000
    frames = _frame_at(segment.end_ms) - _frame_at(segment.start_ms)
    # 合片按帧起点采样，末帧持续到剪点，尾部由 tpad 复制最后一帧。
    last_frame_ms = Fraction((frames - 1) * 1_000, FPS)
    tolerance = math.ceil(Fraction(1_000, FPS))
    blockers = []
    if info.video_end_ms is None or info.video_end_ms + tolerance < last_frame_ms or info.video_start_ms > tolerance:
        blockers.append("候选画面未覆盖原片有效时段，请重新生成本段。")
    # A provider may include the endpoint frame. Bound the allowance to one 24 fps frame.
    try:
        source_fps = Fraction(info.frame_rate or "0")
    except (ValueError, ZeroDivisionError):
        source_fps = FPS
    end_tolerance = tolerance
    if source_fps >= 24:
        end_tolerance = max(tolerance, math.ceil(1_000 / source_fps))
    limit = wanted + end_tolerance
    if (info.video_end_ms or 0) > limit or (
        (info.audio_end_ms or 0) > limit and not _aac_tail_overlaps_video(clip.path, info)
    ):
        blockers.append("候选长于已确认的生成时长，请核对本段时间参数。")
    if not info.has_audio and (not clip.keep_source_audio or clip.voice_window is not None):
        blockers.append("候选缺少音轨，请重新生成本段。")
    elif clip.voice_window is not None:
        window = validate_window(clip.voice_window, segment.end_ms - segment.start_ms, "口播")
        if (
            info.audio_start_ms is None or info.audio_end_ms is None
            or info.audio_start_ms > window["start_ms"] + tolerance
            or info.audio_end_ms + tolerance < window["end_ms"]
        ):
            blockers.append("候选音轨未覆盖核准口播时段，请重新生成本段。")
    warnings = ()
    if (info.width, info.height) != canvas:
        warnings = ("候选分辨率或画幅与项目设置不符，合片时会等比适配。",)
    return ClipReview(info, frames, tuple(blockers), warnings)


def assemble_delivery(
    clips: Sequence[GeneratedClip], destination: Path, *, ratio: str, resolution: str,
    source: Path | None = None,
) -> DeliveredVideo:
    if not clips:
        raise MediaValidationError("合片需要已生成的分段。")
    segments = tuple(clip.segment for clip in clips)
    try:
        timeline = build_timeline(segments[-1].end_ms, [segment.end_ms for segment in segments[:-1]], segments[0].video_mode)
    except TimelineError as error:
        raise MediaValidationError(str(error)) from error
    if timeline != segments:
        raise MediaValidationError("候选片段必须依序覆盖原片时间轴。")
    if any(clip.keep_source_audio != (source is not None) for clip in clips):
        raise MediaValidationError("原片音轨与核准的声音方案不符。")

    canvas = _output_canvas(ratio, resolution)
    destination = video_artifact_path(destination)
    inputs = []
    filters = []
    tracks = []
    for index, clip in enumerate(clips):
        review = review_generated_clip(clip, ratio=ratio, resolution=resolution)
        if review.blockers:
            raise MediaValidationError(f"第 {index + 1} 段，{review.blockers[0]}")
        inputs.extend((*MOV_INPUT, "-i", str(clip.path.resolve(strict=True))))
        filters.append(_video_filter(index, review, canvas))
        if source is not None and clip.voice_window is None:
            continue
        sound = _audio_filter(index, review.info, review.frames)
        if source is not None:
            # 只混入核准的口播时段，按合片累计帧数定位，避免分段取整造成漂移。
            start, end = clip.voice_window["start_ms"], clip.voice_window["end_ms"]
            delay = _frame_at(clip.segment.start_ms) * SAMPLE_RATE // FPS + start * SAMPLE_RATE // 1000
            sound += (f",atrim=start={start / 1000}:end={end / 1000},asetpts=PTS-STARTPTS,"
                      f"adelay={delay}S:all=1")
        tracks.append(f"[a{index}]")
        filters.append(sound + tracks[-1])

    count = len(clips)
    video = "".join(f"[v{i}]" for i in range(count))
    filters.append(f"{video}concat=n={count}:v=1:a=0,setpts=N/({FPS}*TB)[v]")
    audio = "".join(tracks)
    if source is None:
        filters.append(f"{audio}concat=n={count}:v=0:a=1,asetpts=N/SR/TB[a]")
    else:
        info = validate_source_video(source, segments[0].video_mode)
        if not info.has_audio or info.duration_ms != segments[-1].end_ms:
            raise MediaValidationError("原片音轨缺失或原片时长与分镜不符。")
        inputs.extend((*MOV_INPUT, "-i", str(source.resolve(strict=True))))
        original = _audio_filter(count, info, _frame_at(info.duration_ms))
        if tracks:
            filters.append(original + "[original]")
            filters.append(f"[original]{audio}amix=inputs={len(tracks) + 1}:duration=first:normalize=0,alimiter=latency=1[a]")
        else:
            filters.append(original + "[a]")
    boundaries = (0, *(math.ceil(Fraction(_frame_at(segment.end_ms) * 1_000, FPS)) for segment in segments))
    with TemporaryDirectory(prefix="yumu-delivery-", dir=destination.parent) as temporary:
        stage = Path(temporary) / "delivery.mp4"
        try:
            heavy.run(
                [
                    "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-copyts", *inputs,
                    "-filter_complex", ";".join(filters), "-map", "[v]", "-map", "[a]",
                    "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libx264",
                    "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-r", str(FPS),
                    "-c:a", "aac", "-b:a", "128k", "-video_track_timescale", str(math.lcm(FPS, 1_000)),
                    "-movie_timescale", str(SAMPLE_RATE), "-movflags", "+faststart", "-f", "mp4", str(stage),
                ],
                capture_output=True,
                check=True,
            )
        except subprocess.CalledProcessError as error:
            raise MediaValidationError("视频合片失败，原始生成片段可用于重新合成。") from error
        info = validate_delivery(stage, duration_ms=segments[-1].end_ms, ratio=ratio, resolution=resolution)
        os.link(stage, destination)
    return DeliveredVideo(destination, info, (*boundaries[:-1], info.duration_ms))


def replace_soundtrack(root: Path, params: dict) -> Path:
    target = root / "mixed.mp4"
    loop = ["-stream_loop", "-1"] if params["audioLoop"] else []
    heavy.run([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror",
        "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm", "-i", str(root / "source"),
        *loop, "-protocol_whitelist", "file", "-format_whitelist", "mov,mp3,wav", "-i", str(root / "audio"),
        "-map", "0:V:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac",
        "-af", f"asetpts=N/SR/TB,atrim=start={params['audioStart']},asetpts=N/SR/TB,apad",
        "-shortest", "-movflags", "+faststart", str(target),
    ], capture_output=True, check=True)
    info = validate_encoded_video(target)
    if not info.has_audio or not info.video_end_ms or not info.audio_end_ms:
        raise MediaValidationError("未能合成完整音轨。")
    return target


def validate_delivery(path: Path, *, duration_ms: int, ratio: str, resolution: str) -> VideoInfo:
    info = validate_encoded_video(path)
    frames = _frame_at(duration_ms)
    expected_ms = math.ceil(Fraction(frames * 1_000, FPS))
    if (
        (info.width, info.height) != _output_canvas(ratio, resolution) or info.video_frames != frames
        or info.video_codec != "h264" or info.video_pixel_format != "yuv420p"
        or info.frame_rate != f"{FPS}/1" or info.audio_codec != "aac"
        or any(
            end is None or abs(end - expected_ms) > TRACK_TOLERANCE_MS
            for end in (info.duration_ms, info.video_end_ms, info.audio_end_ms)
        )
    ):
        raise MediaValidationError("成片未通过解码、编码格式、画幅或音视频时长检查。")
    return info


def _frame_at(ms: int) -> int:
    return (ms * FPS + 500) // 1_000


def _output_canvas(ratio: str, resolution: str) -> tuple[int, int]:
    if ratio not in RATIOS or resolution not in RESOLUTIONS:
        raise MediaValidationError("成片分辨率或画幅不受支持。")
    x, y = map(int, ratio.split(":"))
    edge = int(resolution[:-1])
    unit = 2 * min(x, y)
    width, height = (2 * math.floor(Fraction(edge * side, unit) + Fraction(1, 2)) for side in (x, y))
    return width, height


def _video_filter(index: int, review: ClipReview, canvas: tuple[int, int]) -> str:
    info, frames = review.info, review.frames
    width, height = canvas
    origin = float(info.origin_seconds)
    return (
        f"[{index}:{info.video_index}]settb=AVTB,setpts=PTS-({origin:.9f})/TB,"
        f"tpad=stop_mode=clone:stop=-1,fps=fps={FPS}:start_time=0:round=up,"
        f"trim=end_frame={frames},setpts=PTS-STARTPTS,"
        f"scale=w='max(2,2*round(min({width},dar*{height})/2))':"
        f"h='max(2,2*round(min({height},{width}/dar)/2))',setsar=1,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p[v{index}]"
    )


def _audio_filter(index: int, info: VideoInfo, frames: int) -> str:
    # 使用容器时钟保留原有的声音延迟。
    samples = frames * SAMPLE_RATE // FPS
    return (
        f"[{index}:{info.audio_index}]asetpts=PTS-({float(info.origin_seconds):.9f})/TB,"
        f"aresample={SAMPLE_RATE}:async=1:first_pts=0,aformat=channel_layouts=stereo,apad,"
        f"atrim=end_sample={samples},asetpts=PTS-STARTPTS"
    )


def export_variant(source: Path, destination: Path, *, ratio: str, resolution: str | None) -> None:
    info = validate_encoded_video(source)
    width, height = _output_canvas(ratio, resolution) if resolution else (info.width, info.height)
    frames = info.video_frames
    if not frames or info.frame_rate != f"{FPS}/1":
        raise MediaValidationError("成片帧数或帧率异常。")
    # 按时间分区，每区保留首尾帧，避免连续删除或改变视频首尾画面。
    count = random.randint(5, 7)
    removed = [random.randrange(i * frames // count + 1, (i + 1) * frames // count - 1)
               for i in range(count)]
    # 原片由 assemble_delivery 以固定帧率输出。删帧只影响帧数，时长只由变速决定。
    duration = Fraction(frames, FPS) / Fraction("1.05")
    rate = (frames - count) / duration
    samples = round(duration * SAMPLE_RATE)
    select = "+".join(f"eq(n,{n})" for n in removed)
    filters = (
        f"select='not({select})',settb=expr={1 / rate},setpts=N,"
        f"scale=ceil({width}*1.05/2)*2:ceil({height}*1.05/2)*2,crop={width}:{height},setsar=1"
    )
    heavy.run([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", *MOV_INPUT, "-i", str(source),
        "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-vf", filters,
        "-fps_mode", "cfr", "-r", str(rate), "-c:v", "libx264",
        "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
        "-af", f"aresample={SAMPLE_RATE},atempo=1.05,apad,atrim=end_sample={samples},asetpts=N/SR/TB",
        "-c:a", "aac", "-b:a", "128k", "-movie_timescale", str(SAMPLE_RATE), "-movflags", "+faststart",
        str(destination),
    ], capture_output=True, check=True)
    expected_ms = math.ceil(duration * 1000)
    output = validate_encoded_video(destination, expected_ms=expected_ms)
    ends = [output.video_end_ms]
    if info.has_audio:
        ends.append(output.audio_end_ms)
    if (output.video_frames != frames - count or output.has_audio != info.has_audio
            or (output.width, output.height) != (width, height)
            or any(end is None or abs(end - expected_ms) > TRACK_TOLERANCE_MS for end in ends)):
        raise MediaValidationError("导出帧数、尺寸或音画时长不符。")
