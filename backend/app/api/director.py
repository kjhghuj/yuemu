import hashlib
import json
import re
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select

from app.api.errors import ApiError
from app.api.videos import VideoQuoteInput, available_models
from app.auth.session import CurrentUser
from app.billing.generation import generation_inputs, preview_inputs, video_price
from app.database.models import DirectorCall, DirectorPlan, DirectorPreview, Order, Project, QuoteAsset, VideoOutput, VideoSegment
from app.jobs.publication import output_details
from app.database.session import DatabaseSession
from app.director.drafts import PRODUCT_DIRECTION
from app.director.instructions import default_bgm, is_text_edit, preserve_voice_request, source_audio_request
from app.director.limits import DIRECTOR_BODY_BYTES, chat_slot, check_text, reserve_call, reserve_request
from app.director.timing import DirectorTiming
from app.director.outline import SYSTEM_PROMPT
from app.editing.timeline import Segment, required_segment_count
from app.jobs import director_proxy, heavy
from app.jobs.generate import DirectorServices, director_url
from app.jobs.policy import lock_catalog, missing_model_keys
from app.jobs.queue import JOB_LIFETIME
from app.jobs.settings import WorkerSettings
from app.media.intake import MediaValidationError, validate_source_video
from app.media.reference import prepare_wan_reference
from app.providers.glm import DirectorContentFiltered, DirectorRejected, DirectorResponseError, director_events
from app.providers.wan3 import WanParameters
from app.providers.privacy import public_message
from app.storage.oss import OssStorage, get_oss_storage

router = APIRouter(prefix="/videos/director", tags=["AI 导演"], max_body_size=DIRECTOR_BODY_BYTES)


def get_director_storage() -> OssStorage:
    return get_oss_storage()


DirectorStorage = Annotated[OssStorage, Depends(get_director_storage)]


class PrepareInput(BaseModel):
    project_id: UUID
    video_asset_id: UUID


@router.post("/prepare")
def prepare(body: PrepareInput, database: DatabaseSession, user: CurrentUser):
    director_proxy.source_video(database, body.project_id, body.video_asset_id, user.id)
    director_proxy.register(database, body.project_id, body.video_asset_id)
    database.commit()
    return {"accepted": True}


class Question(BaseModel):
    question: str = Field(pattern=r"\S")
    options: list[Annotated[str, Field(pattern=r"\S")]] = Field(min_length=1)


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(pattern=r"\S")
    questions: list[Question] = Field(default_factory=list)


class ChatInput(VideoQuoteInput):
    previous_call: int | None = Field(default=None, gt=0, le=2**63 - 1)
    image_notes: str = ""
    prior_prompts: list[str] = Field(default_factory=list)
    trace_id: UUID = Field(default_factory=uuid4)
    messages: list[Turn] = Field(min_length=1)


class Reply(BaseModel):
    reply: str = Field(pattern=r"\S")
    brief: str = Field(pattern=r"\S")
    questions: list[Question] = Field(default_factory=list)


class PreviewSegment(BaseModel):
    ordinal: int
    start_ms: int
    end_ms: int
    prompt: str | None
    issue: str | None
    parameters: WanParameters


class Preview(BaseModel):
    video_mode: str
    estimated_fen: int | None
    pricing: dict | None = None
    preview_id: UUID | None
    segments: list[PreviewSegment]
    warnings: list[str]


def chat_context(body, config, brief, reply):
    # 不保留对话原文，也不依赖客户端声明的默认模型。
    state = [body.model_dump(mode="json", exclude={
        "messages", "brief", "trace_id", "previous_call", "prior_prompts",
    }), config["routes"], config["instruction"], config["video_mode"],
        SYSTEM_PROMPT, PRODUCT_DIRECTION, brief.strip(), reply]
    return hashlib.sha256(json.dumps(state, sort_keys=True, default=str).encode()).hexdigest()


def text_followup(database, body, config):
    if (not body.previous_call or body.prior_prompts or len(body.messages) < 3
            or body.messages[-2].role != "assistant" or not body.brief.strip()):
        return False
    if not is_text_edit(body.messages[-1].text):
        return False
    context = database.scalar(select(DirectorCall.chat_context).where(
        DirectorCall.id == body.previous_call, DirectorCall.project_id == body.project_id,
        DirectorCall.stage == "chat",
    ))
    database.commit()
    return context == chat_context(body, config, body.brief, body.messages[-2].text)


def director_inputs(body: VideoQuoteInput, database: DatabaseSession, owner_id: UUID):
    ids = [body.video_asset_id, *body.image_asset_ids]
    config, assets = generation_inputs(
        database, owner_id, body.project_id, ids, body.resolution, body.market, body.language, body.selection(database),
    )
    try:
        settings = WorkerSettings()
    except ValidationError:
        raise ApiError(503, "DIRECTOR_UNAVAILABLE", "导演服务尚未配置。") from None
    if "glm" in missing_model_keys(config["keys"]):
        raise ApiError(503, "DIRECTOR_UNAVAILABLE", "导演模型密钥尚未配置，请联系管理员。")
    reserve_request(database, owner_id, config, chat=True)
    # 读取素材快照后释放行锁，避免等待模型时阻塞画布保存。
    for asset in assets:
        database.expunge(asset)
    database.commit()
    return config, assets, settings


@contextmanager
def director_session(body: VideoQuoteInput, storage: OssStorage, inputs):
    config, assets, settings = inputs
    prefix = f"job-work/{body.project_id}/{uuid4()}"
    deadline = min(datetime.now(UTC) + JOB_LIFETIME, *(asset.expires_at for asset in assets))
    try:
        with TemporaryDirectory(prefix="yumu-director-") as temp, httpx.Client(
            timeout=settings.request_timeout_seconds, trust_env=False,
        ) as client:
            services = DirectorServices(
                settings, storage, client, keys=config["keys"], channel=config.get("director_channel"),
                upload_provider=config.get("director_upload"),
            )
            yield services, assets, Path(temp), prefix, deadline, config
    except DirectorContentFiltered:
        raise ApiError(422, "DIRECTOR_FILTERED", "导演模型内容审核未通过，请调整素材或要求。") from None
    except DirectorRejected as error:
        raise ApiError(502, "DIRECTOR_REJECTED", str(error)) from None
    except DirectorResponseError as error:
        raise ApiError(502, "DIRECTOR_RESPONSE", str(error)) from None
    except MediaValidationError as error:
        raise ApiError(422, "DIRECTOR_MEDIA", str(error)) from None
    except ValueError:
        raise ApiError(422, "DIRECTOR_INPUT", "导演无法处理当前素材，请检查素材和临时读取通道。") from None


@router.post("/chat", response_class=StreamingResponse, dependencies=[Depends(chat_slot)],
             responses={200: {"content": {"application/x-ndjson": {}}}})
def chat(body: ChatInput, database: DatabaseSession, user: CurrentUser, storage: DirectorStorage):
    if body.messages[-1].role != "user":
        raise ApiError(422, "DIRECTOR_INPUT", "请先告诉导演你的要求。")
    if len(body.messages) - 1 > 20:
        raise ApiError(422, "DIRECTOR_HISTORY_LIMIT", "导演对话最多可附带 20 条历史消息。")
    check_text(body.brief, body.image_notes, body.prior_prompts,
               [turn.model_dump(exclude={"role"}) for turn in body.messages])
    timing = DirectorTiming(body.trace_id)
    inputs = director_inputs(body, database, user.id)
    timing.mark("authorized")

    def stream():
        try:
            for event in chat_events(body, storage, inputs, database, timing):
                yield json.dumps(event, ensure_ascii=False) + "\n"
        except ApiError as error:
            timing.mark("error", status=error.status_code)
            yield json.dumps({"type": "error", "status": error.status_code, **error.detail.model_dump()}, ensure_ascii=False) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def chat_events(body: ChatInput, storage: OssStorage, inputs, database, timing):
    with director_session(body, storage, inputs) as (services, assets, folder, prefix, deadline, config):
        text_only = text_followup(database, body, config)
        mode = config["video_mode"]
        video = assets[0]
        video_url, image_urls = None, []
        if not text_only:
            yield {"type": "status", "text": "正在准备参考视频和商品图…"}
            try:
                key = director_proxy.prepare(database.get_bind(), storage, body.project_id, video, folder, timing)
            except heavy.HeavySlotLost:
                raise ApiError(503, "DIRECTOR_MEDIA", "视频准备已中断，请重新发送。") from None
            video_url = director_url(services, key, deadline)
            image_urls = [director_url(services, a.object_key, deadline) for a in assets[1:]]
            timing.mark("media_ready")
        layout = "全片时间轴" if mode == "happywan" else "分段五层要求"
        packet = body.model_dump(exclude={"trace_id", "previous_call", "video_asset_id", "image_asset_ids", "project_id"})
        packet["duration_ms"] = video.duration_ms
        packet["preset"] = config["instruction"]
        if text_only:
            packet["messages"] = packet["messages"][-1:]
        events = director_events(
            services.client, services.director_key,
            system_prompt=SYSTEM_PROMPT + (
                "按最新用户消息更新 brief，brief 优先于 preset 和 language。保留明确的口播、字幕语言及原声要求。"
                "例如默认马来语而用户指定英语口播，就用英语口播。不要口播时不加旁白、配音或朗读，也不等于整片静音。"
                "用户未指定音乐时，视频模型默认沿用原片已有的 BGM。不要追问配乐，不在 brief 补写音乐要求，"
                "也不要把 prior_prompts 中的默认配乐说明写回 brief。用户明确要求保留 BGM 时才写入保留原片音轨。"
                "仅在用户明确取消全部字幕时，把「不要字幕。」作为 brief 独立一句保留。"
                "只禁用口播或去除原字不代表取消字幕。以最新要求为准，不保留冲突旧指令。"
            ) + (
                "本轮仅根据最新指令修改已确认的 brief。没有附图视频，不推断或声称看见任何画面。"
                "reply 用一句中文说明修改结果，不列修订过程或复述旧稿。brief 只修改相关内容，返回完整要求，保留时间码、逐字台词和否定指令。"
                "不重复辅助图附注。仅返回 JSON，先 reply，再 questions 空数组，再 brief。"
                if text_only else PRODUCT_DIRECTION + (
                "你正在和创作者对话。"
                "reply 用中文直接回答最新问题，先说原片可见事实，再说替换建议。追问指定时刻时只核对此处，"
                "看不到所问动作就明确说明，不将局部观察外推至其他时段。历史回复有误时同步纠正 brief，勿声称逐帧核查。"
                "用户未要求转写或翻译时，reply 和 brief 均不引用或列举原片字幕，不自行决定保留或删除。"
                "只概括与当前问题相关的变化，不逐秒复述。"
                f"brief 按{layout}写成可独立执行的完整编辑要求，按原片顺序用可见动作定位，写清替换对象、"
                "外观依据、保留区域和已确认的声画要求。未要求修改的动作写成跟随底片，不指定新的起止姿势或表情。"
                "用户给定的时间码、字幕原文和台词逐字保留。"
                "系统会按节点自动附上辅助图用途，brief 不要重复附注。"
                "修改方案时，参考 prior_prompts，在 brief 中保留未要求修改的内容，按最新要求调整相关镜头。"
                "用户要求成稿时，说明创作思路或本次改动，不指引界面操作，不编造剪点、模型参数或已生成的结果。"
                "用户未确认的提议不写成要求，明确保留用户对字幕和口播的否定指令。不输出链接或任何内部信息。"
                "明确不要配音或旁白时，在 brief 声音要求中统一写「不生成口播」。"
                "逐项核对用户已确认的要求。口播或字幕未指定时，brief 完全省略对应项，不写默认值、禁用指令、待确认说明或备选方案。"
                "追问只放在 questions，正文不重复提问。仅就会影响成片且尚未确定的事项提问，每题提供互斥、具体、可直接采用的简短选项。"
                "信息充分时 questions 返回空数组。"
                '只输出 JSON，先写 reply，再写 questions 和 brief。格式为 {"reply":"中文回复","questions":[{"question":"待确认事项","options":["方案甲","方案乙"]}],"brief":"完整创作要求"}。'
            )),
            instruction=json.dumps(packet, ensure_ascii=False),
            video_url=video_url, image_urls=image_urls,
        )
        yield {"type": "status", "text": "导演正在更新创作要求…" if text_only else "导演正在分析镜头和商品细节…"}
        lock_catalog(database)
        call_id = reserve_call(database, body.project_id, config, "chat")
        database.commit()
        timing.mark("model_start", visual=not text_only)
        first = True
        for result in events:
            if isinstance(result, str):
                if first:
                    timing.mark("first_reply")
                    first = False
                yield {"type": "delta", "text": result}
                continue
            timing.usage("model_done", result.usage)
            call = database.get(DirectorCall, call_id)
            call.request_id, call.tokens = result.request_id, result.usage
            try:
                answer = Reply.model_validate(result.document)
                answer.brief = preserve_voice_request(answer.brief, body.messages[-1].text, body.brief)
                if any(s in answer.model_dump_json().lower() for s in ("https://", "http://", "data:", "\\u0000")):
                    raise DirectorResponseError("导演回复包含无法保存的链接或内容。")
                call.chat_context = chat_context(body, config, answer.brief, answer.reply)
            except ValidationError:
                raise DirectorResponseError("导演没有返回完整回复和创作要求。") from None
            finally:
                # 已返回的异常格式依然计入渠道用量，但不能用于后续文字分流。
                database.commit()
    timing.mark("done")
    yield {"type": "done", "call_id": str(call_id), **answer.model_dump()}


def save_preview(database, owner_id, body, config, data, duration_ms, *, commit=True) -> Preview:
    segments = [
        PreviewSegment(
            **segment, issue=public_message(issue),
            parameters=WanParameters(
                config["display"], Segment(segment["start_ms"], segment["end_ms"], config["video_mode"]).generation_seconds,
                body.resolution, body.ratio,
            ),
        )
        for segment, issue in zip(data["segments"], data["outline"]["review_messages"], strict=True)
    ]
    estimate = video_price(database, owner_id, config, body.resolution)
    from app.billing.generation import video_pricing
    pricing = video_pricing(database, owner_id, config, body.resolution, estimate, duration_ms) if estimate is not None else None
    if pricing:
        estimate = pricing["total"]
    result = Preview(preview_id=None, segments=segments, warnings=[public_message(w) for w in data["outline"]["warnings"]],
                     video_mode=config["video_mode"], estimated_fen=estimate, pricing=pricing)
    if all(segment.prompt for segment in segments):
        if not database.scalar(select(Project.id).where(
            Project.id == body.project_id, Project.owner_id == owner_id,
        ).with_for_update(read=True, key_share=True)):
            raise ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")
        result.preview_id = uuid4()
        database.add(DirectorPreview(
            id=result.preview_id, project_id=body.project_id, plan=data,
            inputs=preview_inputs([body.video_asset_id, *body.image_asset_ids], body.market, body.language, body.resolution, body.ratio,
                                  body.brief, config),
        ))
        if commit:
            database.commit()
    return result


def restore_references(storage, body, video, segments, mode):
    missing = [s for s in segments if not storage.has_object(s["reference_key"])]
    if not missing:
        return
    prefix = f"job-work/{body.project_id}/{uuid4()}"
    with heavy.slot(heavy.PRIORITY_PAID), TemporaryDirectory(prefix="yumu-reuse-") as temp:
        source = Path(temp) / str(video.id)
        storage.download_object(video.object_key, source, video.size)
        info = validate_source_video(source, mode)
        for part in missing:
            span = Segment(part["start_ms"], part["end_ms"], mode)
            name = f"ref-{part['ordinal']}.mp4"
            clip = prepare_wan_reference(source, info, span, Path(temp) / name, include_audio=default_bgm(body.brief))
            part["reference_key"] = f"{prefix}/{name}"
            storage.store_verified(part["reference_key"], clip.path, "video/mp4")


@router.post("/reuse/{output_id}")
def reuse_output(output_id: UUID, project_id: UUID, database: DatabaseSession, user: CurrentUser, storage: DirectorStorage):
    row = database.execute(output_details().where(
        VideoOutput.id == output_id, Order.owner_id == user.id, Order.status == "settled",
        VideoOutput.review != "rejected",
    )).one_or_none()
    if not row or not database.scalar(select(Project.id).where(Project.id == project_id, Project.owner_id == user.id)):
        raise ApiError(404, "REUSE_MISSING", "作品或目标项目不可用。")
    _, job, quote = row
    plan = database.get(DirectorPlan, job.id)
    parts = list(database.scalars(select(VideoSegment).where(
        VideoSegment.job_id == job.id,
    ).order_by(VideoSegment.ordinal)))
    ids = list(database.scalars(select(QuoteAsset.asset_id).where(
        QuoteAsset.quote_id == quote.id,
    ).order_by(QuoteAsset.position)))
    if not plan or "creation" not in plan.outline or len(parts) != job.total_segments or not all(s.prompt for s in parts):
        raise ApiError(422, "PLAN_MISSING", "这条作品没有完整定稿，无法使用同款。")
    choices = {(role, route): item.value for role, route, item in available_models(database)}

    def choice(role):
        group, _, model = quote.routing["routes"][role]
        return choices.get((role, f"{group}::{model}"), "")

    body = VideoQuoteInput(
        project_id=project_id, video_asset_id=ids[0], image_asset_ids=ids[1:], market=quote.market,
        language=quote.language, resolution=quote.resolution, ratio=quote.ratio, brief=quote.brief,
        director_choice=choice("glm"), video_choice=choice("wan"),
    )
    draft = dict(request=body, source=plan.outline["creation"], prompts=[s.prompt for s in parts],
                 preview=None, issue=None)
    if not body.director_choice or not body.video_choice:
        return {**draft, "issue": "原模型已下架，请选择可用模型并重新确认方案。"}
    segments = [{key: getattr(s, key) for key in (
        "ordinal", "start_ms", "end_ms", "reference_key", "prompt", "voiceover", "edit_spec",
    )} for s in parts]
    data = {"outline": plan.outline, "segments": segments}
    try:
        config, assets = generation_inputs(database, user.id, project_id, ids, body.resolution, body.market,
                                           body.language, body.selection(database))
        if config["video_mode"] != quote.video_mode or config["display"] != quote.model_id:
            return {**draft, "issue": "模型规格已变更，请核对后重新分镜。"}
        # 下载和转码期间不持有项目、素材行锁。写入前重新核对归属和可用性。
        owner = user.id
        mode = quote.video_mode
        video = assets[0]
        database.expunge(video)
        database.commit()
        restore_references(storage, body, video, segments, mode)
        if not database.scalar(output_details().where(
            VideoOutput.id == output_id, Order.owner_id == owner, Order.status == "settled",
            VideoOutput.review != "rejected",
        )):
            raise ApiError(404, "REUSE_MISSING", "作品不可用。")
        current, assets = generation_inputs(database, owner, project_id, ids, body.resolution, body.market,
                                            body.language, body.selection(database))
        if current["video_mode"] != mode or current["display"] != config["display"]:
            return {**draft, "issue": "模型规格已变更，请核对后重新分镜。"}
        draft["preview"] = save_preview(database, owner, body, current, data, assets[0].duration_ms)
    except MediaValidationError as error:
        raise ApiError(422, "REFERENCE_INVALID", "无法恢复参考片，请核对原视频。") from error
    except ApiError as error:
        if error.status_code not in (409, 422):
            raise
        draft["issue"] = error.detail.message
    return draft


class Revision(VideoQuoteInput):
    prompts: list[str]


@router.post("/preview/{preview_id}/revision")
def revise_preview(preview_id: UUID, body: Revision, database: DatabaseSession, user: CurrentUser) -> Preview:
    check_text(body.brief, body.prompts)
    lock_catalog(database)
    original = database.scalar(select(DirectorPreview).join(Project).where(
        DirectorPreview.id == preview_id, Project.id == body.project_id, Project.owner_id == user.id,
    ))
    if not original:
        raise ApiError(404, "PREVIEW_MISSING", "预览已失效，请重新生成提示词。")
    ids = [body.video_asset_id, *body.image_asset_ids]
    config, assets = generation_inputs(
        database, user.id, body.project_id, ids, body.resolution, body.market, body.language, body.selection(database),
    )
    current = preview_inputs(ids, body.market, body.language, body.resolution, body.ratio, body.brief, config)
    if any(original.inputs.get(k) != current[k] for k in ("assets", "market", "language", "brief", "instruction")):
        raise ApiError(409, "PREVIEW_INCOMPATIBLE", "素材或创作设置已改变。原稿已保留，请恢复原设置或重新分镜。")
    segments = original.plan["segments"]
    mode = current["video_mode"]
    duration = assets[0].duration_ms
    if mode != original.inputs["video_mode"] and (
        len(segments) != required_segment_count(duration, mode)
        or Segment(0, duration, mode).generation_seconds != Segment(0, duration, original.inputs["video_mode"]).generation_seconds
    ):
        raise ApiError(409, "PREVIEW_INCOMPATIBLE", "新模型要求的分段或时长与原稿不同，请换回兼容模型或重新分镜。")
    if len(segments) != len(body.prompts):
        raise ApiError(422, "PREVIEW_STRUCTURE", "不能改变分段数量。")
    revised = []
    for segment, prompt in zip(segments, body.prompts, strict=True):
        tokens = r"\d+\.\d{3}s|(?:@图|@视频|<图片|<视频)\d+>?"
        if (not prompt.strip() or "\x00" in prompt
                or re.findall(tokens, prompt) != re.findall(tokens, segment["prompt"])):
            raise ApiError(422, "PREVIEW_STRUCTURE", "请保留镜头时间、素材编号和提示词正文。")
        voice = re.search(r'只逐字朗读："(.+?)"', prompt)
        if bool(segment["voiceover"]) != bool(voice):
            raise ApiError(422, "PREVIEW_VOICE", "请保留口播标记，如需切换口播，请在导演对话中说明并重新分镜。")
        if bool(source_audio_request(segment["prompt"])) != bool(source_audio_request(prompt)):
            raise ApiError(422, "PREVIEW_AUDIO", "如需更改原片背景音的保留方式，请在导演对话中说明并重新分镜。")
        prompt = prompt.replace(
            f"输出 {original.inputs['ratio']}，{original.inputs['resolution']}，有效内容到 ",
            f"输出 {body.ratio}，{body.resolution}，有效内容到 ",
        )
        if mode != original.inputs["video_mode"]:
            if mode == "happywan":
                prompt = re.sub(r"<图片(\d+)>", r"@图\1", prompt).replace("<视频1>", "@视频1")
            else:
                prompt = re.sub(r"@图(\d+)", r"<图片\1>", prompt).replace("@视频1", "<视频1>")
        revised.append({**segment, "prompt": prompt, "voiceover": voice[1] if voice else None})
    return save_preview(database, user.id, body, config, {**original.plan, "segments": revised}, assets[0].duration_ms)
