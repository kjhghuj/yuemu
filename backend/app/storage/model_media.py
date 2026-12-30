"""本机只读通道只向模型提供商品图和经过处理的参考视频。"""

import re


def shareable_media(key: str, content_type: str) -> bool:
    if re.fullmatch(r"assets/[\da-f-]+/[\da-f-]+", key):
        return content_type in {"image/jpeg", "image/png", "image/webp"}
    return content_type == "video/mp4" and bool(re.fullmatch(
        r"job-work/[\da-f-]+/[\da-f-]+/(?:(?:ref|window|draft)-\d+|audit)\.mp4", key,
    ))
