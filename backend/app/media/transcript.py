import json
import math
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal, NotRequired, TypedDict

import srt

from app.jobs import heavy
from app.media.intake import MOV_INPUT, MediaValidationError, VideoInfo

MAX_SRT_BYTES = 2 * 1_024 * 1_024
MAX_ASR_BYTES = 512 * 1_024
MAX_CUES = 1_500
MAX_CUE_CHARS = 600
MILLISECOND = timedelta(milliseconds=1)


class SpeechCue(TypedDict):
    start_ms: int
    end_ms: int
    text: str
    source: Literal["srt", "asr"]
    confidence: NotRequired[float | None]
    low_confidence: NotRequired[bool]


@dataclass(frozen=True, slots=True)
class Transcript:
    cues: tuple[SpeechCue, ...]
    language: str | None = None


def read_srt(path: Path, duration_ms: int) -> Transcript:
    if path.suffix.lower() != ".srt":
        raise MediaValidationError("导入原声字幕需要 SRT 文件。")

    with path.open("rb") as file:
        raw = file.read(MAX_SRT_BYTES + 1)
    if not 0 < len(raw) <= MAX_SRT_BYTES:
        raise MediaValidationError("SRT 不能为空，且不能超过 2 MiB。")

    try:
        encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        text = raw.decode(encoding).replace("\r\n", "\n").replace("\r", "\n").strip()
    except UnicodeError as error:
        raise MediaValidationError("SRT 请选择 UTF-8 或带 BOM 的 UTF-16 文件。") from error

    try:
        rows = [
            {"start_ms": item.start // MILLISECOND, "end_ms": item.end // MILLISECOND, "text": item.content}
            for item in srt.parse(text)
        ]
    except srt.SRTParseError as error:
        raise MediaValidationError("SRT 时间轴格式错误，请检查原声字幕的起止时间。") from error
    if not rows:
        raise MediaValidationError("SRT 没有可用字幕。")
    return Transcript(_validate_cues(rows, duration_ms, "srt"))


def transcribe_source(
    path: Path,
    info: VideoInfo,
    *,
    model_dir: Path,
    python_executable: Path | None = None,
) -> Transcript:
    if info.audio_index is None:
        return Transcript(())
    model_dir = model_dir.resolve()
    if not all((model_dir / name).is_file() for name in ("config.json", "model.bin", "tokenizer.json")):
        raise MediaValidationError("离线转写需要已准备的多语种 CTranslate2 模型和本地分词器。")

    source = path.resolve(strict=True)
    # 保留解释器原路径，避免解析 POSIX 虚拟环境的符号链接后使用全局环境。
    executable = python_executable or Path(sys.executable)
    worker = Path(__file__).with_name("asr_worker.py").resolve()
    env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL")
           if key in os.environ}

    try:
        with TemporaryDirectory(prefix="yumu-asr-") as directory:
            scratch = Path(directory)
            env["HF_HOME"] = str(scratch / "hf")
            wav = scratch / "source-clock.wav"
            output = scratch / "transcript.json"
            origin = f"{float(info.origin_seconds):.9f}"
            audio_filter = f"asetpts=PTS-({origin})/TB,aresample=16000:async=1:first_pts=0,apad"
            heavy.run(
                [
                    "ffmpeg", "-v", "error", "-nostdin", "-n", "-copyts", *MOV_INPUT, "-i", str(source),
                    "-map", f"0:{info.audio_index}", "-vn", "-sn", "-dn", "-af", audio_filter,
                    "-ac", "1", "-ar", "16000", "-t", f"{info.duration_ms / 1_000:.3f}",
                    "-c:a", "pcm_s16le", "-f", "wav", str(wav),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            with output.open("xb") as file:
                heavy.run(
                    [str(executable), "-I", "-B", str(worker), str(model_dir), str(wav), "-", str(info.duration_ms)],
                    stdin=subprocess.DEVNULL,
                    stdout=file,
                    stderr=subprocess.DEVNULL,
                    cwd=scratch,
                    env=env,
                    check=True,
                )
            if not 0 < output.stat().st_size <= MAX_ASR_BYTES:
                raise ValueError("ASR result exceeds limits")
            result = json.loads(output.read_bytes())
            cues = _validate_cues(result["cues"], info.duration_ms, "asr")
            language = result.get("language")
    except (subprocess.SubprocessError, OSError, ValueError, TypeError, KeyError) as error:
        raise MediaValidationError("离线语音转写失败，请核对 ASR 环境和本地模型。") from error

    return Transcript(cues, language if isinstance(language, str) and re.fullmatch(r"[a-z]{2,3}", language) else None)


def _validate_cues(rows: list, duration_ms: int, source: Literal["srt", "asr"]) -> tuple[SpeechCue, ...]:
    if not isinstance(rows, list) or len(rows) > MAX_CUES:
        raise MediaValidationError("字幕或转写条数超限。")

    cues: list[SpeechCue] = []
    previous_start = -1
    for row in rows:
        if not isinstance(row, dict):
            raise MediaValidationError("字幕或转写条目格式无效。")
        start, end, text = (row.get(key) for key in ("start_ms", "end_ms", "text"))
        if (
            type(start) is not int or type(end) is not int or not previous_start <= start < end <= duration_ms
            or start < 0 or not isinstance(text, str) or not text.strip() or len(text) > MAX_CUE_CHARS or "\x00" in text
        ):
            raise MediaValidationError("字幕或转写时间码未按顺序、超出原片，或文字无效。")
        cue = SpeechCue(start_ms=start, end_ms=end, text=text.strip(), source=source)
        if source == "asr":
            confidence = row.get("confidence")
            if confidence is not None and (type(confidence) not in (float, int) or not math.isfinite(confidence)
                                           or not 0 <= confidence <= 1):
                raise MediaValidationError("ASR 置信度无效。")
            cue["confidence"] = confidence
            cue["low_confidence"] = confidence is None or confidence < 0.68 or row.get("low_confidence") is True
        cues.append(cue)
        previous_start = start
    return tuple(cues)
