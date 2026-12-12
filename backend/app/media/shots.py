"""SV3.0 原版逐帧镜头判定。输入是 FFmpeg 解码的 RGB 帧和原片时间戳。"""
import math
import re
import warnings
from fractions import Fraction


BLOCK = 16          # analysis pixels per block edge
WINDOW = 5          # frames on each side of a frame for its local activity baseline
MAX_HOLD = 12       # black/white frames a flash transition may hold for
LAG = 4             # frames between the two frames of the long-range difference

# Decision thresholds: 8-bit luma levels, block fractions, colour-histogram L1 distance.
MIN_MAD, MIN_MAD_REL = 3.0, 0.06     # absolute, and relative to the frame's contrast
MIN_BLOCKS = 0.20                    # fraction of blocks changed by more than 8 levels
DUP_MAD = 0.2         # a frame repeated from the one before: nothing moves in any block
# In a run of abrupt frames the cut is the first frame when that frame is already much closer to
# the footage after the run (its captions settling) than to the shot before it; a flash or a blur
# between two shots is closer to what precedes it, and the new shot starts at the run's last frame.
FIRST_NEW = 0.70
# A cut that stands out only by its ratio to a nearly still shot has to change a solid part of
# the frame, not just a caption or a moving subject: area of strongly changed pixels and the
# share of it that survives a 3x3 erosion.
WEAK_AREA, WEAK_SOLID = 0.10, 0.55
DARK_LUMA, DARK_AREA = 28.0, 0.06
# A caption that appeared, went away or was swapped: little of the frame changed strongly, in
# thin strokes that do not survive an erosion, and the changed pixels are white or black ink.
CAPTION_AREA, CAPTION_SV3, CAPTION_SV5 = 0.16, 0.55, 0.32
CAPTION_INK_NEW, CAPTION_INK_OLD = 0.60, 0.40
CAPTION_CHANGE, CAPTION_INK, CAPTION_BLACK = 40, 235, 20   # luma levels: a strongly changed pixel; white / black ink
STRONG_RATIO, STRONG_HIST = 2.8, 0.10          # spike ratio and histogram shift of a cut
WEAK_RATIO, WEAK_HIST, WEAK_MAD, WEAK_BLOCKS = 8.0, 0.015, 8.0, 0.15   # jump cut inside one palette
PERM_MAD, PERM_RATIO, PERM_HIST = 4.0, 2.5, 0.10
MOTION_SLACK = 1.5    # a hold between frames of one moving shot explains this much drift
# A lone change that is not large has to stand out from the other changes around it: a faster
# frame of a moving subject, a caption settling or a dark shot brightening changes the frame as
# much as the frames around it do, a cut does not.  The frames around are the ones that changed
# less than the candidate itself; a larger change nearby is a cut candidate in its own right.
NEAR_REACH, NEAR_RATIO, NEAR_BIG = 6, 1.6, 25.0
# ...A quick camera move between two shots (a whip or zoom transition with blurred frames)
# does not stand out either.  Such a candidate is kept when the still, textured parts of the
# picture were replaced: neither their brightness nor their edge structure survives (a
# subject moving in front of a still background, a caption or a change of lighting keeps
# one of them).  The calm frames SCENE_SKIP frames away from the change are compared over
# the pixels that do not move in either window.
SCENE_SKIP, SCENE_SPAN = 2, 4        # frames left out next to the change; calm frames per side
SCENE_STILL, SCENE_STILL_SHARE = 10, 0.8      # luma range inside a window; share of a block that is still
SCENE_TEXTURE, SCENE_MIN_BLOCKS = 4.0, 20     # edge contrast of a textured block; still textured blocks needed
SCENE_SAME, SCENE_EDGE = 8.0, 0.5     # block mean change that is the same brightness; edge correlation of the same content
SCENE_KEPT, SCENE_STRUCTURE = 0.45, 0.60     # shares of still blocks with the same brightness / edges that keep a picture
# Two changes MIN_SHOT frames apart at most are one boundary.  The frames between them are
# compared, coarsely, with the shot before the first change and the shot after the second: they
# are an unsettled version of what follows (a blur or a zoom that settles: the first change is
# the cut), or still what precedes (a zoom, a change of lighting, a jerk of the camera inside
# the old shot: the second change is the cut), or a shot of their own, too short to keep: the
# larger change is the cut.
MIN_SHOT, SETTLE, SETTLE_COARSE = 8, 25.0, 4     # frames; luma levels; thumb pixels per block edge
SHIFT_EXPLAINED = 0.30               # camera motion when a shift removes 70% of the change
UNIFORM_STD, BLACK, WHITE = 6.0, 14.0, 241.0
GAIN_SCALE, GAIN_SPREAD, GAIN_RESIDUAL = (0.25, 4.0), 0.20, 0.35     # brightness-only step
BLEND_STEP, BLEND_CALM = 0.06, 0.03  # per-frame histogram shift inside / around a dissolve
BLEND_MIN_RUN, BLEND_MAX_RUN, BLEND_CALM_RUN = 3, 60, 3
BLEND_HIST, BLEND_RESIDUAL, BLEND_WEIGHT = 0.15, 0.35, 0.90
BLEND_RESIDUAL_MOVED, BLEND_RESIDUAL_PEAK = 0.30, 0.50     # the same, median and worst frame, next to footage that moves
BLEND_PAN, BLEND_CURVE = 0.6, 1.25        # not a camera pan; blend weights rise without much wandering
BLEND_SHARE = 0.5     # the frames next to a dissolve shift the histogram at most this share of its own frames
FADE_STEP, FADE_SPREAD, FADE_MIN, FADE_TOTAL = 0.98, 0.12, 4, 0.70
FADE_RISE, FADE_RISE_SHARE, FADE_RISE_MIN = 2.0, 0.04, 2    # levels of one step of a ramp that is not a uniform gain; steps needed
# A run of abrupt frames inside moving footage is the drift of that footage, unless its first frame
# replaced nearly the whole picture and its palette: that is a cut.
RUN_AREA, RUN_HIST = 0.90, 0.25
# A cut into footage that moves from its first frame is no spike: what follows changes as much
# as the cut does.  It is a cut when the shot before it is calm (the change is MOTION_CALM times
# the changes before), nearly the whole picture changed and its palette with it, and the frame
# already belongs to what follows: it is much closer to a frame that follows it than the frame
# before it is to that frame.  A hand that moves fast and stops does not belong to new footage:
# the picture was moving before it.  MOTION_STEP: a frame that differs by less is the same frame
# held, and says nothing.
MOTION_CALM, MOTION_AREA, MOTION_HIST, MOTION_MAD = 3.0, 0.70, 0.20, 15.0
MOTION_BELONG, MOTION_STEP, MOTION_REACH = 0.45, 2.0, 3
# A flat shot (black, white, a plain colour) at the start or the end of the video: a jump to
# another flat picture, a hard cut between it and the footage.  A fade is not a cut: the frames
# next to it keep their brightness, and are a picture with some contrast.
FLAT_JUMP, FLAT_PICTURE, FLAT_STILL, RAMP_LOOK = 60.0, 20.0, 10.0, 3


class ShotDetectError(ValueError):
    """The video could not be decoded or measured."""


def rate_value(rate):
    try:
        num, den = str(rate).split('/')
        return int(num) / int(den)
    except (ValueError, ZeroDivisionError, AttributeError):
        return 0.0


def analysis_size(width, height, limit):
    """Shrink so the long side is at most `limit`, keeping whole 16-pixel blocks."""
    scale = min(1.0, limit / max(width, height))
    w = max(2 * BLOCK, int(round(width * scale)))
    h = max(2 * BLOCK, int(round(height * scale)))
    return w - w % (2 * BLOCK), h - h % (2 * BLOCK)


def graph(width, height, origin, pts_name, index='v', span=None):
    """Filter graph for video stream `index`: scaled rgb24 frames on [v]; one "pts_time" line per
    frame in pts_name.  metadata=print only lists tags a frame already carries, so signalstats adds one."""
    limit = f'trim=end={span},' if span else ''
    return (f"[0:{index}]settb=AVTB,setpts=PTS-({origin})/TB,{limit}scale={width}:{height}:flags=area,split[o][m];"
            f"[o]format=rgb24[v];[m]signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file={pts_name}[k]")


def command(width, height, origin, pts_name, raw_name, index='v', span=None):
    """ffmpeg's output arguments, after the input, of one analysis: every frame as rgb24 in
    raw_name (width x height) and its pts_time in pts_name, both relative to the working
    directory (raw_name may be pipe:1).  Nothing is dropped, held or re-timed.  Give ffmpeg
    -copyts: the graph removes the container start from the timestamps it keeps."""
    return ['-filter_complex', graph(width, height, origin, pts_name, index, span),
            '-map', '[v]', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw_name,
            '-map', '[k]', '-fps_mode', 'passthrough', '-f', 'null', '-']


def read_pts(path):
    """The frame times in a metadata log, in seconds from the container start."""
    text = path.read_text(encoding='utf-8', errors='replace') if path.exists() else ''
    return [Fraction(v) for v in re.findall(r'pts_time:([^\s]+)', text)]


def cuts_ms(frames, pts):
    """Cut points of a measured video: raises ShotDetectError when the frames and their
    times do not match."""
    found = transitions(frames)
    if len(pts) != len(frames.thumbs):
        raise ShotDetectError(f'frame timestamps ({len(pts)}) do not match decoded frames ({len(frames.thumbs)})')
    return sorted({_boundary(pts, t['frame'])['cut_ms'] for t in found})


# ---------------------------------------------------------------- per-frame metrics

class Frames:
    """Per-frame measurements.  Change metrics are indexed by the later frame; frame 0 has none."""

    def __init__(self):
        self.mad, self.f8, self.f20, self.hist, self.shift = [], [], [], [], []
        self.luma, self.std, self.thumbs = [], [], []
        self.overlay = []            # looks of the changed blocks, for frames that changed enough


def _shift_ratio(np, a, b, radius):
    """(MAD of the best integer shift / unshifted MAD, that shift): a(y, x) ~ b(y + dy, x + dx)."""
    base = float(np.abs(a.astype(np.int16) - b.astype(np.int16)).mean())
    if base < 1e-6:
        return 1.0, (0, 0)
    best, found = base, (0, 0)
    h, w = a.shape
    for dy in range(-radius, radius + 1):
        ya0, ya1 = max(0, -dy), h - max(0, dy)
        for dx in range(-radius, radius + 1):
            if dx or dy:
                xa0, xa1 = max(0, -dx), w - max(0, dx)
                moved = float(np.abs(a[ya0:ya1, xa0:xa1].astype(np.int16)
                                      - b[ya0 + dy:ya1 + dy, xa0 + dx:xa1 + dx].astype(np.int16)).mean())
                if moved < best:
                    best, found = moved, (dx, dy)
    return best / base, found


def _survives(np, mask, size):
    """Share of the pixels of a boolean mask that stay after an erosion with a size x size square."""
    view = np.lib.stride_tricks.sliding_window_view(np.pad(mask, size // 2), (size, size))
    return int(view.all(axis=(2, 3))[mask].sum()) / max(int(mask.sum()), 1)


def _caption_shape(np, gray, prev_gray):
    """Looks of the strongly changed pixels between two frames: (share of the frame, share
    surviving a 3x3 and a 5x5 erosion, share of white or black ink in the new and the old frame)."""
    new, old = gray.astype(np.int16), prev_gray.astype(np.int16)
    strong = np.abs(new - old) > CAPTION_CHANGE
    count = max(int(strong.sum()), 1)
    ink_new = float(((new >= CAPTION_INK) | (new <= CAPTION_BLACK))[strong].sum()) / count
    ink_old = float(((old >= CAPTION_INK) | (old <= CAPTION_BLACK))[strong].sum()) / count
    return (float(strong.mean()), _survives(np, strong, 3), _survives(np, strong, 5), ink_new, ink_old)


def measure(stream, width, height, thumb_stride=2):
    """Consume a raw rgb24 stream frame by frame and return a Frames object."""
    import numpy as np
    size = width * height * 3
    rows, cols = height // BLOCK, width // BLOCK
    frames = Frames()
    prev_gray = prev_hist = prev_quarter = None
    read = stream.read
    while True:
        buf = read(size)
        if len(buf) < size:
            rest = read(size - len(buf)) if buf else b''
            if buf and len(buf) + len(rest) < size:
                raise ShotDetectError('truncated frame in the raw video stream')
            if not buf:
                break
            buf += rest
        frame = np.frombuffer(buf, np.uint8).reshape(height, width, 3)
        rgb = frame.astype(np.float32)
        gray = (rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114).astype(np.uint8)
        q = frame >> 5                                    # 8 levels per channel -> 512-bin colour histogram
        index = q[..., 0].astype(np.uint16) * 64 + q[..., 1].astype(np.uint16) * 8 + q[..., 2]
        hist = np.bincount(index.ravel(), minlength=512).astype(np.float32) * (1.0 / (width * height))
        quarter = gray[::2 * thumb_stride, ::2 * thumb_stride].copy()
        frames.luma.append(float(gray.mean()))
        frames.std.append(float(gray.std()))
        if prev_gray is not None:
            d = np.abs(gray.astype(np.int16) - prev_gray.astype(np.int16))
            mad = float(d.mean())
            blocks = d.reshape(rows, BLOCK, cols, BLOCK).mean(axis=(1, 3))
            changed = blocks > 8
            frames.mad.append(mad)
            frames.f8.append(float(changed.mean()))
            frames.f20.append(float((blocks > 20).mean()))
            frames.hist.append(float(0.5 * np.abs(hist - prev_hist).sum()))
            frames.shift.append(_shift_ratio(np, quarter, prev_quarter, 2)[0] if mad >= 1.5 else math.nan)
            frames.overlay.append(_caption_shape(np, gray, prev_gray)
                                  if mad >= MIN_MAD and frames.f8[-1] >= 0.10 else None)
        frames.thumbs.append(gray[::thumb_stride, ::thumb_stride].copy())
        prev_gray, prev_hist, prev_quarter = gray, hist, quarter
    return frames


# ---------------------------------------------------------------- decisions

def _mad(np, a, b):
    return float(np.abs(a.astype(np.int16) - b.astype(np.int16)).mean())


def _hdist(np, a, b):
    ha = np.bincount((a >> 3).ravel(), minlength=32) / a.size
    hb = np.bincount((b >> 3).ravel(), minlength=32) / b.size
    return float(0.5 * np.abs(ha - hb).sum())


def _runs(mask):
    """[(first, last_inclusive), ...] of the True stretches of a boolean sequence."""
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and mask[j + 1]:
                j += 1
            out.append((i, j))
            i = j + 1
        else:
            i += 1
    return out


def _baselines(np, mad):
    """Median change over the WINDOW frames before and after each frame: what a change has to
    stand out from.  Still frames count; footage that moves in every other frame only is left to
    the neighbouring-change test."""
    n = len(mad)
    padded = np.full(n + 2 * WINDOW, np.nan)
    padded[WINDOW:WINDOW + n] = mad
    view = np.lib.stride_tricks.sliding_window_view(padded, WINDOW)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)
        before = np.nanmedian(view[:n], axis=1)
        after = np.nanmedian(view[WINDOW + 1:WINDOW + 1 + n], axis=1)
    return np.nan_to_num(before), np.nan_to_num(after)


def _gain_step(np, earlier, later, grid=10):
    """Brightness ratio between two frames and how uniformly it applies over a grid of blocks."""
    def means(img):
        h, w = img.shape
        hh, ww = h // grid, w // grid
        return img[:hh * grid, :ww * grid].astype(np.float32).reshape(grid, hh, grid, ww).mean(axis=(1, 3))
    ea, la = means(earlier), means(later)
    sel = ea >= 8
    if sel.sum() < grid:
        return 1.0, 9.0
    ratios = la[sel] / ea[sel]
    scale = float(np.median(ratios))
    return scale, float(np.abs(ratios - scale).mean() / max(scale, 1e-6))


def _is_gain(np, earlier, later):
    """`later` is `earlier` under a uniform change of brightness: a fade or exposure step, not a cut."""
    change = _mad(np, earlier, later)
    if change < 1.5:
        return False
    scale, spread = _gain_step(np, earlier, later)
    if not GAIN_SCALE[0] <= scale <= GAIN_SCALE[1] or spread > GAIN_SPREAD:
        return False
    residual = float(np.abs(later.astype(np.float32) - scale * earlier.astype(np.float32)).mean())
    return residual <= GAIN_RESIDUAL * change


def _blend_fit(np, earlier, later, frames):
    """Least-squares blend of every frame in `frames` between shots `earlier` and `later`.

    Returns (weight on `later`, unexplained share of each frame), or None when the two shots
    are the same picture up to brightness and no blend can be told from a fade."""
    a = earlier.astype(np.float64).ravel()
    b = later.astype(np.float64).ravel()
    x = np.stack([f.astype(np.float64).ravel() for f in frames])
    aa, ab, bb = float(a @ a), float(a @ b), float(b @ b)
    det = aa * bb - ab * ab
    if det <= 1e-6 * aa * bb:
        return None
    xa, xb = x @ a, x @ b
    first, weight = (xa * bb - xb * ab) / det, (xb * aa - xa * ab) / det
    residual = np.abs(x - first[:, None] * a - weight[:, None] * b).mean(axis=1)
    reach = np.maximum(np.abs(x - a).mean(axis=1), np.abs(x - b).mean(axis=1))
    return weight, residual / np.maximum(reach, 1.0)


def _fade(np, thumbs, at_start):
    """A fade from (at_start) or to (not at_start) a near-uniform brightness at one end of the video."""
    n = len(thumbs)
    order = range(0, n - 1) if at_start else range(n - 1, 0, -1)
    count, total = 0, 1.0
    for j in order:
        earlier, later = (thumbs[j], thumbs[j + 1]) if at_start else (thumbs[j - 1], thumbs[j])
        scale, spread = _gain_step(np, earlier, later)
        if not 0.25 <= scale <= 4 or spread > FADE_SPREAD:
            break
        if (scale < 1 / FADE_STEP) if at_start else (scale > FADE_STEP):
            break
        count += 1
        total *= scale
    if count < FADE_MIN or (total < 1 / FADE_TOTAL if at_start else 1 / total < FADE_TOTAL):
        return None
    return {'frames': count, 'from_frame': 0 if at_start else n - count, 'gain': round(total, 3)}


def _edges(np, image):
    """Gradient magnitude of a frame: its edge structure, whatever the lighting."""
    return (np.abs(np.diff(image, axis=1, prepend=image[:, :1]))
            + np.abs(np.diff(image, axis=0, prepend=image[:1, :])))


def _scene_kept(np, thumbs, first, last, floor=0, ceil=None):
    """What the calm footage on both sides of frames first..last has in common; see SCENE_*:
    (number of still textured blocks, share of them with the same brightness, share of them
    with the same edge structure).  The frames compared lie inside `floor`..`ceil`.
    (0, 1.0, 1.0) when there is too little calm footage."""
    n = len(thumbs)
    ceil = n if ceil is None else min(n, ceil)
    pre = thumbs[max(floor, first - 1 - SCENE_SKIP - SCENE_SPAN):max(floor, first - 1 - SCENE_SKIP)]
    post = thumbs[min(ceil, last + 1 + SCENE_SKIP):min(ceil, last + 1 + SCENE_SKIP + SCENE_SPAN)]
    if len(pre) < 2 or len(post) < 2:
        return 0, 1.0, 1.0
    pre, post = np.stack(pre), np.stack(post)
    still = (((pre.max(axis=0) - pre.min(axis=0)) <= SCENE_STILL)
             & ((post.max(axis=0) - post.min(axis=0)) <= SCENE_STILL))
    before, after = pre.mean(axis=0), post.mean(axis=0)
    edges_before, edges_after = _edges(np, before), _edges(np, after)
    b = BLOCK // 2                      # thumbs are half the analysis size
    rows, cols = still.shape[0] // b, still.shape[1] // b

    def blocks(image):
        return image[:rows * b, :cols * b].reshape(rows, b, cols, b).astype(np.float32)

    a, still = blocks(edges_before), blocks(still)
    texture = np.maximum(a.std(axis=(1, 3)), blocks(edges_after).std(axis=(1, 3)))
    count = (still.mean(axis=(1, 3)) >= SCENE_STILL_SHARE) & (texture >= SCENE_TEXTURE)
    total = int(count.sum())
    if not total:
        return 0, 1.0, 1.0
    a = a - a.mean(axis=(1, 3), keepdims=True)
    a_std = a.std(axis=(1, 3))
    same, structure = np.full(count.shape, np.inf), np.zeros(count.shape)
    for dy in (-1, 0, 1):               # the same content a pixel up, down, left or right
        for dx in (-1, 0, 1):
            moved = np.roll(after, (dy, dx), axis=(0, 1))
            same = np.minimum(same, np.abs(blocks(before) - blocks(moved)).mean(axis=(1, 3)))
            c = blocks(np.roll(edges_after, (dy, dx), axis=(0, 1)))
            c = c - c.mean(axis=(1, 3), keepdims=True)
            structure = np.maximum(structure, (a * c).mean(axis=(1, 3)) / (a_std * c.std(axis=(1, 3)) + 1e-6))
    kept = float((same[count] <= SCENE_SAME).mean())
    return total, round(kept, 3), round(float((structure[count] >= SCENE_EDGE).mean()), 3)


def _between(np, thumbs, a, b):
    """Which of two changes at frames a and b, MIN_SHOT frames apart at most, is the cut: the
    frames between them are an unsettled version of the shot after b ('after': a is the cut),
    still the shot before a ('before': b is the cut) or neither (None: the larger change is).
    Returns that side and the coarse luma distance of the frames between to each shot."""
    size = SETTLE_COARSE

    def coarse(image):
        h, w = image.shape
        return image[:h // size * size, :w // size * size].reshape(h // size, size, w // size, size).mean(axis=(1, 3))

    mid = coarse(np.mean(thumbs[a:b], axis=0))
    before = float(np.abs(mid - coarse(thumbs[a - 1])).mean())
    after = float(np.abs(mid - coarse(thumbs[b])).mean())
    if min(before, after) > SETTLE:
        return None, before, after
    return ('before' if before <= after else 'after'), before, after


def metrics(frames):
    """Per-frame arrays: raw change, local baselines, the derived tests and the long-range difference."""
    import numpy as np
    n = len(frames.thumbs)
    nan = [np.nan]
    mad = np.array(nan + frames.mad)
    f8, f20, hist, shift = (np.array(nan + v) for v in (frames.f8, frames.f20, frames.hist, frames.shift))
    luma, std = np.array(frames.luma), np.array(frames.std)
    before, after = _baselines(np, mad)
    ratio = mad / np.maximum(np.maximum(before, after), 0.5)
    floor = np.maximum(MIN_MAD, MIN_MAD_REL * np.maximum(np.roll(std, 1), std))
    floor[0] = np.inf
    strong = (ratio >= STRONG_RATIO) & (hist >= STRONG_HIST)
    weak = (ratio >= WEAK_RATIO) & (hist >= WEAK_HIST) & (mad >= WEAK_MAD) & (f8 >= WEAK_BLOCKS)
    th = frames.thumbs
    dup = (mad < DUP_MAD) & (f8 == 0)
    for k in np.flatnonzero((before * MOTION_CALM <= mad) & (f8 >= MOTION_AREA) & (hist >= MOTION_HIST)
                            & (mad >= MOTION_MAD) & (np.arange(n) >= 1) & (np.arange(n) + 1 < n)):
        k, seen, best = int(k), 0, None
        for step in range(1, 7):
            if k + step >= n:
                break
            if dup[k + step]:
                continue                 # a held frame
            close, away = _mad(np, th[k], th[k + step]), _mad(np, th[k - 1], th[k + step])
            if close >= MOTION_STEP:
                seen += 1
                best = close / max(away, 0.5) if best is None else min(best, close / max(away, 0.5))
            if seen >= MOTION_REACH:
                break
        if best is not None and best <= MOTION_BELONG:
            strong[k] = True
    gain = np.zeros(n, bool)
    for i in range(1, n):
        gain[i] = _is_gain(np, th[i - 1], th[i])
    tmad = np.array([np.nan] + [_mad(np, th[i - 1], th[i]) for i in range(1, n)])
    far = np.array([_mad(np, th[i + LAG], th[i]) for i in range(n - LAG)])
    area, sv3, sv5, ink_new, ink_old = (np.array([np.nan] + [o[k] if o else np.nan for o in frames.overlay])
                                        for k in range(5))
    spike = (mad >= floor) & (f8 >= MIN_BLOCKS) & (strong | weak)
    dark = luma <= DARK_LUMA                  # the new frame is nearly black
    return {'n': n, 'mad': mad, 'f8': f8, 'f20': f20, 'hist': hist, 'shift': shift, 'luma': luma, 'std': std,
            'before': before, 'after': after, 'ratio': ratio, 'floor': floor, 'gain': gain, 'tmad': tmad, 'far': far,
            'spike': spike, 'strong': strong, 'dup': dup,
            # A caption or sticker that appeared, changed or vanished: little of the frame changed
            # strongly, in strokes too thin to survive an erosion, and mostly white or black.
            'caption': ((area <= CAPTION_AREA) & (sv3 <= CAPTION_SV3) & (sv5 <= CAPTION_SV5)
                        & ((ink_new >= CAPTION_INK_NEW) | (ink_old >= CAPTION_INK_OLD))),
            # ... into a nearly black frame few pixels change by CAPTION_CHANGE levels; less area will do.
            'solid': ((area >= WEAK_AREA) | (dark & (area >= DARK_AREA))) & (sv3 >= WEAK_SOLID),
            'shape': (area, sv3, sv5, ink_new, ink_old),
            # Featureless frames: nearly flat, or black/white with no more than noise.  A dark
            # scene is not a hold; its contrast is what matters.
            'uniform': (std < UNIFORM_STD) | ((luma < BLACK) | (luma > WHITE)) & (std < 2 * UNIFORM_STD)}


def transitions(frames, debug=False, notes=None):
    """Return the accepted transitions, each with its first new frame and the evidence.

    `notes`, when a list, receives (label, evidence) for every candidate, accepted or not."""
    import numpy as np
    m = metrics(frames)
    n = m['n']
    if n < 2:
        return []
    th, luma, tm = frames.thumbs, m['luma'], m['tmad']
    std = m['std']
    mad, f8, f20, hist, shift = m['mad'], m['f8'], m['f20'], m['hist'], m['shift']
    before, after, ratio, strong = m['before'], m['after'], m['ratio'], m['strong']
    dup = m['dup']
    spike, uniform, gain = m['spike'], m['uniform'], m['gain']
    caption, solid = m['caption'], m['solid']
    used = np.zeros(n, bool)
    found, notes = [], notes if notes is not None else []
    claimed = np.zeros(n, bool)        # frames taken by accepted cuts, which no dissolve may bridge

    def around(s, e, peak):
        """The largest change of the moving frames within NEAR_REACH of a run, the run aside, that
        is smaller than the run's own peak."""
        lo, hi = max(1, s - NEAR_REACH), min(n, e + NEAR_REACH + 1)
        index = np.r_[lo:s, e + 1:hi]
        index = index[~dup[index] & (mad[index] < peak)]
        return float(mad[index].max()) if len(index) else 0.0

    def record(ok, kind, frame, **extra):
        item = {'frame': int(frame), 'mad': round(float(mad[frame]), 2), 'blocks': round(float(f8[frame]), 2),
                'blocks_strong': round(float(f20[frame]), 2), 'hist': round(float(hist[frame]), 3),
                'ratio': round(float(ratio[frame]), 1), **extra}
        notes.append((kind if ok else 'rejected: ' + kind, item))
        return {**item, 'type': kind} if ok else None

    def crosses(b, a, base):
        """The content before frame b differs from the content after frame a; not a camera shift."""
        pm, ph = _mad(np, th[b], th[a]), _hdist(np, th[b], th[a])
        base = max(float(base), 0.5)
        moved, vector = _shift_ratio(np, th[b], th[a], 3)
        kept = (pm >= max(PERM_MAD, PERM_RATIO * base) or (pm >= PERM_MAD and ph >= PERM_HIST)) and moved > SHIFT_EXPLAINED
        return kept, {'permanence_mad': round(pm, 2), 'permanence_hist': round(ph, 3),
                      'shift_ratio': round(moved, 2), 'shift': list(vector)}

    def drift(b, a):
        """Change per frame around frames b..a, not counting brightness ramps."""
        def level(index):
            values = [float(tm[i]) for i in index if 0 < i < n and not gain[i]]
            return float(np.median(values)) if values else 0.0
        return max(level(range(b - 5, b)), level(range(a + 1, a + 6)))

    def passes(b, a, base):
        """crosses(), and for a brief hold inside moving footage the drift it could explain."""
        ok, extra = crosses(b, a, base)
        if ok and extra['permanence_mad'] <= MOTION_SLACK * (a - b) * drift(b, a):
            ok = False
        return ok, extra

    # Black or white holds: one transition at the first frame after the hold.  A hold that
    # touches the start or the end of the video is a fade, not a shot boundary.  The shots on
    # both sides are compared outside the brightness ramps that usually lead into and out of
    # the hold; a hold without ramps inside moving footage explains nothing but its own drift.
    def slopes(k, sign, side):
        """Frame k lies on a brightness ramp: compared with the frame before it is clearly brighter
        (sign 1) or darker (sign -1).  side -1 is the ramp that leads into a hold, side 1 the one
        that leaves it."""
        return side * sign * (luma[k] - luma[k - 1]) >= max(FADE_RISE, FADE_RISE_SHARE * max(luma[k - 1], luma[k]))

    for i, j in _runs(uniform):
        used[i:min(j + 1, n - 1) + 1] = True
        if i == 0 or j + 1 >= n:
            # A flat shot that opens or closes the video: a jump to another flat picture inside it,
            # or a hard cut between it and the footage, is a cut; a fade is not.
            level = float(np.median(luma[i:j + 1]))
            for k in range(i + 1, j + 1):
                if abs(luma[k] - luma[k - 1]) >= FLAT_JUMP:
                    item = record(True, 'cut', k, first=k, last=k)
                    if item:
                        found.append(item)
            if j - i >= 1 and j + RAMP_LOOK < n and i == 0:
                k = j + 1
                if (std[k] >= FLAT_PICTURE and abs(luma[k] - level) >= FLAT_JUMP / 2
                        and not gain[k + 1:k + 1 + RAMP_LOOK].any()
                        and np.abs(np.diff(luma[k:k + 1 + RAMP_LOOK])).max() < FLAT_STILL):
                    item = record(True, 'cut', k, first=k, last=k)
                    if item:
                        found.append(item)
            if j - i >= 1 and i > 0:
                k = i
                if (std[k - 1] >= FLAT_PICTURE and abs(luma[k] - luma[k - 1]) >= FLAT_JUMP
                        and not gain[max(1, k - RAMP_LOOK):k + 1].any()
                        and np.abs(np.diff(luma[k - RAMP_LOOK:k])).max() < FLAT_STILL):
                    item = record(True, 'cut', k, first=k, last=k)
                    if item:
                        found.append(item)
            continue
        sign = 1 if float(np.median(luma[i:j + 1])) < BLACK else -1
        b = i - 1
        while b > 0 and (gain[b] or uniform[b]) and i - b <= MAX_HOLD:
            b -= 1
        first_b = b
        while b > 1 and i - b <= MAX_HOLD and slopes(b, sign, -1):
            b -= 1                       # a ramp that is not a uniform change of brightness
        b = b if first_b - b >= FADE_RISE_MIN else first_b
        a = j + 1
        while a + 1 < n and (gain[a + 1] or uniform[a + 1]) and a - j <= MAX_HOLD:
            a += 1
        first_a = a
        while a + 1 < n and a - j <= MAX_HOLD and slopes(a + 1, sign, 1):
            a += 1
        a = a if a - first_a >= FADE_RISE_MIN else first_a
        used[j + 1:a + 1] = True
        ramped = b < i - 1 or a > j + 1
        ok, extra = (crosses if ramped else passes)(b, a, max(before[i], after[j + 1]))
        kind = 'flash' if float(np.median(luma[i:j + 1])) > WHITE else 'fade'
        item = record(ok, kind, j + 1, first=i, last=j, **extra)
        if item:
            found.append(item)

    # Hard cuts, and flashes whose peak frames are not a uniform hold.
    spikes = [int(i) for i in np.flatnonzero(spike & ~used & ~gain)]
    k = 0
    while k < len(spikes):
        s = e = spikes[k]
        k += 1
        while k < len(spikes) and (spikes[k] <= e + 1 or (
                spikes[k] <= e + 1 + MAX_HOLD and bool(uniform[e + 1:spikes[k]].all()))):
            e = spikes[k]
            k += 1
        used[s:e + 1] = True
        if uniform[s - 1] or (e + 1 < n and uniform[e + 1]) or e + 1 >= n:
            # the brightness ramp into or out of a hold, or a fade at the end: not a boundary of its own
            record(False, 'flash at the end' if e + 1 >= n else 'ramp of a hold', s, last=e)
            continue
        ok, extra = crosses(s - 1, e + 1, max(before[s], after[e + 1]))
        start = e
        if s < e and _mad(np, th[s], th[e + 1]) <= FIRST_NEW * float(mad[s]):
            start = s
        single = s == e
        if (ok and not single and start == e and not (f8[s] >= RUN_AREA and hist[s] >= RUN_HIST)
                and extra['permanence_mad'] <= MOTION_SLACK * (e - s + 2) * drift(s - 1, e + 1)):
            ok = False
        # A lone frame, or a run none of whose frames is a definite candidate, has to stand out
        # from the smaller changes around it ...
        if ok and (single or not any(strong[s:e + 1])):
            peak = float(mad[s:e + 1].max())
            near = peak / max(around(s, e, peak), 0.01)
            # the calm footage lies inside the shots the change is between
            floor = max((t['frame'] for t in found if t['frame'] <= s - 1), default=0)
            ceil = next((t['frame'] for t in found if t['frame'] > e + 1), None)
            still, kept, structure = _scene_kept(np, th, s, e, floor, ceil)
            extra.update(near=round(near, 2), still=still, kept=kept, structure=structure)
            # ... unless it is a definite candidate and the still parts of the picture were replaced
            if peak < NEAR_BIG and near < NEAR_RATIO and not (
                    any(strong[s:e + 1]) and still >= SCENE_MIN_BLOCKS and kept <= SCENE_KEPT
                    and structure <= SCENE_STRUCTURE):
                ok = False
        if ok and single and (shift[e] <= SHIFT_EXPLAINED or caption[e] or (not strong[e] and not solid[e])):
            ok = False
        item = record(ok, 'flash' if start == e and not single else 'cut', start, last=e, first=s,
                      after_hist=round(float(hist[e + 1]), 3), before_hist=round(float(hist[s - 1]), 3), **extra)
        if item:
            found.append(item)
            claimed[s:e + 1] = True

    # Dissolve: frames that are blends of the shot before and the shot after.
    blend = (hist >= BLEND_STEP) & ~gain & ~uniform & ~np.roll(uniform, 1) & ~spike & ~used
    blend[0] = False
    spans = []
    for i, j in _runs(blend):
        if spans and i <= spans[-1][1] + 2:
            spans[-1][1] = j
        else:
            spans.append([i, j])
    for i, j in spans:
        if claimed[i:j + 1].any():        # bridges a cut that was accepted: that is the transition
            continue
        if not BLEND_MIN_RUN <= j - i + 1 <= BLEND_MAX_RUN or i < 1 + BLEND_CALM_RUN or j + 1 + BLEND_CALM_RUN >= n:
            continue
        used[i:j + 1] = True
        # The shots on both sides are so much quieter than the blend that a hand-held camera counts as calm.
        sides = float(max(np.r_[hist[i - BLEND_CALM_RUN:i], hist[j + 2:j + 2 + BLEND_CALM_RUN]]))
        calm = sides < max(BLEND_CALM, BLEND_SHARE * float(np.median(hist[i:j + 1])))
        ok, extra = crosses(i - 1, j + 1, max(before[i], after[j + 1]))
        fit = _blend_fit(np, th[i - 1], th[j + 1], th[i:j + 1])
        panned = float(np.median([_shift_ratio(np, th[p], th[p + LAG], 4)[0]
                                  for p in range(i, max(i + 1, j + 2 - LAG))]))
        if fit is None:
            weight, unexplained, curve = [0.0, 1.0], 9.0, 9.0
        else:
            weight, unexplained = fit
            steps = np.diff(weight) if len(weight) > 1 else np.array([1.0])
            curve = float(np.abs(steps).sum() / abs(steps.sum())) if abs(steps.sum()) > 1e-6 else 9.0
        progress = float(np.corrcoef(np.arange(len(weight)), weight)[0, 1]) if len(weight) > 2 else 1.0
        # Footage that moves on both sides of the blend drifts much like a blend does: there the
        # frames have to be blends of the two shots more closely.
        still = sides < BLEND_CALM
        ok = (ok and calm and fit is not None and extra['permanence_hist'] >= BLEND_HIST and panned > BLEND_PAN
              and float(np.median(unexplained)) <= (BLEND_RESIDUAL if still else BLEND_RESIDUAL_MOVED)
              and (still or float(np.max(unexplained)) <= BLEND_RESIDUAL_PEAK)
              and progress >= BLEND_WEIGHT and weight[-1] - weight[0] >= 0.3 and curve <= BLEND_CURVE)
        middle = i + int(np.searchsorted(weight, 0.5 * (weight[0] + weight[-1])))
        item = record(ok, 'dissolve', min(middle, j), first=i, last=j, pan=round(panned, 2),
                      unexplained=round(float(np.median(unexplained)), 2), progress=round(progress, 2),
                      curve=round(curve, 2), **extra)
        if item:
            found.append(item)

    found.sort(key=lambda t: t['frame'])

    # Two changes close together are one boundary; see _between().
    kept = []
    for item in found:
        if kept and item['frame'] - kept[-1]['frame'] <= MIN_SHOT:
            first = kept[-1]
            side, to_before, to_after = _between(np, th, first['frame'], item['frame'])
            if side == 'after' or (side is None and item['mad'] <= first['mad']):
                drop, why = item, 'settles' if side else 'short shot'
            else:
                drop, why = first, 'inside the old shot' if side else 'short shot'
            notes.append(('rejected: ' + why, {**drop, 'beside': item['frame'] if drop is first else first['frame'],
                                                'to_before': round(to_before, 1), 'to_after': round(to_after, 1)}))
            if drop is item:
                continue
            kept.pop()
        kept.append(item)
    found = kept
    if debug:
        print('  candidates:')
        shown = ('permanence_mad', 'permanence_hist', 'shift_ratio', 'shift', 'first', 'last',
                 'pan', 'unexplained', 'progress', 'curve', 'near', 'still', 'kept', 'structure',
                 'beside', 'to_before', 'to_after')
        for kind, item in notes:
            print(f"  f{item['frame']:<5} {kind:<20} mad={item['mad']:6.2f} blocks={item['blocks']:.2f}/"
                  f"{item['blocks_strong']:.2f} hist={item['hist']:.3f} ratio={item['ratio']:5.1f} "
                  + ' '.join(f'{key}={item[key]}' for key in shown if key in item))
    return found


def _boundary(pts, frame):
    """Times of the boundary where the shot that starts with `frame` begins; cut_ms as in the
    module docstring."""
    ms = pts[frame] * 1000
    return {'time_s': round(float(pts[frame]), 6), 'pts_ms': round(float(ms), 3),
            'first_frame_ms': math.floor(ms), 'cut_ms': math.floor(ms) + 1}
