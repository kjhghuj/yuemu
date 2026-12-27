"""仅复用同一项目内原片全长的对话代理。实裁参考片有独立的时间轴。"""
import logging
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.database.models import Asset, DirectorProxy, DirectorTask, Project, VideoExport, VideoJob
from app.director.timing import DirectorTiming
from app.jobs import heavy
from app.media.intake import validate_source_video
from app.media.reference import MAX_PROXY_SIDE, PROXY_FPS, prepare_director_proxy

# 原片对象由 owner_id 和不可变的 asset_id 唯一确定。编码规则改变时同步改版本。
SPEC = f"source-full-v1-{PROXY_FPS}-{MAX_PROXY_SIDE}"


def source_video(db, project_id, asset_id, owner_id):
    video = db.scalar(select(Asset).join(Project, Project.owner_id == Asset.owner_id).where(
        Project.id == project_id, Project.owner_id == owner_id, Asset.id == asset_id,
        Asset.kind == "video", Asset.status == "ready", Asset.expires_at > func.clock_timestamp(),
    ).with_for_update(read=True, key_share=True))
    if not video:
        raise ApiError(422, "VIDEO_ASSET_UNAVAILABLE", "项目或参考视频不可用，请重新核对。")
    return video


def register(db, project_id, asset_id):
    db.execute(insert(DirectorProxy).values(
        project_id=project_id, asset_id=asset_id, spec=SPEC, status="queued",
    ).on_conflict_do_nothing())


def prepare(engine, storage, project_id, video, folder: Path, timing, *, background=False):
    identity = (project_id, video.id, SPEC)
    waited = False
    while True:
        with Session(engine) as db:
            row = db.get(DirectorProxy, identity)
            if background or not row or row.status != "building":
                cached = row.object_key if row and row.status == "ready" else None
                break
            # 事务结束立即释放探测锁。名额空闲说明原执行者已退出，转入正常认领。
            if db.scalar(select(func.pg_try_advisory_xact_lock(heavy.HEAVY_LOCK))):
                cached = None
                break
        waited = True
        time.sleep(heavy.LOCK_RETRY_SECONDS)

    if cached and storage.has_object(cached):
        if waited:
            with Session(engine) as db:
                source_video(db, project_id, video.id, video.owner_id)
        timing.mark("proxy_shared" if waited else "proxy_hit")
        return cached

    # 重型名额本身就是跨 API/Worker 的会话租约。等待时不占事务或连接池。
    with heavy.slot(heavy.PRIORITY_IDLE if background else heavy.PRIORITY_PAID):
        timing.mark("slot")
        with Session(engine) as db, db.begin():
            source_video(db, project_id, video.id, video.owner_id)
            register(db, project_id, video.id)
            row = db.get(DirectorProxy, identity, with_for_update=True)
            if background and row.status != "queued":
                return None
            if row.status == "ready" and row.object_key != cached:
                timing.mark("proxy_shared")
                return row.object_key
            # 已获得唯一名额，残留 building 只能属于失去协调连接的旧执行者。
            key = f"job-work/{project_id}/{uuid4()}/chat-proxy.mp4"
            row.object_key, row.status = key, "building"

        claim = update(DirectorProxy).where(
            DirectorProxy.project_id == project_id, DirectorProxy.asset_id == video.id,
            DirectorProxy.spec == SPEC, DirectorProxy.object_key == key,
        )
        try:
            source = folder / "source"
            storage.download_object(video.object_key, source, video.size)
            timing.mark("download")
            info = validate_source_video(source, "happywan")
            timing.mark("validate")
            proxy = prepare_director_proxy(source, info, 0, video.duration_ms, folder / "window-1.mp4")
            timing.mark("proxy")
            heavy.check()
            storage.store_verified(key, proxy, "video/mp4")
            timing.mark("upload")
            heavy.check()
            with Session(engine) as db, db.begin():
                source_video(db, project_id, video.id, video.owner_id)
                if not db.execute(claim.values(status="ready")).rowcount:
                    raise heavy.HeavySlotLost("代理视频准备已被接管。")
            return key
        except Exception:
            with Session(engine) as db, db.begin():
                db.execute(claim.where(DirectorProxy.status == "building").values(status="failed"))
            raise


def next_idle_video(db):
    now = func.now()
    return db.execute(select(DirectorProxy.project_id, Asset).join(Asset).where(
        DirectorProxy.spec == SPEC, DirectorProxy.status == "queued",
        Asset.status == "ready", Asset.expires_at > now,
        ~select(VideoJob.id).where(
            VideoJob.status.in_(("queued", "generating")), VideoJob.available_at <= now,
        ).exists(),
        ~select(DirectorTask.id).where(DirectorTask.status == "queued").exists(),
        ~select(VideoExport.id).where(VideoExport.status == "queued").exists(),
        ~select(Asset.id).where(Asset.status == "uploaded", Asset.expires_at > now).correlate(None).exists(),
    ).order_by(DirectorProxy.created_at).limit(1)).first()


def run_idle_proxies(engine, storage, settings, stopped):
    while not stopped.is_set():
        try:
            with Session(engine) as db:
                pending = next_idle_video(db)
            if pending and not stopped.is_set():
                project_id, video = pending
                with TemporaryDirectory(prefix="yumu-director-") as folder:
                    prepare(engine, storage, project_id, video, Path(folder), DirectorTiming(video.id), background=True)
                continue
        except heavy.HeavyBusy:
            pass
        except Exception as error:
            logging.warning("导演代理预处理未完成，保留按需处理：%s", type(error).__name__)
        stopped.wait(settings.poll_seconds)
