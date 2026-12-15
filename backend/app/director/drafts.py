import json
import re
from collections.abc import Sequence
from dataclasses import asdict, dataclass

import httpx

from app.director.instructions import (
    _explicit_subtitle_mode, _explicit_voice, _operator_subtitles, _subtitles_pending,
)
from app.director.claims import unsupported_claim
from app.director.outline import SYSTEM_PROMPT, DirectorOutline, DirectorUsage
from app.editing.edit_spec import (
    SEGMENT_SECTIONS, edit_text, project_subtitle, seconds, validate_edit_spec, validate_subtitle, validate_window,
    voice_issues,
)
from app.editing.timeline import Segment
from app.media.transcript import SpeechCue
from app.providers.director_channel import DirectorChannel
from app.providers.glm import DirectorRejected, DirectorResponseError, request_director_json
from app.providers.wan3 import RATIOS, RESOLUTIONS

# 按原片编辑场景改写 selling-point-storyboard、multi-model-shot-prompts 的分镜方法。
# https://github.com/xianyu110/ecommerce-video-skills/tree/9c5363ea354c720d88762832763d94554c2afece
PRODUCT_DIRECTION = (
    "逐镜对照原片与商品图。图1确定款式、轮廓、配色和标识位置，辅图只补充同款可见细节，不拼接不同款式。"
    "每镜聚焦一个能由画面证明的商品特点，用具体动作说明如何看出该特点，不用高级感、爆款等空泛词替代画面。"
    "按原片顺序写明景别和视角、谁从何处接触商品、商品移动方向与落点、镜头如何跟随或保持固定。"
    "区分主体运动与相机运动，只描述原片已有的变化。明确哪些区域替换、哪些保留，遮挡解除前后形状、比例、标识和光影须连续。"
    "看不清的字样和材质不猜测，不新增镜头、演示动作、价格或未经证实的功效。"
)

DRAFT_RULES = PRODUCT_DIRECTION + (
    '仅编辑随附的已实裁无声原片，保留原来的分镜、视角、机位、焦段、动作次序、光线和节奏。'
    'product_lock 写跨镜不变的外观基准，shots.direction 写本镜可见的动作和运镜，visual_prompt 写具体替换步骤与前后衔接，避免重复。'
    '保持已锁定的商品外观。镜头、字幕、口播时间均使用段内毫秒。shots 必须连续覆盖本段全部有效时长。'
    'ordinal 必须等于输入 segment.ordinal，第一镜从 0 开始，最后一镜 end_ms 必须等于 segment.duration_ms，'
    '相邻镜头首尾相接，不使用原片绝对时间或向上取整后的时间。所有可选文字字段没有内容时返回空字符串。'
    '没有核准宣称时 facts_used 为 []。不添加字幕时 subtitle 为 {"mode":"none","style":"","cues":[],"pending":false}。'
    '字幕只依据画面可见原文和已核准时间点，用户提供的字幕逐字保留。画面指令不重复台词或字幕。'
    '按指定语言给口播安排时间窗，原声和前段口播仅作为证据。'
    '宣称限 facts 中的核准内容，facts_used 写原文摘录。'
    '返回 JSON {"segments":[{"ordinal":1,"role":"段落任务","shots":'
    '[{"start_ms":0,"end_ms":整数,"direction":"原动作与机位"}],'
    '"visual_prompt":"编辑要求","product_lock":"商品外观","text_cleanup":"文字清除",'
    '"subtitle":{"mode":"none 或 replace","style":"","cues":[],"pending":false},'
    '"voiceover":"逐字口播或空串","voice_window":null,"voice_style":"","audio_direction":"声音层",'
    '"visual_constraints":"画面约束","facts_used":[]}]}。'
)


class DraftNeedsReview(ValueError):
    """草案需要人工核对。"""


@dataclass(frozen=True, slots=True)
class DirectorSettings:
    market: str
    language: str
    resolution: str
    ratio: str
    brief: str
    facts: str = ""
    instruction: str = ""
    audio: bool = True
    imported_voice: bool = False


@dataclass(frozen=True, slots=True)
class SegmentDraft:
    ordinal: int
    segment: Segment
    role: str
    shots: tuple[dict, ...]
    visual_prompt: str
    voiceover: str
    edit_spec: dict
    warnings: tuple[str, ...]
    usage: tuple[DirectorUsage, ...]


def draft_wan_segment(
    client: httpx.Client,
    api_key: str | DirectorChannel,
    *,
    outline: DirectorOutline,
    ordinal: int,
    settings: DirectorSettings,
    silent_clip_url: str,
    product_image_urls: Sequence[str],
    utterances: Sequence[SpeechCue] = (),
    previous: SegmentDraft | None = None,
    segment_instruction: str = "",
) -> SegmentDraft:
    if type(ordinal) is not int or not 1 <= ordinal <= len(outline.timeline.segments):
        raise ValueError("导演片段序号无效。")
    if settings.resolution not in RESOLUTIONS or settings.ratio not in RATIOS:
        raise ValueError("导演使用的 Wan3 分辨率或画幅无效。")

    segment = outline.timeline.segments[ordinal - 1]
    start, end = segment.start_ms, segment.end_ms
    duration_ms = end - start
    directions = (segment_instruction, settings.instruction, settings.brief)
    captions = _approved_captions(directions, start, end)
    visible = _visible_captions(outline, start, end)
    mode = _explicit_subtitle_mode(*directions)
    if captions["timed_by_user"] and mode != "none":
        mode = "replace"

    requested_voice = next((value for text in directions if (value := _explicit_voice(text)) is not None), None)
    suppress_voice = not settings.audio or settings.imported_voice or requested_voice is False
    require_voice = requested_voice is True and not suppress_voice
    shared_lock = (previous.edit_spec["product_lock"]
                   if previous is not None and not previous.edit_spec["draft_pending"] else None)
    matching = [cue for cue in utterances if cue["start_ms"] < end and cue["end_ms"] > start]
    packet = {
        "project": asdict(settings),
        "segment": {
            "ordinal": ordinal, "start_ms": start, "end_ms": end, "duration_ms": duration_ms,
            "target_seconds": segment.generation_seconds, "instruction": segment_instruction,
        },
        "previous": {
            "product_lock": shared_lock, "last_shot": previous.shots[-1] if previous is not None else None,
            "voiceover": previous.voiceover if previous is not None else "",
        },
        "voice_required": require_voice,
        "voice_suppressed": suppress_voice,
        "subtitle_mode": mode,
        "approved_subtitles": captions["cues"],
        "visible_subtitles": visible,
        "source_utterances": matching,
    }
    response = _request(client, api_key, DRAFT_RULES, packet, silent_clip_url, product_image_urls)
    usage = [DirectorUsage("draft", response.request_id, response.usage)]
    rows = response.document.get("segments")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise DraftNeedsReview("导演须为当前片段返回一条草案。")
    row = rows[0]
    if type(row.get("ordinal")) is not int or row["ordinal"] != ordinal:
        raise DraftNeedsReview("导演返回的片段序号与原片不符。")

    role = edit_text(row.get("role"), 240, "段落任务", required=True).strip()
    shots = _checked_shots(row.get("shots"), duration_ms)
    visual = edit_text(row.get("visual_prompt"), 1600, "画面编辑要求", required=True).strip()
    lock = shared_lock or edit_text(row.get("product_lock"), 1500, "商品外观基准", required=True).strip()
    section_labels = ("画面文字清除", "声音层", "画面约束")
    fields = {name: edit_text(row.get(name, ""), 1000, label).strip()
              for name, label in zip(SEGMENT_SECTIONS, section_labels)}
    warnings: list[str] = []
    if unsupported_claim("", "\n".join([role, visual, lock, *(shot["direction"] for shot in shots), *fields.values()]),
                          row.get("facts_used", []), settings.facts):
        warnings.append("商品宣称缺少已核准的事实依据，请复核画面方案。")

    voice, window, voice_style, issues = ("", None, "", []) if suppress_voice else _checked_voice(row, duration_ms, settings)
    if require_voice and not voice:
        repair_rules = (
            '只修正当前片段的指定语言口播和朗读时间。使用商品图可见外观或 facts 的核准内容。'
            '请返回 JSON 对象，字段为 voiceover、voice_window、voice_style 和 facts_used。'
            '时间必须是段内整数毫秒，台词须为可逐字朗读的单行。'
        )
        try:
            fixed = _request(client, api_key, repair_rules, packet, silent_clip_url, product_image_urls)
            usage.append(DirectorUsage("voice", fixed.request_id, fixed.usage))
            voice, window, voice_style, issues = _checked_voice(fixed.document, duration_ms, settings)
        except DirectorRejected:
            raise
        except DirectorResponseError:
            issues.append("导演未返回完整的口播修正方案。")
        if not voice:
            issues.append("本段要求生成口播，台词或朗读时间尚待补全。")
    warnings.extend(issues)
    if window and _explicit_voice(fields["audio_direction"]) is False:
        fields["audio_direction"] = ""
    subtitle = _checked_subtitle(row.get("subtitle"), mode, captions, visible, duration_ms, settings.language)
    spec = validate_edit_spec({
        **fields, "product_lock": lock, "subtitle": subtitle, "voice_style": voice_style,
        "voice_window": window, "voice_required": require_voice, "draft_pending": bool(warnings),
    }, duration_ms, segment=True)
    if subtitle["pending"]:
        warnings.append("字幕文字或时间缺少依据，请核对后再生成。")
    return SegmentDraft(ordinal, segment, role, shots, visual, voice, spec, tuple(warnings), tuple(usage))


def build_wan_prompt(draft: SegmentDraft, settings: DirectorSettings) -> str:
    spec = draft.edit_spec
    subtitle = spec["subtitle"]
    if spec["draft_pending"] or subtitle["pending"]:
        raise DraftNeedsReview(" ".join(draft.warnings) or "片段草案或字幕仍待复核。")
    duration_ms = draft.segment.end_ms - draft.segment.start_ms
    requested_ms = draft.segment.generation_seconds * 1000
    shot_text = "\n".join(
        f'{seconds(shot["start_ms"])}–{seconds(shot["end_ms"])}：{shot["direction"]}' for shot in draft.shots
    )
    opening = (
        "以 <视频1> 为唯一编辑底片，锁定构图、镜头、机位、运镜、焦段、光线和剪辑点。"
        f"逐镜按原顺序保留动作。\n{shot_text}\n本段任务：{draft.role}"
    )
    product = (
        f'以 <图片1> 锁定新商品外观。{spec["product_lock"]}\n'
        f"辅助图只供角度和细节参考。{draft.visual_prompt}"
    )
    cleanup = spec["text_cleanup"] or ("移除待替换的烧录字幕并恢复底材，保留场景固有文字。"
                                        if subtitle["mode"] == "replace" else "保留原片文字。")
    captions = ["本段不添加替换字幕。"]
    if subtitle["mode"] == "replace":
        captions = [f'字幕样式：{subtitle["style"]}。只显示以下核准字幕。']
        captions.extend(
            f'{seconds(cue["start_ms"])}–{seconds(cue["end_ms"])}："{cue["text"]}"'
            for cue in subtitle["cues"]
        )

    window = spec["voice_window"]
    if not settings.audio:
        audio = "整段静音。"
    elif settings.imported_voice:
        audio = "合片使用已导入的配音轨。本段去除原人声，不生成台词。"
    elif window and draft.voiceover:
        audio = (
            (spec["audio_direction"] or "去除原人声，保留适合场景的环境声。")
            + f'\n使用 {settings.language} 画外音，{spec["voice_style"]}，无需对口型。'
            f'在 {seconds(window["start_ms"])} 至 {seconds(window["end_ms"])} 自然读完。'
            f'只逐字朗读："{draft.voiceover}"'
        )
    else:
        audio = (spec["audio_direction"] or "去除原人声，保留适合场景的环境声。") + "\n本段不生成口播。"

    constraints = [
        spec["visual_constraints"],
        f"输出 {settings.ratio}、{settings.resolution}，有效内容到 {seconds(duration_ms)}，"
        f"请求时长 {seconds(requested_ms)}，目标市场 {settings.market or '未指定'}。",
        "保持商品外观与原有节奏，不新增镜头或未经核准的功效、价格和性能宣称。",
    ]
    if requested_ms > duration_ms:
        tail = "跨剪点字幕保持末帧样式。" if subtitle.get("tail_text") else ""
        constraints.append(
            f"取整余量 {seconds(duration_ms)}–{seconds(requested_ms)} 冻结末帧并静音，"
            f"无新动作、字幕或台词。{tail}"
        )
    sections = (
        ("一、商品替换", product), ("二、画面文字清除", cleanup), ("三、字幕替换", "\n".join(captions)),
        ("四、声音层", audio), ("五、画面约束", "\n".join(filter(None, constraints))),
    )
    return "\n\n".join((opening, *(f"{name}\n{value}" for name, value in sections)))


def _request(client, key, rules, packet, video_url, images):
    return request_director_json(
        client, key, system_prompt=SYSTEM_PROMPT, instruction=rules + "\n" + json.dumps(packet, ensure_ascii=False),
        video_url=video_url, image_urls=images,
    )


def _checked_shots(source: list, duration_ms: int) -> tuple[dict, ...]:
    if not isinstance(source, list) or not 1 <= len(source) <= 24:
        raise DraftNeedsReview("导演未返回原片镜头时间轴。")
    previous_end = 0
    shots = []
    for row in source:
        if not isinstance(row, dict):
            raise DraftNeedsReview("导演镜头时间轴格式无效。")
        checked = validate_window({"start_ms": row.get("start_ms"), "end_ms": row.get("end_ms")}, duration_ms, "镜头")
        if checked["start_ms"] != previous_end:
            raise DraftNeedsReview("导演镜头必须连续覆盖本段原片。")
        direction = edit_text(row.get("direction"), 180, "镜头动作", required=True).strip()
        shots.append({**checked, "direction": direction})
        previous_end = checked["end_ms"]
    if previous_end != duration_ms:
        raise DraftNeedsReview("导演镜头未覆盖本段末尾。")
    if sum(len(f'{seconds(s["start_ms"])}–{seconds(s["end_ms"])} {s["direction"]}') for s in shots) > 3950:
        raise DraftNeedsReview("导演镜头说明过长。")
    return tuple(shots)


def _approved_captions(directions: tuple[str, ...], start: int, end: int) -> dict:
    local = _operator_subtitles(directions[0])
    if local:
        return {"cues": local, "timed_by_user": True}
    shared = _operator_subtitles(directions[1]) or _operator_subtitles(directions[2])
    return project_subtitle({"cues": shared, "timed_by_user": bool(shared)}, start, end)


def _visible_captions(outline: DirectorOutline, start: int, end: int) -> list[dict]:
    visible = [cue for review in outline.review_windows for cue in review.get("visible_subtitles", [])]
    return project_subtitle({"cues": visible}, start, end)["cues"]


def _checked_subtitle(raw, mode: str | None, approved: dict, visible: list[dict], duration_ms: int, language: str) -> dict:
    empty = {"mode": "none", "style": "", "cues": [], "pending": False}
    if not isinstance(raw, dict):
        raw = {}
    if mode == "none" or not (mode == "replace" or raw.get("mode") == "replace"):
        return empty
    style = raw.get("style", "")
    rows = approved["cues"] if approved["timed_by_user"] else raw.get("cues", [])
    pending = not style or (not approved["timed_by_user"] and (
        raw.get("pending") or _subtitles_pending(rows, [{"visible_subtitles": visible}], [], None)
    ))
    if (not approved["timed_by_user"] and isinstance(rows, list)
        and language.casefold() in ("en", "english", "英文", "英语")
        and any(isinstance(cue, dict) and isinstance(cue.get("text"), str)
                and re.search(r"[\u3400-\u9fff]", cue["text"]) and not re.search(r"[A-Za-z]", cue["text"]) for cue in rows)):
        pending = True
    result = {"mode": "replace", "style": style, "cues": rows, "pending": bool(pending)}
    if approved.get("tail_text"):
        result["tail_text"] = approved["tail_text"]
    try:
        return validate_subtitle(result, duration_ms, segment=True)
    except ValueError:
        return {"mode": "replace", "style": "", "cues": [], "pending": True}


def _checked_voice(row: dict, duration_ms: int, settings: DirectorSettings) -> tuple[str, dict | None, str, list[str]]:
    try:
        voice = edit_text(row.get("voiceover", ""), 450, "逐字口播").strip()
        if not voice:
            return "", None, "", []
        raw_window = row.get("voice_window")
        if raw_window is None:
            window = {"start_ms": 250, "end_ms": duration_ms - 250}
            if voice_issues(voice, window, settings.language):
                window = {"start_ms": 0, "end_ms": duration_ms}
        else:
            window = validate_window(raw_window, duration_ms, "口播")
        style = edit_text(row.get("voice_style", ""), 600, "配音风格").strip()
    except ValueError:
        return "", None, "", ["口播台词、声音风格或时间窗格式无效。"]
    issues = voice_issues(voice, window, settings.language)
    if voice and unsupported_claim(voice, "", row.get("facts_used", []), settings.facts):
        issues.append("口播含未经核准的商品宣称。")
    if issues:
        return "", None, "", issues
    return voice, window, style or (f"清晰自然的 {settings.language} 画外音" if voice else ""), []
