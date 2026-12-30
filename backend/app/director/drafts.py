import json
import re
from collections.abc import Sequence
from dataclasses import asdict, dataclass

import httpx

from app.director.instructions import (
    _explicit_subtitle_mode, _explicit_voice, _operator_subtitles, _subtitles_pending, default_bgm,
    original_captions, requested_language, source_audio_request, without_music_instructions,
)
from app.director.claims import unsupported_claim
from app.director.outline import SYSTEM_PROMPT, VISUAL_RULES, DirectorOutline, DirectorUsage
from app.editing.edit_spec import (
    SEGMENT_SECTIONS, edit_text, project_subtitle, seconds, validate_edit_spec, validate_subtitle, validate_window,
    voice_issues,
)
from app.editing.timeline import Segment, VideoMode
from app.jobs.policy import LANGUAGES
from app.media.transcript import SpeechCue
from app.providers.director_channel import DirectorChannel
from app.providers.glm import DirectorRejected, DirectorResponseError, request_director_json
from app.providers.wan3 import RATIOS, RESOLUTIONS

# 按原片编辑场景改写 selling-point-storyboard、multi-model-shot-prompts 的分镜方法。
# https://github.com/xianyu110/ecommerce-video-skills/tree/9c5363ea354c720d88762832763d94554c2afece
PRODUCT_DIRECTION = VISUAL_RULES + (
    "图1确定款式、轮廓、配色和标识位置，辅图按指定用途补充同款可见细节。"
    "区分主体运动与相机运动。只替换指定区域，保留其他主体和背景，遮挡前后保持比例、标识方向与光影连续。"
    "看不清的字样和材质不猜测，不新增镜头、演示动作、价格或未经证实的功效。"
    "区分商品与包装、道具、背景。你看到的是静音复核副本，不声称听到原声，也不据此断言原片无声。"
    "仅当用户明确要求保留 BGM 或原声时，在创作要求中明确保留，合片会使用原片完整音轨，包括原有人声。"
)

DRAFT_RULES = PRODUCT_DIRECTION + (
    '先执行用户的 segment.instruction 和 project.brief，project.preset 仅供缺省参考。'
    '角色、镜头和画面约束只写视觉内容，声音要求只写在声音字段。'
    '按随附的实裁画面编辑，保留原来的分镜、视角、机位、焦段、动作次序、光线和节奏。'
    'role 概括本段编辑目标。product_lock 写图1可见的商品结构和跨镜外观基准，明确不能带入的非商品元素。'
    '有辅助图用途标注时，在 product_lock 中逐一写明对应的 <图片N> 与参考范围，N 按实际上传次序填写。'
    '多部件商品从可见连接点依次写明部件顺序、相对大小和表面反光。'
    '每镜 direction 只写原片可见的主体、景别、场景、起止位置、动作轨迹、机位运动和光影。'
    'replacement 写原物到新品的对应关系、替换边界和保留区域。有明确接触时写接触点和前后遮挡，'
    '看不清时沿用原片相对位置，不指定新动作。商品未入画时维持原镜头。不要在描述里重复时间码。'
    '若创作要求中对原片的描述与实裁片不符，按实裁片保留动作过程，不将推测写成必须生成的姿势。'
    'text_cleanup 区分待移除的叠字、旧字幕及应保留的环境字，描述位置和恢复纹理，未经要求不删除标识。'
    '替换字幕时 subtitle.mode 为 "replace"，style 写位置、对齐、字体、相对字号、颜色、描边和避让区域。'
    'audio_direction 只写用户指定的环境声、音效和音乐，尊重静音要求。voice_style 只写音色、情绪、语速和发音。'
    'reference_has_audio 表示视频生成模型收到的参考片带有音轨。未指定音乐时由系统处理原片 BGM，'
    '不要自行设计、替换或删除音乐，也不要把复核副本的静音状态写入提示词。'
    'keep_source_audio 为 true 时，audio_direction 留空，不删除或重建背景音，仅按用户要求增加口播。'
    'visual_constraints 只列当前素材易出错处，如部件错序、接触穿帮、旧商品残留。描述正文不要包含字段名、层级标题或参数表。'
    '保持已锁定的商品外观。镜头、字幕、口播时间均使用段内毫秒。shots 必须连续覆盖本段全部有效时长。'
    'ordinal 必须等于输入 segment.ordinal，第一镜从 0 开始，最后一镜 end_ms 必须等于 segment.duration_ms，'
    '相邻镜头首尾相接，不使用原片绝对时间或向上取整后的时间。所有可选文字字段没有内容时返回空字符串。'
    '没有核准宣称时 facts_used 为 []。不添加字幕时 subtitle 为 {"mode":"none","style":"","cues":[],"pending":false}。'
    '用户提供的字幕逐字保留。画面指令不重复台词或字幕。'
    'voice_suppressed 为 true 时禁止口播、旁白、配音和朗读字幕，voiceover 和 voice_style 为空串，voice_window 为 null。'
    'voice_required 为 true 时必须提供指定语言的单行逐字台词，voice_window 含整数 start_ms 和 end_ms，'
    '按每秒最多 5 个汉字或 2.5 个英文词安排。原声和前段口播仅作为证据。'
    '宣称限 project.facts 中的核准内容，facts_used 只写核准原文，未提供时必须为空数组。'
    '图中可见的颜色、部件和拍摄动作不填入 facts_used。用保持一致描述还原要求，避免百分比承诺。'
    '只返回一个 JSON 对象，不加代码围栏或解释。以下示例按单镜头展示，按实际镜头拆分。'
    '{"segments":[{"ordinal":%d,"role":"段落任务","shots":'
    '[{"start_ms":0,"end_ms":%d,"direction":"原动作与机位","replacement":"本镜替换与保留要求"}],'
    '"product_lock":"商品外观","text_cleanup":"文字清除",'
    '"subtitle":{"mode":"none","style":"","cues":[],"pending":false},'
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
    video_mode: VideoMode = "wan3"

    @property
    def keep_source_audio(self) -> bool:
        return self.audio and not self.imported_voice and source_audio_request(self.brief) is True


@dataclass(frozen=True, slots=True)
class SegmentDraft:
    ordinal: int
    segment: Segment
    role: str
    shots: tuple[dict, ...]
    image_count: int
    voiceover: str
    voice_language: str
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
    reference_has_audio: bool,
    product_image_urls: Sequence[str],
    utterances: Sequence[SpeechCue] = (),
    previous: SegmentDraft | None = None,
    segment_instruction: str = "",
    attempt: int = 1,
) -> SegmentDraft:
    if type(ordinal) is not int or not 1 <= ordinal <= len(outline.timeline.segments):
        raise ValueError("导演片段序号无效。")
    if settings.resolution not in RESOLUTIONS or settings.ratio not in RATIOS:
        raise ValueError("导演使用的分辨率或画幅无效。")

    segment = outline.timeline.segments[ordinal - 1]
    start, end = segment.start_ms, segment.end_ms
    duration_ms = end - start
    user = (segment_instruction, settings.brief)
    mode = _explicit_subtitle_mode(*user)
    original = mode != "none" and original_captions(settings.brief)
    captions = _approved_captions((*user, "" if mode or original else settings.instruction), start, end)
    visible = _visible_captions(outline, start, end)
    original = original and not captions["timed_by_user"]
    if (original or captions["timed_by_user"]) and mode != "none":
        mode = "replace"
    elif not mode:
        mode = _explicit_subtitle_mode(settings.instruction)

    requested_voice = next((value for text in user if (value := _explicit_voice(text)) is not None), None)
    read_aloud = (original or captions["timed_by_user"]) and _read_captions(settings.brief)
    keep_source_audio = settings.keep_source_audio
    if requested_voice is None and not read_aloud:
        requested_voice = False if keep_source_audio else _explicit_voice(settings.instruction)
    suppress_voice = not settings.audio or settings.imported_voice or requested_voice is False
    read_aloud = read_aloud and not suppress_voice
    require_voice = (requested_voice is True or read_aloud) and not suppress_voice
    voice_language = requested_language(*user)
    subtitle_language = requested_language(*user, subtitle=True)
    if read_aloud:
        subtitle_language = subtitle_language or voice_language
        voice_language = voice_language or subtitle_language
        # 指定双语时不能把另一种语言的字幕直接当成逐字台词。
        read_aloud = voice_language == subtitle_language
    voice_language = voice_language or settings.language
    subtitle_language = subtitle_language or settings.language
    shared_lock = (previous.edit_spec["product_lock"]
                   if previous is not None and not previous.edit_spec["draft_pending"] else None)
    matching = [cue for cue in utterances if cue["start_ms"] < end and cue["end_ms"] > start]
    project = asdict(settings)
    project["preset"] = project.pop("instruction")
    project.update(language=voice_language, subtitle_language=subtitle_language)
    packet = {
        "project": project,
        "segment": {
            "ordinal": ordinal, "start_ms": start, "end_ms": end, "duration_ms": duration_ms,
            "target_seconds": segment.generation_seconds, "instruction": segment_instruction,
        },
        "previous": {
            "product_lock": shared_lock, "last_shot": previous.shots[-1] if previous is not None else None,
            "voiceover": previous.voiceover if previous is not None and not suppress_voice else "",
        },
        "voice_required": require_voice,
        "voice_suppressed": suppress_voice,
        "keep_source_audio": keep_source_audio,
        "reference_has_audio": reference_has_audio,
        "subtitle_mode": mode,
        "approved_subtitles": captions["cues"],
        "visible_subtitles": visible,
        "source_utterances": matching,
    }
    rules = DRAFT_RULES % (ordinal, duration_ms)
    if not suppress_voice:
        rules = f"如有口播，台词只用{LANGUAGES[voice_language]}，不得套用其他语言。" + rules
    if original:
        rules = (
            f"按本段镜头原创{LANGUAGES[subtitle_language]}广告字幕，不翻译水印，不套用旧字幕时间。"
            'subtitle.mode 为 replace，填写 style 和非空 cues，pending 为 false。'
            '每条仅含 start_ms、end_ms、text，按段内整数毫秒顺序排列，不重叠，不超出有效片长。'
            '要求朗读时，同语种逐字一致，不同语种按口播语言翻译，按实际可读时长精简文案。'
        ) + rules
    else:
        rules = f"字幕只依据画面可见原文和已核准时间点，需翻译时用{LANGUAGES[subtitle_language]}。" + rules
    if settings.video_mode == "happywan":
        packet["review_windows"] = [w for w in outline.review_windows if w["readable"]]
        rules = (
            "一次生成全片。只返回一条全片草案，段内时间就是全片时间。复核窗有重叠，按时间去重。"
            "保持人物身份、场景、商品和光影连续。如有口播，统一音色。按原片顺序精炼为最多 24 个连续镜头组，"
            "相邻短镜头可合写但不遗漏动作和替换范围。"
        ) + rules.replace("不使用原片绝对时间或向上取整后的时间", "不使用向上取整后的时间")
        if not outline.review_windows and mode == "none":
            rules = (
                "直接观察随附全片和有序商品图，先简述可见动作与商品，再逐镜撰写替换方案。"
                "不要添加字幕。按原片时间轴连续覆盖全部镜头。"
            ) + rules.replace('{"segments":', '{"summary":"简短画面摘要","segments":')
    response = _request(client, api_key, rules, packet, silent_clip_url, product_image_urls, "draft", ordinal, attempt)
    usage = [DirectorUsage("draft", response.request_id, response.usage)]
    rows = response.document.get("segments")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise DraftNeedsReview("导演须为当前片段返回一条草案。")
    row = rows[0]
    if type(row.get("ordinal")) is not int or row["ordinal"] != ordinal:
        raise DraftNeedsReview("导演返回的片段序号与原片不符。")

    role = edit_text(row.get("role"), 240, "段落任务", required=True).strip()
    shots = _checked_shots(row.get("shots"), duration_ms)
    edit_text("".join(shot["replacement"] for shot in shots), 1600, "画面编辑要求", required=True)
    lock = shared_lock or edit_text(row.get("product_lock"), 1500, "商品外观基准", required=True).strip()
    section_labels = ("画面文字清除", "声音层", "画面约束")
    fields = {name: edit_text(row.get(name, ""), 1000, label).strip()
              for name, label in zip(SEGMENT_SECTIONS, section_labels)}
    if keep_source_audio:
        fields["audio_direction"] = "合片时保留原片背景音，使用原片完整音轨。不要生成背景音乐、环境声或音效。"
    elif default_bgm(*user):
        bgm = ("保留参考视频中已有的背景音乐（BGM），与画面节奏对齐，不带入原有说话声。没有背景音乐时不另配乐。"
               if reference_has_audio else "参考视频没有音轨，不添加背景音乐。")
        fields["audio_direction"] = bgm + without_music_instructions(fields["audio_direction"])
    warnings: list[str] = []
    if unsupported_claim("", "", row.get("facts_used", []), settings.facts):
        warnings.append("导演引用了未核准的商品事实，请核对宣称来源。")
    sections = [("编辑目标", role), ("商品外观", lock), *zip(section_labels, fields.values())]
    sections.extend((f"第{i}镜", shot["direction"] + "\n" + shot["replacement"]) for i, shot in enumerate(shots, 1))
    for label, value in sections:
        value = re.sub(r'(?:保证|100[%％])(?=保留原|还原原|复刻原|(?:画面|光影|比例|外观|动作|镜头)(?:一致|连续|不变))', '', value)
        if unsupported_claim("", value, [], settings.facts):
            warnings.append(f"{label}含未经核准的价格、数值或商品宣称，请复核。")
            break

    subtitle = _checked_subtitle(row.get("subtitle"), mode, captions, visible, duration_ms, subtitle_language, original)
    if original and unsupported_claim("", " ".join(cue["text"] for cue in subtitle["cues"]), [], settings.facts):
        warnings.append("原创字幕含未经核准的商品宣称。")
    voice, window, voice_style, issues = "", None, "", []
    if read_aloud and (subtitle["pending"] or not subtitle["cues"] or subtitle.get("tail_text")):
        voice, window, issues = "", None, ["逐字朗读需要有效且不跨剪点的字幕，请核对字幕时间。"]
    elif read_aloud:
        cues = subtitle["cues"]
        narration = {
            **row,
            "voiceover": " ".join(cue["text"] for cue in cues),
            "voice_window": {"start_ms": cues[0]["start_ms"], "end_ms": cues[-1]["end_ms"]},
        }
        voice, window, voice_style, issues = _checked_voice(narration, duration_ms, voice_language, settings.facts)
        if not voice:
            issues.append("要求逐字朗读，请核对字幕文案和可用朗读时长。")
    elif not suppress_voice:
        voice, window, voice_style, issues = _checked_voice(row, duration_ms, voice_language, settings.facts)
    if require_voice and not voice and not read_aloud:
        repair_rules = (
            f'只修正当前片段的{LANGUAGES[voice_language]}口播和朗读时间。使用商品图可见外观或 facts 的核准内容。'
            '请返回 JSON 对象，字段为 voiceover、voice_window、voice_style 和 facts_used。'
            'facts_used 只列 project.facts 的核准原文，未提供时返回 []，不得填入素材描述或字幕。'
            '时间必须是段内整数毫秒，台词须为可逐字朗读的单行。'
        )
        try:
            fixed = _request(client, api_key, repair_rules, packet, silent_clip_url, product_image_urls, "voice", ordinal, attempt)
            usage.append(DirectorUsage("voice", fixed.request_id, fixed.usage))
            voice, window, voice_style, issues = _checked_voice(fixed.document, duration_ms, voice_language, settings.facts)
        except DirectorRejected:
            raise
        except DirectorResponseError:
            issues.append("导演未返回完整的口播修正方案。")
        if not voice:
            issues.append(f"需要口播，请在创作要求中补充简短的{LANGUAGES[voice_language]}台词，或明确写「不生成口播」后重新预览。")
    warnings.extend(issues)
    # 口播只由已校验的逐字台词控制，防止声音描述又引入口播或其他语言。
    sound = fields["audio_direction"]
    if _explicit_voice(sound) is not None or "朗读" in sound:
        fields["audio_direction"] = "。".join(
            part for part in re.split(r"[。；，\n]", sound)
            if part and "朗读" not in part and (
                _explicit_voice(part) is None or (not window and part.strip() in ("全片静音", "整段静音"))
            )
        )
    spec = validate_edit_spec({
        **fields, "product_lock": lock, "subtitle": subtitle, "voice_style": voice_style,
        "voice_window": window, "voice_required": require_voice, "keep_source_audio": keep_source_audio,
        "draft_pending": bool(warnings),
    }, duration_ms, segment=True)
    if subtitle["pending"]:
        warnings.append("原创字幕缺少有效的文案、样式或段内时间，请核对。" if original else "字幕文字或时间缺少依据，请核对后再生成。")
    return SegmentDraft(ordinal, segment, role, shots, len(product_image_urls), voice, voice_language,
                        spec, tuple(warnings), tuple(usage))


def build_wan_prompt(draft: SegmentDraft, settings: DirectorSettings) -> str:
    spec = draft.edit_spec
    subtitle = spec["subtitle"]
    if spec["draft_pending"] or subtitle["pending"]:
        raise DraftNeedsReview(" ".join(draft.warnings) or "片段草案或字幕仍待复核。")
    duration_ms = draft.segment.end_ms - draft.segment.start_ms
    requested_ms = draft.segment.generation_seconds * 1000

    def timeline(field: str) -> str:
        return "\n".join(
            f'{seconds(shot["start_ms"])}–{seconds(shot["end_ms"])} {shot[field]}' for shot in draft.shots
        )

    opening = (
        f"视频编辑。以 <视频1> 为唯一底片。本段目标：{draft.role.rstrip('。')}。"
        "锁定原片构图、分镜、机位、运镜、焦段、光线和剪辑点。\n"
        f"完整动作按原顺序保留（段内时间）：\n{timeline('direction')}\n"
        "仅修改下列指定内容，其余维持原片。禁止新增镜头、改变场景或动作节奏。"
    )
    references = ""
    if draft.image_count > 1:
        names = "、".join(f"<图片{i}>" for i in range(2, draft.image_count + 1))
        references = f"{names} 仅按标注用途补充细节，不改变主图款式。\n"
    product = (
        f'以 <图片1> 锁定新商品外观。{spec["product_lock"]}\n'
        f"{references}按原分镜逐镜替换，保持部件顺序、比例及连接方式：\n{timeline('replacement')}"
    )
    cleanup = spec["text_cleanup"] or ("移除待替换的烧录字幕并恢复底材，保留场景固有文字。"
                                        if subtitle["mode"] == "replace" else "保留原片文字。")
    captions = ["本段不新增字幕或其他叠字。"]
    if subtitle["mode"] == "replace" and subtitle["cues"]:
        captions = [f'字幕样式：{subtitle["style"].rstrip("。")}。除下列核准字幕外不新增画面文字。']
        captions.extend(
            f'第 {seconds(cue["start_ms"])}–{seconds(cue["end_ms"])}："{cue["text"]}"'
            for cue in subtitle["cues"]
        )

    window = spec["voice_window"]
    sound = spec["audio_direction"] or "按画面动作生成自然环境声。"
    if not settings.audio:
        audio = "整段静音。"
    elif settings.imported_voice:
        audio = "合片使用已导入的配音轨。本段去除原人声，不生成台词。"
    elif window and draft.voiceover:
        audio = (
            f'{sound}\n使用{LANGUAGES[draft.voice_language]}画外音。{spec["voice_style"].rstrip("。")}。'
            f'不新增说话人，无需对口型。于 {seconds(window["start_ms"])} 开始，{seconds(window["end_ms"])} 前自然读完。\n'
            f'只逐字朗读："{draft.voiceover}"'
        )
    else:
        audio = sound + "\n本段不生成口播。不要新增旁白、配音或朗读字幕。"

    constraints = [
        spec["visual_constraints"],
        "保持主图商品外观、原片实拍质感、光影和剪辑节奏。禁止旧商品残留、新增滤镜或未经核实的材质、价格、功效和性能宣称。",
        f"输出 {settings.ratio}，{settings.resolution}，有效内容到 {seconds(duration_ms)}，请求时长 {seconds(requested_ms)}。",
    ]
    if requested_ms > duration_ms:
        tail = "跨剪点字幕保持末帧样式。" if subtitle.get("tail_text") else ""
        constraints.append(
            f"取整余量 {seconds(duration_ms)}–{seconds(requested_ms)} 冻结末帧并静音，"
            f"无新动作、字幕或台词。{tail}"
        )
    if settings.video_mode == "happywan":
        images = "、".join(f"@图{i}" for i in range(1, draft.image_count + 1))
        lock = re.sub(r"<图片(\d+)>", r"@图\1", spec["product_lock"])
        shots = "\n".join(
            f'{seconds(shot["start_ms"])}–{seconds(shot["end_ms"])} {shot["direction"]}。{shot["replacement"]}'
            for shot in draft.shots
        )
        shots = re.sub(r"<图片(\d+)>", r"@图\1", shots).replace("<视频1>", "@视频1")
        sections = (
            ("一、参考素材", f"@视频1 为完整底片。商品图按顺序为{images}。以 @图1 锁定款式，辅助图仅补充标注细节。"),
            ("二、全片一致性", f"{draft.role}。{lock}\n保持人物、场景、光影、机位与剪辑节奏，除指定替换外保留原片。"),
            ("三、全片分镜与商品替换", shots),
            ("四、声音设计", audio + ("\n口播保持统一音色与声场，按原片节奏自然衔接。" if window else "")),
            ("五、字幕与画面文字", "\n".join([cleanup, *captions])),
            ("六、生成约束", "\n".join(filter(None, constraints))),
        )
        return "\n\n".join(f"{name}\n{value}" for name, value in sections)
    sections = (
        ("一、商品替换", product), ("二、画面文字清除", cleanup), ("三、字幕替换", "\n".join(captions)),
        ("四、声音层", audio), ("五、画面约束", "\n".join(filter(None, constraints))),
    )
    return "\n\n".join((opening, *(f"{name}\n{value}" for name, value in sections)))


def _request(client, key, rules, packet, video_url, images, stage, ordinal, attempt):
    return request_director_json(
        client, key, system_prompt=SYSTEM_PROMPT, instruction=rules + "\n" + json.dumps(packet, ensure_ascii=False),
        video_url=video_url, image_urls=images, stream=True,
        stage=stage, ordinal=ordinal, attempt=attempt,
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
        replacement = row.get("replacement")
        if not isinstance(replacement, str) or not replacement.strip():
            raise DraftNeedsReview("每个镜头都须说明替换和保留范围。")
        shots.append({**checked, "direction": direction, "replacement": replacement.strip()})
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


def _checked_subtitle(raw, mode: str | None, approved: dict, visible: list[dict], duration_ms: int, language: str,
                      original: bool = False) -> dict:
    empty = {"mode": "none", "style": "", "cues": [], "pending": False}
    if not isinstance(raw, dict):
        raw = {}
    if mode == "none" or not (mode == "replace" or raw.get("mode") == "replace"):
        return empty
    style = raw.get("style", "")
    rows = approved["cues"] if approved["timed_by_user"] else raw.get("cues", [])
    pending = not style or (not approved["timed_by_user"] and (
        raw.get("pending") or not rows or
        (not original and _subtitles_pending(rows, [{"visible_subtitles": visible}], [], None))
    ))
    if (not approved["timed_by_user"] and isinstance(rows, list)
        and language.casefold() in ("en", "english", "英文", "英语", "ms")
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


def _read_captions(brief: str) -> bool:
    return any(
        "字幕" in clause and ("朗读" in clause or ("口播" in clause and "一致" in clause))
        and not re.search(r"不|无须|无需|禁止|取消", clause)
        for clause in re.split(r"[，。；！？\n]", brief)
    )


def _checked_voice(row: dict, duration_ms: int, language: str, facts: str) -> tuple[str, dict | None, str, list[str]]:
    try:
        voice = edit_text(row.get("voiceover", ""), 450, "逐字口播").strip()
        if not voice:
            return "", None, "", []
        raw_window = row.get("voice_window")
        if raw_window is None:
            window = {"start_ms": 250, "end_ms": duration_ms - 250}
            if voice_issues(voice, window, language):
                window = {"start_ms": 0, "end_ms": duration_ms}
        else:
            window = validate_window(raw_window, duration_ms, "口播")
        style = edit_text(row.get("voice_style", ""), 600, "配音风格").strip()
        if requested_language(style) not in (None, language):
            style = ""
    except ValueError:
        return "", None, "", ["口播台词、声音风格或时间窗格式无效。"]
    issues = voice_issues(voice, window, language)
    if voice and unsupported_claim(voice, "", row.get("facts_used", []), facts):
        issues.append("口播含未经核准的商品宣称。")
    if issues:
        return "", None, "", issues
    return voice, window, style or ("发音清晰，语气自然" if voice else ""), []
