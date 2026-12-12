"""SV3.0 的候选剪点与连续区间求解。"""
from bisect import bisect_left, bisect_right


class TimelineError(ValueError):
    pass


class ReviewRequired(TimelineError):
    pass


def _integer(name, value, lower=0):
    if type(value) is not int or value < lower:
        raise TimelineError(f'{name} must be an integer >= {lower}')
    return value


def _merged(ranges):
    out = []
    for lo, hi in ranges:
        if lo > hi:
            continue
        if out and lo <= out[-1][1] + 1:
            out[-1] = (out[-1][0], max(hi, out[-1][1]))
        else:
            out.append((lo, hi))
    return out


def _overlap(left, right):
    i = j = 0
    out = []
    while i < len(left) and j < len(right):
        a, b = left[i]
        c, d = right[j]
        if max(a, c) <= min(b, d):
            out.append((max(a, c), min(b, d)))
        if b < d:
            i += 1
        else:
            j += 1
    return out


def _range_layers(d, minimum, maximum, allowed, required_count=None):
    # Layer k contains exactly the boundary positions from which the source
    # can be finished with k clips. Intervals avoid a per-millisecond bitmap.
    layers = [[(d, d)]]
    work = 0
    while len(layers) <= 4096:
        previous = layers[-1]
        work += len(previous) + len(allowed)
        if work > 2_000_000:
            raise ReviewRequired('segmentation budget exceeded; review source in smaller sections')
        layer = _overlap(_merged((a-maximum, b-minimum) for a, b in previous), allowed)
        if not layer:
            return None
        layers.append(layer)
        if required_count is not None and len(layers)-1 == required_count:
            return layers if layer[0][0] == 0 else None
        if required_count is None and layer[0][0] == 0:
            return layers
    raise ReviewRequired('more than 4096 segments; review source in smaller sections')


def plan_ranges(duration_ms, cuts_ms, pauses_ms, utterances, *, max_ms=14500, min_ms=2000,
                allow_speech_split=False, required_count=None) -> list[tuple[int, int]]:
    """Return a gapless partition with the fewest feasible clips or a required count.

    Interior candidates rank sentence end, scene, silence, then an evenly
    balanced point. Strict mode raises ReviewRequired for unsplittable input.
    Explicit allow_speech_split permits review candidates; mark boundaries
    strictly inside an utterance in that plan. Even then min/max remain hard.
    """
    d = _integer('duration_ms', duration_ms, 1)
    lower = _integer('min_ms', min_ms, 1)
    upper = _integer('max_ms', max_ms, 1)
    if not lower <= upper < 15000 or type(allow_speech_split) is not bool:
        raise TimelineError('require min_ms <= max_ms < 15000 and a boolean split policy')
    if d < lower:
        raise ReviewRequired(f'source ({d} ms) is shorter than the required {lower} ms')
    if required_count is not None:
        count = _integer('required_count', required_count, 1)
        if not count * lower <= d <= count * upper or count > 4096:
            raise ReviewRequired('source duration does not fit the required clip count')

    def hints(values):
        out = set()
        for value in values:
            if 0 < _integer('boundary', value) < d:
                out.add(value)
            if len(out) > 100_000:
                raise ReviewRequired('too many boundary candidates')
        return sorted(out)

    blocked, ends = [], set()
    for u in utterances:
        if not isinstance(u, dict) or not isinstance(u.get('text'), str):
            raise TimelineError('expected utterances with start_ms, end_ms, text')
        a, b = _integer('utterance.start_ms', u.get('start_ms')), _integer('utterance.end_ms', u.get('end_ms'))
        if not a < b <= d:
            raise TimelineError('utterance outside the source timeline')
        if a + 1 <= b - 1:
            blocked.append((a+1, b-1))  # open speech interiors only; shared sentence endpoints stay legal
        ends.add(b)
        if len(blocked) > 100_000:
            raise ReviewRequired('too many utterances')
    priorities = [sorted(ends), hints(cuts_ms), hints(pauses_ms)]
    if d <= upper and required_count in (None, 1):
        return [(0, d)]
    allowed, p = [], 0
    for a, b in _merged(sorted(blocked)):
        allowed.append((p, a-1))
        p = b+1
    allowed.append((p, d))
    layers = _range_layers(d, lower, upper, allowed, required_count)
    if layers is None:
        if not allow_speech_split:
            raise ReviewRequired('no complete partition respects clip bounds and utterances; manual review required')
        layers = _range_layers(d, lower, upper, [(0, d)], required_count)
        if layers is None:
            raise ReviewRequired('no complete partition satisfies the requested min/max clip lengths')
    p, result = 0, []
    for k in range(len(layers)-1, 0, -1):
        choices = _overlap(layers[k-1], [(p+lower, p+upper)])
        speech_free = _overlap(choices, allowed)
        choices = speech_free or choices
        ideal = p + (d-p)//k
        best = None
        rank = lambda x: (abs(x-ideal), -x)
        for markers in priorities:
            for a, b in choices:
                lo, hi = bisect_left(markers, a), bisect_right(markers, b)
                if lo < hi:
                    i = bisect_left(markers, ideal, lo, hi)
                    for n in (max(lo, i-1), min(hi-1, i)):
                        x = markers[n]
                        if best is None or rank(x) < rank(best):
                            best = x
            if best is not None:
                break
        if best is None:
            best = min((min(b, max(a, ideal)) for a, b in choices), key=rank)
        result.append((p, best))
        p = best
    return result
