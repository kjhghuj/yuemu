import subprocess
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import DEVELOPMENT
from app.billing.wallets import lock_wallet, record_movement
from app.database.models import Order, Quote, VideoJob, VideoOutput
from app.jobs import heavy
from app.jobs.queue import JobLease, clear_lease, lock_leased_job
from app.media.delivery import validate_delivery
from app.media.intake import MOV_INPUT, MediaValidationError
from app.storage.oss import OssStorage

OUTPUT_RETENTION = timedelta(days=30)


def publish_delivery(database: Session, lease: JobLease, storage: OssStorage, path: Path) -> UUID:
    with database.begin():
        job, _ = lock_leased_job(database, lease)
        if job.stage != "compositing":
            raise ValueError("视频任务尚未进入合片步骤。")
        order = database.get(Order, job.order_id)
        quote = database.get(Quote, order.quote_id)
        duration, ratio, resolution = quote.duration_ms, quote.ratio, quote.resolution

    with heavy.slot(heavy.PRIORITY_PAID):
        info = validate_delivery(path, duration_ms=duration, ratio=ratio, resolution=resolution)
        output = VideoOutput(id=uuid4(), job_id=lease.job_id, duration_ms=info.duration_ms, review="approved")
        with TemporaryDirectory(prefix="yumu-cover-") as temporary:
            cover = Path(temporary) / "cover.jpg"
            _make_cover(path, cover, info.video_index)
            storage.store_verified(output.video_key, path, "video/mp4")
            storage.store_verified(output.cover_key, cover, "image/jpeg")

    with database.begin():
        job, _ = lock_leased_job(database, lease)
        order = database.get(Order, job.order_id)
        if order.status != "frozen":
            raise RuntimeError("任务对应的订单已结束。")
        quote = database.get(Quote, order.quote_id)
        wallet = lock_wallet(database, order.owner_id)
        _, now = lock_leased_job(database, lease)
        if not DEVELOPMENT:
            wallet.frozen_fen -= quote.total_fen
            record_movement(
                database, wallet, kind="consume", amount=quote.total_fen, now=now, note="成片已交付", order_id=order.id,
            )
        output.created_at, output.expires_at = now, now + OUTPUT_RETENTION
        database.add(output)
        output_id = output.id
        order.status = "settled"
        order.finished_at = now
        from app.database.messages import notify
        notify(database, order.owner_id, f"ready:{job.id}", "作品", "视频生成完成",
               f"任务 {job.id} 已交付，请在历史作品中查看。", "/history")
        job.status = "completed"
        job.progress = 100
        job.stage = None
        job.current_segment = None
        job.message = "生成完成。"
        clear_lease(job)
    return output_id


def output_details():
    return (
        select(VideoOutput, VideoJob, Quote).join(VideoJob, VideoJob.id == VideoOutput.job_id)
        .join(Order, Order.id == VideoJob.order_id).join(Quote, Quote.id == Order.quote_id)
    )


def _make_cover(source: Path, target: Path, video_index: int) -> None:
    try:
        heavy.run(
            [
                "ffmpeg", "-nostdin", "-v", "error", "-xerror", *MOV_INPUT, "-i", str(source.resolve(strict=True)),
                "-map", f"0:{video_index}", "-frames:v", "1", "-f", "image2", "-update", "1", str(target),
            ],
            capture_output=True,
            check=True,
        )
        with Image.open(target, formats=("JPEG",)) as image:
            image.load()
    except (OSError, subprocess.CalledProcessError) as error:
        raise MediaValidationError("无法生成可读取的成片封面。") from error
