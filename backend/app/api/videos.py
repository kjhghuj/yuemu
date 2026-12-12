from fastapi import APIRouter
from pydantic import BaseModel

from app.providers.wan3 import RATIOS, RESOLUTIONS

router = APIRouter(prefix="/videos", tags=["视频"])


class VideoOption(BaseModel):
    value: str
    label: str


class VideoOptions(BaseModel):
    markets: list[VideoOption]
    languages: list[VideoOption]
    resolutions: list[VideoOption]
    ratios: tuple[str, ...]


@router.get("/options", operation_id="getVideoOptions")
def get_video_options() -> VideoOptions:
    return VideoOptions(
        markets=[
            VideoOption(value="PH", label="菲律宾"),
            VideoOption(value="MY", label="马来西亚"),
            VideoOption(value="TH", label="泰国"),
            VideoOption(value="VN", label="越南"),
            VideoOption(value="SG", label="新加坡"),
            VideoOption(value="", label="未指定"),
        ],
        languages=[
            VideoOption(value="en", label="英语"),
            VideoOption(value="zh", label="中文"),
            VideoOption(value="th", label="泰语"),
            VideoOption(value="vi", label="越南语"),
            VideoOption(value="ms", label="马来语"),
        ],
        resolutions=[VideoOption(value=value, label=value.upper()) for value in RESOLUTIONS],
        ratios=RATIOS,
    )
