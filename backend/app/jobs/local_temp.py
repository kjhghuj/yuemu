"""核对任务租约后清理本进程遗留的 yumu 临时目录，不触碰系统临时目录中的其他内容。"""
import logging
import shutil
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from sqlalchemy.orm import Session

from app.database.models import Asset, VideoExport, VideoJob

logger = logging.getLogger(__name__)
JOB_LIFETIME = timedelta(hours=24)
PREFIXES = (
    "yumu-worker-", "yumu-export-", "yumu-asset-", "yumu-cover-", "yumu-director-",
    "yumu-asr-", "yumu-canvas-",
)


def cleanup_local_temp(engine, *, directory: Path | None = None, now: datetime | None = None) -> int:
    root = Path(directory or tempfile.gettempdir())
    now = now or datetime.now(timezone.utc)
    if not root.is_dir():
        return 0
    removed = 0
    with Session(engine) as database:
        for item in root.iterdir():
            if not item.name.startswith(PREFIXES) or item.is_symlink() or not item.is_dir():
                continue
            try:
                if remove_stale(item, database, now):
                    shutil.rmtree(item)
                    removed += 1
            except OSError:
                logger.warning("清理临时目录失败：%s", item.name)
    return removed


def remove_stale(path: Path, database: Session, now: datetime) -> bool:
    name = path.name
    if name.startswith("yumu-worker-"):
        parts = name[len("yumu-worker-"):].split("-")
        if len(parts) >= 2:
            try:
                job_id, token = UUID(parts[0]), UUID(parts[1])
            except ValueError:
                job_id = token = None
            if job_id is not None:
                job = database.get(VideoJob, job_id)
                return (
                    job is None or job.status != "generating" or job.lease_token != token
                    or job.lease_expires_at is None or job.lease_expires_at <= now
                    or job.created_at + JOB_LIFETIME <= now
                )
    elif name.startswith("yumu-export-"):
        export_id = _uuid_prefix(name, "yumu-export-")
        if export_id is not None:
            export = database.get(VideoExport, export_id)
            return (
                export is None or export.status != "running" or export.lease_token is None
                or export.lease_expires_at is None or export.lease_expires_at <= now
            )
    elif name.startswith("yumu-asset-"):
        asset_id = _uuid_prefix(name, "yumu-asset-")
        if asset_id is not None:
            asset = database.get(Asset, asset_id)
            return (
                asset is None or asset.status != "checking" or asset.validation_lease_token is None
                or asset.validation_lease_expires_at is None or asset.validation_lease_expires_at <= now
            )
    # 聊天代理等没有持久任务编号的目录只在超过原任务最长存活期后清理。
    modified = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
    return modified <= now - JOB_LIFETIME


def _uuid_prefix(name: str, prefix: str) -> UUID | None:
    parts = name[len(prefix):].split("-")
    if not parts or len(parts[0]) != 32:
        return None
    try:
        return UUID(parts[0])
    except ValueError:
        return None
