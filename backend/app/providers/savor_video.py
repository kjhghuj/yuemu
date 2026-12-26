"""可用无声参考视频和商品图生成全片的赏心型号。只列已核对的规格。"""
from typing import Literal, NamedTuple


class VideoPreset(NamedTuple):
    series: str
    variant: str
    sizes: tuple[str, ...]
    unit: Literal["second", "video_call"] = "second"
    seconds: tuple[int, int] = (4, 30)


LOW = ("480p", "720p")
HIGH = ("720p", "1080p")
ALL = ("480p", "720p", "1080p")
HD = ("720p",)

# 按次版 2.5 的 1080p/4K 不接受参考视频。PixVerse 的参考片最长 30 秒。
VIDEOS = {
    "happywan": VideoPreset("HappyWan", "标准", ALL, seconds=(10, 45)),
    "happywan-prime": VideoPreset("HappyWan", "加速", ALL, seconds=(10, 45)),
    "seedance-2.6-eco": VideoPreset("Seedance 2.6", "经济", HIGH),
    "seedance-2.6-flash-full": VideoPreset("Seedance 2.6", "快速全参", HIGH),
    "seedance-2.6-flash-face-full": VideoPreset("Seedance 2.6", "快速真人全参", LOW),
    "seedance-2.6-full": VideoPreset("Seedance 2.6", "全参", HIGH),
    "seedance-2.6-flash-t": VideoPreset("Seedance 2.6", "快速", HD, "video_call"),
    "seedance-2.6-t-eco": VideoPreset("Seedance 2.6", "经济", HIGH, "video_call"),
    "seedance-2.6-t": VideoPreset("Seedance 2.6", "标准", HIGH, "video_call"),
    "seedance-2.6-face-t-eco": VideoPreset("Seedance 2.6", "真人经济", HD, "video_call"),
    "seedance-2.6-face-t": VideoPreset("Seedance 2.6", "真人", HIGH, "video_call"),
    "seedance-2.5-t-eco": VideoPreset("Seedance 2.5", "经济", LOW, "video_call"),
    "seedance-2.5-t": VideoPreset("Seedance 2.5", "标准", LOW, "video_call"),
    "seedance-2.5-face-t-eco": VideoPreset("Seedance 2.5", "真人经济", LOW, "video_call"),
    "seedance-2.5-face-t": VideoPreset("Seedance 2.5", "真人", LOW, "video_call"),
    "magi-2": VideoPreset("Magi 2", "标准", ("1080p",)),
    "muse-2": VideoPreset("Muse 2", "标准", HD, seconds=(5, 30)),
    "pixverse-v7": VideoPreset("PixVerse V7", "标准", ALL),
}
