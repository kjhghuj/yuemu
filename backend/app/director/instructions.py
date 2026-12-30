"""迁移自 SV3.0 的字幕时间和声音指令识别。"""
import re
from decimal import Decimal

from app.jobs.policy import LANGUAGES


_CAPTION_CLOCK = r'\d+(?::\d{1,2}){0,2}(?:[.,]\d{1,3})?'
_CAPTION_LABEL = re.compile(r'字幕|subtitles|captions', re.I)
_VOICE = r'(?:AI\s*)?(?:口播|配音|女声|男声|画外音|旁白|voice[- ]?over|narration)'
_LANGUAGE_CODES = {label: code for code, label in LANGUAGES.items()}
_LANGUAGE_CODES.update(英文="en", 普通话="zh", english="en")
_LANGUAGE = "(?:" + "|".join(_LANGUAGE_CODES) + ")"
_SOURCE_AUDIO = (
    r'(?:(?:原片|原?视频|原有|原来|原始|原)[中里]?的?\s*)?(?:背景音(?:乐)?|背景声|环境[音声]|BGM|(?:完整)?音轨|原声)'
    r'|(?:原片|原?视频)的?(?:声音|音频)'
)
_KEEP = r'(?:(?:原样)?保留|沿用|保持|(?:不要?|禁止)(?:擅自)?(?:删除?|去掉|去除|移除|替换))'
_DROP = r'(?:(?:不要?|不需要|无需|禁止)保留|删除?|去掉|去除|移除|替换|取消|不要)'
_AUDIO_REQUEST = re.compile(
    rf'(?P<keep>{_KEEP}\s*(?:{_SOURCE_AUDIO})|(?:{_SOURCE_AUDIO})\s*(?:{_KEEP}|不变))'
    rf'|全片静音|整段静音|{_DROP}\s*(?:{_SOURCE_AUDIO})|(?:{_SOURCE_AUDIO})\s*{_DROP}', re.I,
)
_MUSIC = re.compile(
    r'BGM|背景音|配乐|音乐(?!盒)|原声|音轨|静音|无声|不要(?:任何)?声音|只(?:保留|留|要)(?:人声|口播)|\b(?:music|mute)\b', re.I,
)
_SECTION_HEADING = re.compile(r'^\s*(?:【([^】]+)】|#{1,6}\s+(.+?)|([^\d：:。！？!?\n]{1,70})[：:]|[一二三四五]、(.+?))\s*$')
_TIMED_CAPTION = re.compile(
    rf'(?<![\d.])(?P<start>{_CAPTION_CLOCK})[ \t]*(?P<start_unit>毫秒|ms|秒|s)?[ \t]*'
    rf'(?P<separator>-->|[–—~～-]|至)[ \t]*(?P<end>{_CAPTION_CLOCK})[ \t]*(?P<end_unit>毫秒|ms|秒|s)?'
    r'[ \t]*(?:[：:][ \t]*|[\r\n]+)[ \t]*(?P<text>[^\r\n]+)', re.I,
)


def _caption_ms(value, unit):
    time = Decimal(0)
    for field in value.replace(',', '.').split(':'):
        time = time * 60 + Decimal(field)
    return int(time if (unit or '').casefold() in ('毫秒', 'ms') else time * 1000)


def _caption_section(source, index):
    start = source.rfind('\n', 0, index) + 1
    if _CAPTION_LABEL.search(source[start:index]):
        return True
    for line in reversed(source[:start].splitlines()):
        heading = _SECTION_HEADING.fullmatch(line)
        if heading:
            return _CAPTION_LABEL.search(' '.join(filter(None, heading.groups()))) is not None
    return None


def _operator_subtitles(*instructions):
    cues = []
    quotes = {'"': '"', '“': '”', '「': '」', '『': '』'}
    for source in instructions:
        for match in _TIMED_CAPTION.finditer(source):
            fields = match.groupdict()
            wording = fields['text'].strip().removesuffix('\\').rstrip()
            quoted = len(wording) > 1 and quotes.get(wording[0]) == wording[-1]
            section = _caption_section(source, match.start())
            if fields['separator'] != '-->' and not section and not (section is None and quoted):
                continue
            if quoted:
                wording = wording[1:-1]
            start = _caption_ms(fields['start'], fields['start_unit'] or fields['end_unit'])
            end = _caption_ms(fields['end'], fields['end_unit'] or fields['start_unit'])
            cues.append({'start_ms': start, 'end_ms': end, 'text': wording})
    return cues


def _subtitles_pending(cues, reviews, operator, previous):
    if not isinstance(cues, list) or not cues or any(not isinstance(cue, dict) or cue.keys() != {'start_ms', 'end_ms', 'text'}
                                                    or type(cue['start_ms']) is not int or type(cue['end_ms']) is not int for cue in cues):
        return True
    observed = [source for review in reviews for source in review.get('visible_subtitles', [])]
    reviewed = previous['cues'] if previous and not previous.get('pending') else []
    if any(approved not in cues for approved in operator):
        return True
    for cue in cues:
        if cue in operator or cue in reviewed:
            continue
        if not any(abs(cue['start_ms'] - source['start_ms']) <= 350 and abs(cue['end_ms'] - source['end_ms']) <= 350
                   for source in observed):
            return True
    return False


def requested_language(*texts: str, subtitle: bool = False) -> str | None:
    """按来源优先级取同一项的最后一次明确指定，字幕和口播互不覆盖。"""
    term = r'(?:字幕|subtitles|captions)' if subtitle else _VOICE
    pattern = re.compile(
        r'(?P<ignore>(?:不要|无需|取消|禁止|不生成|去除|删除|原片的?|原有的?)\s*)?'
        rf'(?:(?P<before>{_LANGUAGE})\s*(?:的|进行)?\s*{term}|'
        rf'{term}(?:语言)?\s*(?:改成|改为|换成|使用|采用|用|为|[：:])\s*(?P<after>{_LANGUAGE}))', re.I,
    )
    for text in texts:
        matches = [m for m in pattern.finditer(text) if not m["ignore"]]
        if matches:
            match = matches[-1]
            return _LANGUAGE_CODES[(match["before"] or match["after"]).lower()]
    return None


def _explicit_subtitle_mode(*texts):
    for value in filter(None, texts):
        if re.search(r'(?:不要|无需|不需要|禁止|不添加|不加|不生成|取消)(?:任何|新的?|生成|英文|画面){0,3}'
                     r'(?:(?:口播|配音|旁白|画外音)\s*[和与或、及]\s*)?字幕|no (?:new )?(?:subtitles|captions)', value, re.I):
            return 'none'
        if requested_language(value, subtitle=True) or re.search(
            r'新字幕|字幕[^。！？\n]{0,45}(?:译|翻|润色|改为)|(?:替换|添加|叠加|烧录)字幕|'
            r'(?:translate|replace|add|burn)[^.!?\n]{0,30}(?:subtitles|captions)', value, re.I,
        ):
            return 'replace'
    return None


def original_captions(brief: str) -> bool:
    if re.search(r'翻译|译为|译成|对齐|沿用原字幕|translate', brief, re.I):
        return False
    return any(
        re.search(r'(?:原创|创作|撰写|编写|生成|新写).*字幕', clause)
        and not re.search(r'不要|无需|不生成|禁止|取消|保留原|旧字幕|原字幕|口播.*字幕', clause)
        for clause in re.split(r'[，。；！？\n]', brief)
    )


def unambiguous_no_subtitles(brief: str, instruction: str) -> bool:
    """只识别明确取消全部字幕的要求。未说明、仅禁止某种语言或仍需对齐时保留复核。"""
    if _explicit_subtitle_mode(brief) != "none":
        return False
    remaining = re.sub(
        r"(?:^|[。；，、：\s,;:])(?:请)?(?:(?:不要|无需|不需要|禁止|不添加|不加|取消|不生成)"
        r"(?:任何|新|新的)?(?:(?:口播|配音|旁白|画外音)\s*[和与或、及]\s*)?字幕|no (?:new )?(?:subtitles|captions))"
        r"(?=$|[。；，、！\s,;.!])", " ", f"{brief}\n{instruction}", flags=re.I,
    )
    return not _CAPTION_LABEL.search(remaining) and not _operator_subtitles(brief, instruction)


def _explicit_voice(value):
    if not value:
        return None
    term = _VOICE
    old_voice = (r'(?:去除|移除|删除|清除|不要|不保留|消除)\s*(?:视频中?的?|全片的?)?\s*'
                 r'(?:原片的?|原来的?|原有的?|原|旧)\s*(?:全部|所有)?\s*(?:人声|口播|配音|画外音|旁白)')
    value = re.sub(old_voice, '', value, flags=re.I)
    value = re.sub(r'(?:原片的?|原有的?|原|旧)\s*(?:口播|配音|画外音|旁白)', '', value, flags=re.I)
    negative = (rf'全片静音|整段静音|(?:无|没有){term}(?!素材|文件|参考)|'
                rf'{term}\s*(?:不要|不需要|关闭|取消)(?=$|[。；，、！\s,;.!])|'
                r'(?:不要|无需|不需要|不加|不添加|不生成|不启用|不开启?|不用|不使用|不出现|不做|禁止|关闭|取消|去掉|去除|否定|不)'
                rf'\s*(?:有|任何(?:形式的)?|新增|新的?|{_LANGUAGE}|生成|添加|开启|启用|使用|出现){{0,3}}\s*(?:字幕\s*[和与或、及]\s*)?'
                + term + rf'(?:\s*(?:和|与|及|或|、)?\s*{term})*' +
                r'|\b(?:no|without) (?:new )?(?:voice[- ]?over|narration)\b')
    matched = list(re.finditer(rf'(?P<off>{negative})|{term}', value, re.I))
    return matched[-1].lastgroup != 'off' if matched else None


def source_audio_request(*texts: str) -> bool | None:
    for text in texts:
        matches = list(_AUDIO_REQUEST.finditer(text))
        if matches:
            return matches[-1]["keep"] is not None
    return None


def default_bgm(*texts: str) -> bool:
    """口播、字幕等要求不改变默认配乐，明确的原声和音乐要求沿用用户方案。"""
    return not any(_MUSIC.search(text) or _AUDIO_REQUEST.search(text) for text in texts)


def without_music_instructions(text: str) -> str:
    kept = []
    for clause, end in re.findall(r"([^。；，,;\n]+)([。；，,;\n]*)", text):
        if not default_bgm(clause):
            # 「替换商品并保留 BGM」仍须留下画面要求。
            clause = "并".join(part for part in re.split(r"并且?|同时", clause) if default_bgm(part))
        if clause.strip():
            kept.append(clause + end)
    return "".join(kept).strip("，；,; \n")


def is_text_edit(message: str) -> bool:
    # 每一项都必须是可独立执行的文字修改。保留含视觉问题、题干或冲突声音要求的完整输入。
    parts = re.split(r"[，,、；;。\n]|以及|并且", message.strip().rstrip("。！!"))
    if not all(re.fullmatch(
        r"(?:请)?(?:也)?(?:"
        r"(?:不要|取消|不加|不需要|不生成)(?:口播|配音|旁白|字幕)(?:[和与及](?:口播|配音|旁白|字幕))?|"
        r"(?:口播|配音)(?:改成|改为|换成)(?:中文|英文|英语)|"
        r"(?:文案|台词|措辞)(?:再|更)?(?:简短|精简|简洁|自然|口语化)(?:一点|一些|点|些)?|"
        r"(?:文案)?(?:风格|语气)(?:改得|改成|改为|再|更)(?:高级|自然|活泼|专业|轻松)(?:一点|一些|点|些)?)",
        part.strip(),
    ) for part in parts):
        return False
    return len(parts) == 1 or not re.search(r"(?:口播|配音)(?:改成|改为|换成)", message)


def preserve_voice_request(brief: str, message: str, previous_brief: str) -> str:
    # 导演改写时可能在禁用要求后又提及「旁白」等词。以本轮明确要求为准，未提及时沿用当前草稿。
    audio_source = previous_brief if default_bgm(message) else message
    keep = source_audio_request(audio_source)
    if default_bgm(audio_source) and not default_bgm(brief):
        # 不把导演自行补写的「保留 BGM」当成用户要求合回整轨。
        brief = without_music_instructions(brief) or "\n".join(filter(None, (previous_brief, message)))
    elif keep is not None and source_audio_request(brief) is not keep:
        requested_audio = list(_AUDIO_REQUEST.finditer(audio_source))[-1][0]
        if _AUDIO_REQUEST.search(brief):
            brief = _AUDIO_REQUEST.sub(requested_audio, brief)
        else:
            brief = brief.rstrip() + f"\n{requested_audio}。"
    requested = _explicit_voice(message)
    if requested is None:
        requested = _explicit_voice(previous_brief)
    language = requested_language(message, previous_brief)
    if requested is False and _explicit_voice(brief) is not False:
        brief = brief.rstrip() + "\n不生成口播。"
    elif requested is True and language and (requested_language(brief) != language or _explicit_voice(brief) is not True):
        brief = brief.rstrip() + f"\n使用{LANGUAGES[language]}口播。"
    return brief
