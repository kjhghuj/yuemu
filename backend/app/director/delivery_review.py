import json
from collections.abc import Callable, Sequence
from pathlib import Path

import httpx

from app.media.delivery import FPS, ClipReview, GeneratedClip
from app.media.reference import prepare_director_proxy
from app.media.transcript import transcribe_source
from app.providers.director_channel import DirectorChannel
from app.providers.glm import DirectorResponseError, request_director_json

SYSTEM_PROMPT = (
    "你是电商视频交付审核员。核对待交付画面、参考商品图、审核时段和可核查的声音转写。"
    "检查黑屏、商品形变、颜色错误、旧商品信息、语言错误、动作异常或字幕及台词截断。"
    "审核时段以外的画面可能被删除。只有确认字幕、台词和有效动作在剪点前完整结束时，才将 tail_safe 标为 true。"
    "证据不足时选择 review。发现明确错误时选择 retry。通过时选择 pass。"
    '仅返回 JSON {"decision":"pass|retry|review","tail_safe":false}。'
)


def audit_delivery_clip(
    client: httpx.Client, api_key: str | DirectorChannel, *, clip: GeneratedClip, edit_spec: dict, language: str,
    review: ClipReview, voiceover: str | None, image_urls: Sequence[str], workdir: Path,
    publish_proxy: Callable[[Path], str], asr_model_dir: Path | None,
) -> dict:
    if review.blockers:
        return {"decision": "retry", "tail_safe": False, "technical": list(review.blockers)}

    transcript = (
        transcribe_source(clip.path, review.info, model_dir=asr_model_dir).cues
        if asr_model_dir is not None else ()
    )
    if (voiceover or clip.voice_window is not None) and not transcript:
        return {"decision": "review", "tail_safe": False, "technical": ["缺少成片口播转写，需人工核对。"]}
    proxy_path = prepare_director_proxy(clip.path, review.info, 0, review.info.duration_ms, workdir / "audit.mp4")
    response = request_director_json(
        client, api_key, system_prompt=SYSTEM_PROMPT, video_url=publish_proxy(proxy_path), image_urls=image_urls,
        instruction=json.dumps({
            "language": language, "retained_until_ms": (review.frames * 1_000 + FPS - 1) // FPS,
            "tail_review_required": review.tail_review_required, "product_lock": edit_spec.get("product_lock"),
            "planned_subtitles": edit_spec.get("subtitle"), "planned_voice_window": clip.voice_window,
            "planned_voiceover": voiceover, "observed_speech": transcript, "technical_warnings": review.warnings,
        }, ensure_ascii=False),
    )
    decision = response.document.get("decision")
    tail_safe = response.document.get("tail_safe")
    if decision not in ("pass", "retry", "review") or type(tail_safe) is not bool:
        raise DirectorResponseError("导演未返回有效的成片审核结果。")
    if decision == "pass" and review.tail_review_required and not tail_safe:
        decision = "review"
    return {
        "decision": decision, "tail_safe": tail_safe, "request_id": response.request_id,
        "usage": response.usage, "technical": list(review.warnings),
    }
