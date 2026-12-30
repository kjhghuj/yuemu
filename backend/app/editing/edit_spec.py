"""The checked V3 editing schedule shared by the director, review and Wan."""
import re

SEGMENT_SECTIONS = ('text_cleanup', 'audio_direction', 'visual_constraints')


def integer(value, lo, hi, label):
    if type(value) is not int or not lo <= value <= hi:
        raise ValueError(f'{label}必须是 {lo}–{hi} 之间的整数。')
    return value

def text(value, limit, label, *, required=False):
    if not isinstance(value, str) or len(value) > limit or '\x00' in value or (required and not value.strip()):
        raise ValueError(f'{label}缺失或内容过长。')
    return value.strip()


def requested_seconds(duration_ms, *, minimum=3, maximum_ms=14999):
    return max(minimum, (integer(duration_ms, 2000, maximum_ms, '原片有效时长') + 999) // 1000)


def seconds(ms):
    return f'{ms // 1000}.{ms % 1000:03d}s'


def edit_text(value, limit, label, *, required=False):
    text(value, limit, label, required=required)
    if (re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', value)
            or re.search(r'https?://|data:\w+/|\bBearer\s+\S+', value, re.I)):
        raise ValueError(f'{label}含有无法公开提交的内容。')
    return value


def validate_window(value, duration_ms, label):
    if not isinstance(value, dict) or value.keys() != {'start_ms', 'end_ms'}:
        raise ValueError(f'{label}须含整数毫秒起止时间。')
    start = integer(value['start_ms'], 0, duration_ms - 1, label + '开始')
    end = integer(value['end_ms'], start + 1, duration_ms, label + '结束')
    return {'start_ms': start, 'end_ms': end}


def validate_subtitle(value, duration_ms, *, segment):
    allowed = {'mode', 'style', 'cues', 'pending'}
    if segment:
        allowed.add('tail_text')
    if not isinstance(value, dict) or value.keys() - allowed or value.get('mode') not in ('none', 'replace'):
        raise ValueError('字幕计划格式无效。')
    mode = value['mode']
    style = edit_text(value.get('style', ''), 600, '字幕样式')
    pending = value.get('pending', False)
    cues = value.get('cues')
    if type(pending) is not bool or not isinstance(cues, list) or len(cues) > 96:
        raise ValueError('字幕时间表或核对标记格式无效。')
    if mode == 'none' and (cues or pending or style or value.get('tail_text')):
        raise ValueError('未要求替换字幕的方案不应附替换字幕。')
    if mode == 'replace' and not pending and (not style.strip() or not segment and not cues):
        raise ValueError('替换字幕须确认样式和全片英文字幕时间表。')
    checked = []
    prior_end = 0
    for cue in cues:
        if not isinstance(cue, dict) or cue.keys() != {'start_ms', 'end_ms', 'text'}:
            raise ValueError('每条字幕须含起止时间和逐字文案。')
        timing = validate_window({k: cue[k] for k in ('start_ms', 'end_ms')}, duration_ms, '字幕')
        if timing['start_ms'] < prior_end:
            raise ValueError('字幕时间表须按顺序排列，且条目不能重叠。')
        checked.append({**timing, 'text': edit_text(cue['text'], 240, '字幕文案', required=True)})
        prior_end = timing['end_ms']
    result = {'mode': mode, 'style': style, 'cues': checked, 'pending': pending}
    if 'tail_text' in value:
        tail = edit_text(value['tail_text'], 240, '跨剪点尾帧字幕', required=True)
        if not checked or checked[-1]['text'] != tail or checked[-1]['end_ms'] != duration_ms:
            raise ValueError('跨剪点尾帧字幕须与本段最后一条字幕相同，且覆盖到剪点。')
        result['tail_text'] = tail
    return result


def validate_edit_spec(value, duration_ms, *, segment=False):
    allowed = {'product_lock', 'subtitle', 'voice_style'}
    if segment:
        allowed.update(('voice_window', 'draft_pending', 'voice_required', 'keep_source_audio', *SEGMENT_SECTIONS))
    else:
        allowed.update(('voice_required', 'voice_suppressed'))
    if not isinstance(value, dict) or value.keys() - allowed:
        raise ValueError('V3.0 导演编辑方案格式无效。')
    spec = {
        'product_lock': edit_text(value.get('product_lock'), 1500, '商品外观基准', required=True),
        'subtitle': validate_subtitle(value.get('subtitle'), duration_ms, segment=segment),
        'voice_style': edit_text(value.get('voice_style', ''), 600, '配音风格'),
    }
    if segment:
        pending = value.get('draft_pending', False)
        if type(pending) is not bool:
            raise ValueError('分段核对标记格式无效。')
        window = value.get('voice_window')
        spec['voice_window'] = None if window is None else validate_window(window, duration_ms, '口播')
        spec['draft_pending'] = pending
        keep = value.get('keep_source_audio', False)
        if type(keep) is not bool:
            raise ValueError('保留原片音轨标记格式无效。')
        spec['keep_source_audio'] = keep
        if 'voice_required' in value:
            if type(value['voice_required']) is not bool:
                raise ValueError('分段口播要求标记格式无效。')
            spec['voice_required'] = value['voice_required']
        if any(name in value for name in SEGMENT_SECTIONS):
            for name, label in zip(SEGMENT_SECTIONS, ('画面文字清除', '声音层', '画面约束')):
                spec[name] = edit_text(value.get(name, ''), 1000, label)
    else:
        voice_required = value.get('voice_required', False)
        voice_suppressed = value.get('voice_suppressed', False)
        if type(voice_required) is not bool or type(voice_suppressed) is not bool or voice_required and voice_suppressed:
            raise ValueError('全片口播要求标记格式无效。')
        spec['voice_required'] = voice_required
        spec['voice_suppressed'] = voice_suppressed
    return spec


def project_subtitle(subtitle, start_ms, end_ms):
    cues = []
    tail = {}
    for cue in subtitle['cues']:
        first, last = max(start_ms, cue['start_ms']), min(end_ms, cue['end_ms'])
        if first < last:
            cues.append({'start_ms': first - start_ms, 'end_ms': last - start_ms, 'text': cue['text']})
            if cue['end_ms'] > end_ms:
                tail['tail_text'] = cue['text']
    return {**subtitle, 'cues': cues, **tail}


def voice_issues(voice, window, language):
    if not voice:
        return ['台词为空时，请清空朗读时间窗。'] if window else []
    if not window or '\n' in voice or '\r' in voice:
        return ['口播须有段内起止时间，并提供可逐字朗读的单行台词。']
    cjk = len(re.findall(r'[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]', voice))
    latin = len(re.findall(r"[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*", voice))
    length = window['end_ms'] - window['start_ms']
    if (language.casefold() in ('en', 'english', '英文', '英语') and (cjk or not latin)) or (
            language.casefold() in ('zh', 'zh-cn', '简体中文', '中文', '普通话', 'mandarin') and not cjk):
        return ['口播台词与要求的语言不符。']
    if cjk * 200 + latin * 400 > length:
        return ['以每秒约 2.5 个英文词或 5 个汉字计算，台词超出核准的口播时间窗。']
    return []
