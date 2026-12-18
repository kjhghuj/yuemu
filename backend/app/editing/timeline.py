from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from app.editing.edit_spec import requested_seconds
from app.editing.segment_bounds import ReviewRequired, TimelineError, plan_ranges

MIN_SEGMENT_MS = 2_000
PREFERRED_SEGMENT_MS = 14_500
SEGMENT_LIMIT_MS = 15_000
MAX_SOURCE_MS = 45_000
VideoMode = Literal["wan3", "happywan"]


@dataclass(frozen=True, slots=True)
class Segment:
    start_ms: int
    end_ms: int
    video_mode: VideoMode = "wan3"

    @property
    def generation_seconds(self) -> int:
        if self.video_mode == "happywan":
            return requested_seconds(self.end_ms - self.start_ms, minimum=2, maximum_ms=MAX_SOURCE_MS)
        return requested_seconds(self.end_ms - self.start_ms)


@dataclass(frozen=True, slots=True)
class TimelinePlan:
    segments: tuple[Segment, ...]
    speech_crossings_ms: tuple[int, ...] = ()


def required_segment_count(duration_ms: int, video_mode: VideoMode = "wan3") -> int:
    if video_mode == "happywan":
        if type(duration_ms) is not int or not MIN_SEGMENT_MS <= duration_ms <= MAX_SOURCE_MS:
            raise TimelineError("HappyWan 原片须为 2～45 秒（含 45 秒）。")
        return 1
    if type(duration_ms) is not int or not MIN_SEGMENT_MS <= duration_ms < MAX_SOURCE_MS:
        raise TimelineError("原片时长须至少 2 秒且不足 45 秒。")

    count = duration_ms // SEGMENT_LIMIT_MS + 1
    if duration_ms > count * (SEGMENT_LIMIT_MS - 1):
        raise TimelineError("原片无法切分为每段不足 15 秒的时间轴，请裁短后重试。")
    return count


def build_timeline(duration_ms: int, cut_points_ms: Sequence[int] = (), video_mode: VideoMode = "wan3") -> tuple[Segment, ...]:
    count = required_segment_count(duration_ms, video_mode)
    if len(cut_points_ms) != count - 1 or any(type(point) is not int for point in cut_points_ms):
        raise TimelineError(f"当前原片需要 {count - 1} 个整数毫秒剪辑点。")

    if video_mode == "happywan":
        return (Segment(0, duration_ms, video_mode),)
    boundaries = (0, *cut_points_ms, duration_ms)
    segments = tuple(Segment(start, end) for start, end in zip(boundaries, boundaries[1:]))
    if any(not MIN_SEGMENT_MS <= segment.end_ms - segment.start_ms < SEGMENT_LIMIT_MS for segment in segments):
        raise TimelineError("剪辑点必须按时间递增，且每段参考视频须至少 2 秒且不足 15 秒。")
    return segments


def plan_timeline(
    duration_ms: int,
    *,
    scene_points_ms: Sequence[int] = (),
    pause_points_ms: Sequence[int] = (),
    utterances: Sequence[dict] = (),
) -> TimelinePlan:
    count = required_segment_count(duration_ms)
    for limit in (PREFERRED_SEGMENT_MS, SEGMENT_LIMIT_MS - 1):
        if duration_ms <= count * limit:
            try:
                spans = plan_ranges(
                    duration_ms, scene_points_ms, pause_points_ms, utterances,
                    min_ms=MIN_SEGMENT_MS, max_ms=limit, required_count=count,
                )
                return TimelinePlan(tuple(Segment(*span) for span in spans))
            except ReviewRequired:
                pass

    spans = plan_ranges(
        duration_ms, scene_points_ms, pause_points_ms, utterances,
        min_ms=MIN_SEGMENT_MS, max_ms=SEGMENT_LIMIT_MS - 1, required_count=count, allow_speech_split=True,
    )
    crossings = tuple(
        end_ms
        for _, end_ms in spans[:-1]
        if any(wording["start_ms"] < end_ms < wording["end_ms"] for wording in utterances)
    )
    return TimelinePlan(tuple(Segment(*span) for span in spans), crossings)
