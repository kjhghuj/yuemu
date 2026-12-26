import re
import subprocess
from bisect import bisect_left
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory, TemporaryFile

from app.jobs import heavy
from app.media import shots
from app.media.intake import MOV_INPUT, VideoInfo

SHOT_MERGE_MS = 250


@dataclass(frozen=True, slots=True)
class SourceCues:
    cuts_ms: tuple[int, ...]
    pauses_ms: tuple[int, ...]
    frame_detection: bool


def analyze_source(path: Path, info: VideoInfo) -> SourceCues:
    """Extract shot and pause evidence on the same presentation clock as the validated source."""
    path = path.resolve(strict=True)
    origin = f"{float(info.origin_seconds):.9f}"
    duration = f"{info.duration_ms / 1_000:.3f}"
    command = [
        "ffmpeg", "-v", "error", "-nostdin", "-copyts", *MOV_INPUT,
        "-i", str(path),
    ]
    with TemporaryDirectory(prefix="yumu-source-analysis-") as directory:
        workdir = Path(directory)
        sampled, pauses = _sample_cues(command, info, workdir, origin, duration)
        try:
            exact = _frame_cuts(command, info, workdir, origin, duration)
            frame_detection = True
        except (shots.ShotDetectError, subprocess.SubprocessError):
            exact = []
            frame_detection = False

    cuts = set(exact)
    for timestamp in sampled:
        index = bisect_left(exact, timestamp - SHOT_MERGE_MS)
        if index == len(exact) or exact[index] > timestamp + SHOT_MERGE_MS:
            cuts.add(timestamp)
    return SourceCues(
        cuts_ms=tuple(sorted(cut for cut in cuts if 0 < cut < info.duration_ms)),
        pauses_ms=tuple(sorted({pause for pause in pauses if 0 <= pause <= info.duration_ms})),
        frame_detection=frame_detection,
    )


def _sample_cues(command: list[str], info: VideoInfo, workdir: Path, origin: str, duration: str):
    video = (
        f"[0:{info.video_index}]settb=AVTB,setpts=PTS-({origin})/TB,trim=end={duration},"
        "select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.083333333)',"
        "scale=w='min(iw,256)':h='min(ih,256)':force_original_aspect_ratio=decrease:"
        "force_divisible_by=2,format=yuv420p,select='eq(n,0)+gt(scene,0.30)',"
        "metadata=mode=print:key=lavfi.scene_score:file=cuts.txt[v]"
    )
    filters = [video]
    maps = ["-map", "[v]"]
    if info.audio_index is not None:
        filters.append(
            f"[0:{info.audio_index}]asetpts=PTS-({origin})/TB,atrim=end={duration},"
            "silencedetect=noise=-40dB:d=0.25,ametadata=mode=print:file=pauses.txt[a]"
        )
        maps.extend(("-map", "[a]"))

    heavy.run(
        [*command, "-filter_complex", ";".join(filters), *maps, "-f", "null", "-"],
        cwd=workdir, capture_output=True, check=True,
    )
    cut_log = workdir / "cuts.txt"
    cut_text = cut_log.read_text(encoding="utf-8") if cut_log.is_file() else ""
    frames = re.findall(r"pts_time:([^\s]+)", cut_text)

    pause_log = workdir / "pauses.txt"
    pause_text = pause_log.read_text(encoding="utf-8") if pause_log.is_file() else ""
    edges = re.findall(r"lavfi\.silence_(start|end)=([^\s]+)", pause_text)
    pauses = [_rounded_ms(Fraction(value)) for _, value in edges]
    if edges and edges[-1][0] == "start":
        pauses.append(info.audio_end_ms if info.audio_end_ms is not None else info.duration_ms)
    return [_rounded_ms(Fraction(timestamp)) for timestamp in frames[1:]], pauses


def _frame_cuts(command: list[str], info: VideoInfo, workdir: Path, origin: str, duration: str) -> list[int]:
    width, height = shots.analysis_size(info.width, info.height, 320)
    estimate = info.video_frames or shots.rate_value(info.frame_rate) * info.duration_ms / 1_000
    arguments = shots.command(width, height, origin, "frame_pts.txt", "pipe:1", info.video_index, duration)
    with TemporaryFile() as errors, heavy.popen(
        [*command, *arguments], cwd=workdir, stdout=subprocess.PIPE, stderr=errors,
    ) as process:
        try:
            frames = shots.measure(process.stdout, width, height, 2 if estimate <= 6_000 else 4)
        finally:
            process.stdout.close()
        if process.wait() != 0 or not len(frames.thumbs):
            raise shots.ShotDetectError("无法完整测量原片的逐帧镜头。")
    points = shots.read_pts(workdir / "frame_pts.txt")
    return sorted(shots.cuts_ms(frames, points))


def _rounded_ms(value: Fraction) -> int:
    return (value * 1_000 + Fraction(1, 2)) // 1
