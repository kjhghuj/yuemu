"""SV3.0 offline, CPU-only ASR subprocess.

    <isolated python> -I -B asr_worker.py LOCAL_CT2_DIR INPUT_16K_WAV - DURATION_MS

Only an already-staged multilingual CTranslate2 model AND its local tokenizer are
accepted. The caller aligns the WAV to the shared A/V presentation timeline and
captures one bounded JSON document on stdout (or pass an absent output path for
standalone diagnostics). No credential environment, pip install, hub lookup or GPU allocation.
"""
import json
import logging
import math
import os
from pathlib import Path
import sys
import wave


def _speech_rows(segments, duration_ms):
    """Group aligned ASR words by actual pauses/sentence punctuation, not fixed clip lengths.

    Probabilities are recognizer estimates (not verified accuracy). Do not infer
    speaker identities. If alignment is absent retain a marked, whole segment.
    """
    rows = []

    def interval(start, end):
        if not math.isfinite(start) or not math.isfinite(end):
            raise ValueError('Invalid timestamps')
        start, end = round(start * 1000), round(end * 1000)
        if start < -25 or end > duration_ms + 25 or end < start:
            raise ValueError('ASR outside audio timeline')
        return max(0, start), min(duration_ms, end)

    def emit(words):
        if not words: return
        # faster-whisper word.word retains leading spaces for space-delimited languages.
        text = ' '.join(''.join(w[2] for w in words).split())
        if not text or words[-1][1] <= words[0][0]: return
        if len(text) > 600 or len(rows) >= 1500: raise ValueError('ASR result exceeds limits')
        probs = [w[3] for w in words if w[3] is not None]
        confidence = round(sum(probs) / len(probs), 3) if len(probs) == len(words) and probs else None
        rows.append(dict(start_ms=words[0][0], end_ms=words[-1][1], text=text, confidence=confidence,
                         low_confidence=confidence is None or confidence < 0.68 or any(p < 0.35 for p in probs)))

    group = []
    for seg in segments:
        if not seg.words:
            emit(group); group=[]
            a, b = interval(seg.start, seg.end); emit([(a,b,seg.text,None)]); continue
        for w in seg.words:
            a, b = interval(w.start, w.end)
            if group and (a < group[-1][0] or a - group[-1][1] >= 360):
                emit(group); group=[]
            p=w.probability
            if not isinstance(p,(float,int)) or not math.isfinite(p) or not 0 <= p <= 1: p=None
            group.append((a,b,w.word,p))
            if w.word.rstrip().rstrip('”’\"»').endswith(('.', '!', '?', ';', '。', '！', '？', '；', '…')) or (
                    b - group[0][0] >= 2400 and w.word.rstrip().endswith((',', '，', '、', '：', ':'))):
                emit(group); group=[]
    emit(group)
    return rows


def run(model_path, wav_path, destination, duration_ms):
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                      TOKENIZERS_PARALLELISM='false', OMP_NUM_THREADS='2', OPENBLAS_NUM_THREADS='1')
    logging.disable(logging.CRITICAL)
    model_path, wav_path, destination = map(Path, (model_path, wav_path, destination))
    if (not model_path.is_absolute() or not 2000 <= duration_ms <= 600000
            or not all((model_path / k).is_file() for k in ('model.bin', 'tokenizer.json', 'config.json'))):
        raise ValueError('Invalid local model or source duration')
    if not wav_path.is_file() or not 0 < wav_path.stat().st_size <= 20 * 1024**2 or destination.exists():
        raise ValueError('Invalid ASR workspace')
    with wave.open(str(wav_path), 'rb') as f:
        if (f.getnchannels(), f.getsampwidth(), f.getframerate(), f.getcomptype()) != (1, 2, 16000, 'NONE'):
            raise ValueError('Expected mono PCM16/16kHz')
        if f.getnframes() > duration_ms * 16 + 32:
            raise ValueError('Audio exceeds picture timeline')
        frames = f.readframes(f.getnframes())
    if not frames:
        raise ValueError('Empty source audio')
    import numpy as np
    from faster_whisper import WhisperModel

    audio = np.frombuffer(frames, dtype='<i2').astype(np.float32) / 32768.0
    rows = []
    language = None
    if np.max(np.abs(audio)) > 0.0001:  # avoid hallucinated language or speech on a silent stream
        model = WhisperModel(str(model_path), device='cpu', compute_type='int8', cpu_threads=2,
                             num_workers=1, local_files_only=True)
        if not model.model.is_multilingual:
            raise ValueError('A multilingual local model is required')
        segments, info = model.transcribe(audio, task='transcribe', language=None, beam_size=3,
                                         vad_filter=True, condition_on_previous_text=False, word_timestamps=True)
        language = info.language
        rows = _speech_rows(segments, duration_ms)
    data = json.dumps(dict(language=language, cues=rows), ensure_ascii=False, allow_nan=False).encode('utf-8')
    if len(data) > 512 * 1024:
        raise ValueError('ASR result exceeds limits')
    if str(destination)=='-':
        sys.stdout.buffer.write(data)
    else:
        with destination.open('xb') as f: f.write(data)


if __name__ == '__main__':
    try:
        if len(sys.argv) != 5:
            raise ValueError('Expected four arguments')
        run(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]))
    except Exception:
        # Never expose the original path/exception, transcript, model cache or environment.
        sys.exit(1)
