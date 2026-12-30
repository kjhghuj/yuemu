from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from urllib.parse import urlsplit

import httpx

from app.director.drafts import DirectorSettings, SegmentDraft, build_wan_prompt, draft_wan_segment
from app.director.instructions import default_bgm
from app.director.timing import DirectorTiming
from app.director.outline import DirectorOutline, ReviewClip, plan_director_outline, review_spans
from app.jobs import heavy
from app.media.analysis import SourceCues, analyze_source
from app.media.intake import MediaValidationError, VideoInfo, validate_product_images, validate_source_video
from app.media.reference import WanReference, prepare_director_proxy, prepare_wan_reference
from app.media.transcript import Transcript, read_srt, transcribe_source
from app.providers.director_channel import DirectorChannel
from app.providers.glm import DirectorRejected, DirectorResponseError


@dataclass(frozen=True, slots=True)
class PreparedSegment:
    ordinal: int
    reference: WanReference
    draft: SegmentDraft | None
    wan_prompt: str | None
    review_message: str | None


@dataclass(frozen=True, slots=True)
class PreparedVideoPlan:
    source: VideoInfo
    evidence: SourceCues
    transcript: Transcript
    outline: DirectorOutline
    segments: tuple[PreparedSegment, ...]
    warnings: tuple[str, ...]


def prepare_video_plan(
    client: httpx.Client,
    api_key: str | DirectorChannel,
    *,
    source: Path,
    product_paths: Sequence[Path],
    product_image_urls: Sequence[str],
    workdir: Path,
    settings: DirectorSettings,
    publish_review_video: Callable[[Path], str],
    draft_attempts: int,
    single_pass: bool = False,
    timing: DirectorTiming | None = None,
    subtitle_path: Path | None = None,
    asr_model_dir: Path | None = None,
    asr_python: Path | None = None,
) -> PreparedVideoPlan:
    """Run local media analysis and director planning. References stay in the task directory."""
    if draft_attempts < 1:
        raise ValueError("导演草案尝试次数须大于零。")
    with heavy.slot(heavy.PRIORITY_PAID):
        info = validate_source_video(source, settings.video_mode)
        validate_product_images(product_paths)
    if len(product_paths) != len(product_image_urls):
        raise ValueError("导演商品图地址须与已校验的商品图顺序一致。")
    product_image_urls = tuple(_media_url(address, "商品图") for address in product_image_urls)

    if timing:
        timing.mark("validated", single_pass=single_pass)
    warnings: list[str] = []
    include_audio = settings.audio and not settings.imported_voice and default_bgm(settings.brief)
    if settings.keep_source_audio:
        if not info.has_audio:
            raise MediaValidationError("原片没有音轨，无法保留背景音。请更换视频或修改创作要求。")
        warnings.append("合片将保留原片完整音轨，其中已有的人声、背景音乐和环境音会一并保留。")
    transcript = Transcript(())
    if subtitle_path is not None:
        transcript = read_srt(subtitle_path, info.duration_ms)
    elif info.has_audio:
        if asr_model_dir is None:
            warnings.append("当前任务未配置离线转写，仅使用画面和静音候选点。")
        else:
            try:
                with heavy.slot(heavy.PRIORITY_PAID):
                    transcript = transcribe_source(source, info, model_dir=asr_model_dir, python_executable=asr_python)
            except MediaValidationError:
                warnings.append("离线转写失败，仅使用画面和静音候选点。")

    with heavy.slot(heavy.PRIORITY_PAID):
        evidence = analyze_source(source, info)
    if timing:
        timing.mark("source_analysis")
    if not evidence.frame_detection:
        warnings.append("逐帧复核未完成，已使用抽样镜头候选点。")

    workdir = workdir.resolve(strict=True)
    with TemporaryDirectory(prefix="director-review-", dir=workdir) as directory:
        proxies = Path(directory)
        spans = review_spans(info.duration_ms, settings.video_mode)
        if single_pass and (settings.video_mode != "happywan" or len(spans) != 1):
            raise ValueError("参考视频与全片分析模式不匹配。")
        clips = [] if single_pass else [
            ReviewClip(start, end, _publish_proxy(
                publish_review_video, source, info, start, end, proxies / f"window-{index}.mp4",
            ))
            for index, (start, end) in enumerate(spans, 1)
        ]
        outline = plan_director_outline(
            client, api_key, duration_ms=info.duration_ms, evidence=evidence,
            utterances=transcript.cues, clips=clips, product_image_urls=product_image_urls,
            market=settings.market, language=settings.language, video_mode=settings.video_mode,
            brief=settings.brief, preset=settings.instruction,
        )

        references = Path(mkdtemp(prefix="wan-references-", dir=workdir))
        segments: list[PreparedSegment] = []
        previous: SegmentDraft | None = None
        speech_crossings = set(outline.timeline.speech_crossings_ms)
        for ordinal, segment in enumerate(outline.timeline.segments, 1):
            with heavy.slot(heavy.PRIORITY_PAID):
                reference = prepare_wan_reference(
                    source, info, segment, references / f"segment-{ordinal}.mp4", include_audio=include_audio,
                )
            clip_url = _publish_proxy(
                publish_review_video, reference.path, reference.video_info, 0, reference.duration_ms,
                proxies / f"draft-{ordinal}.mp4",
            )
            if timing:
                timing.mark("draft_media_ready", ordinal=ordinal)
            draft = None
            prompt = None
            message = None
            for attempt in range(1, draft_attempts + 1):
                try:
                    draft = draft_wan_segment(
                        client, api_key, outline=outline, ordinal=ordinal, settings=settings,
                        silent_clip_url=clip_url, product_image_urls=product_image_urls,
                        reference_has_audio=reference.video_info.has_audio,
                        utterances=transcript.cues, previous=previous, attempt=attempt,
                    )
                    message = None
                    break
                except DirectorRejected:
                    raise
                except (DirectorResponseError, ValueError) as error:
                    message = str(error)
            if draft is not None:
                if not draft.edit_spec["draft_pending"]:
                    previous = draft
                if segment.start_ms in speech_crossings or segment.end_ms in speech_crossings:
                    message = "剪点落在原片口播中，请复核剪点。"
                else:
                    try:
                        prompt = build_wan_prompt(draft, settings)
                    except ValueError as error:
                        message = str(error)

            segments.append(PreparedSegment(ordinal, reference, draft, prompt, message))
    return PreparedVideoPlan(info, evidence, transcript, outline, tuple(segments), tuple(warnings))


def _publish_proxy(
    publish: Callable[[Path], str], source: Path, info: VideoInfo, start: int, end: int, destination: Path,
) -> str:
    with heavy.slot(heavy.PRIORITY_PAID):
        path = prepare_director_proxy(source, info, start, end, destination)
    return _media_url(publish(path), "复核片")


def _media_url(address: str, label: str) -> str:
    url = urlsplit(address)
    if url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None:
        raise ValueError(f"导演{label}须通过有效的 HTTPS 地址读取。")
    return address
