import logging
import os
import signal
import traceback
from datetime import timedelta
from threading import Event, Thread

import httpx
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.billing.savorheart import sync_prices
from app.config import Settings
from app.database.session import create_database_engine
from app.jobs import heavy
from app.jobs.assets import run_asset_validations
from app.jobs.canvas import recover, run_canvas
from app.jobs.director import run_director_tasks
from app.jobs.director_proxy import run_idle_proxies
from app.jobs.exports import run_exports
from app.jobs.generate import GenerationServices, process_generation
from app.jobs.local_temp import cleanup_local_temp
from app.jobs.queue import JobLease, LeaseLost, claim_job, close_overdue_job, fail_job, renew_lease, retry_job
from app.jobs.settings import WorkerSettings
from app.providers.glm import DirectorContentFiltered, DirectorRejected
from app.storage.oss import get_oss_storage

logger = logging.getLogger(__name__)


def _heartbeat(engine: Engine, lease: JobLease, settings: WorkerSettings, done: Event) -> None:
    while not done.wait(settings.heartbeat_seconds):
        try:
            with Session(engine) as database:
                renew_lease(database, lease, timedelta(seconds=settings.lease_seconds))
        except LeaseLost:
            return
        except SQLAlchemyError:
            logger.warning("任务 %s 心跳写入失败。", lease.job_id)


def _run_claimed_job(engine: Engine, lease: JobLease, services: GenerationServices) -> None:
    with Session(engine) as database:
        done = Event()
        heartbeat = Thread(target=_heartbeat, args=(engine, lease, services.settings, done), daemon=True)
        heartbeat.start()
        try:
            _run_step(database, lease, services)
        except LeaseLost:
            logger.info("任务 %s 租约已失效，放弃本次写入。", lease.job_id)
        except heavy.HeavySlotLost:
            logger.info("任务 %s 本机处理名额连接已失效，放弃本次结果。", lease.job_id)
        except SQLAlchemyError as error:
            logger.error("任务 %s 数据库操作失败，异常类型 %s。", lease.job_id, type(error).__name__)
        except Exception as error:
            logger.error("任务 %s 调度异常，类型 %s。", lease.job_id, type(error).__name__)
        finally:
            done.set()
            heartbeat.join()


def _schedule_jobs(engine: Engine, services: GenerationServices, stopped: Event) -> None:
    threads: set[Thread] = set()
    try:
        while not stopped.is_set():
            threads = {thread for thread in threads if thread.is_alive()}
            try:
                with Session(engine) as database:
                    closed = close_overdue_job(database)
                    lease = claim_job(database, timedelta(seconds=services.settings.lease_seconds))
                if lease is not None:
                    thread = Thread(
                        target=_run_claimed_job, args=(engine, lease, services),
                        name=f"video-{lease.job_id.hex[:8]}", daemon=False,
                    )
                    threads.add(thread)
                    thread.start()
                    continue
                if closed:
                    continue
            except SQLAlchemyError as error:
                logger.error("任务数据库操作失败，异常类型 %s。", type(error).__name__)
            stopped.wait(services.settings.poll_seconds)
    finally:
        for thread in threads:
            thread.join()


def _run_canvas(engine: Engine, services: GenerationServices, stopped: Event) -> None:
    while not stopped.is_set():
        try:
            if run_canvas(engine, services):
                continue
            recover(engine)
        except SQLAlchemyError as error:
            logger.error("画布任务数据库操作失败，异常类型 %s。", type(error).__name__)
        except Exception as error:
            logger.error("画布任务调度异常，类型 %s。", type(error).__name__)
        stopped.wait(services.settings.poll_seconds)


def _run_step(database: Session, lease: JobLease, services: GenerationServices) -> None:
    try:
        process_generation(database, lease, services)
    except LeaseLost:
        raise
    except heavy.HeavySlotLost:
        raise
    except DirectorContentFiltered:
        fail_job(database, lease, message="内容审核未通过，已全额解冻。")
    except DirectorRejected as error:
        fail_job(database, lease, message=f"{error} 已全额解冻。")
    except SQLAlchemyError:
        # 提交回执丢失时由下一个租约重读已提交的记录。
        raise
    except Exception as error:
        # 记录抛错位置，不记录可能包含签名地址、素材或密钥的异常正文。
        frame = traceback.extract_tb(error.__traceback__)[-1]
        logger.error("任务 %s 处理失败，%s，%s:%s。", lease.job_id, type(error).__name__, frame.name, frame.lineno)
        retry_job(
            database, lease, delay=timedelta(seconds=services.settings.poll_seconds),
            max_attempts=services.settings.step_attempts, message="视频处理失败，已全额解冻。",
        )


def _member_reminders(engine: Engine, stopped: Event, settings: WorkerSettings):
    from app.billing.memberships import reminders
    while not stopped.is_set():
        try:
            with Session(engine) as database, database.begin():
                reminders(database)
        except SQLAlchemyError:
            logger.warning("会员提醒写入失败。")
        stopped.wait(settings.poll_seconds)


def _daily_prices(engine: Engine, stopped: Event) -> None:
    while not stopped.is_set():
        try:
            with Session(engine) as database:
                sync_prices(database, daily=True)
                database.commit()
        except Exception as error:
            logger.warning("赏心价格同步失败，15 分钟后重试，异常类型 %s。", type(error).__name__)
        stopped.wait(900)


def main() -> None:
    logging.basicConfig(level=logging.WARNING)
    settings = WorkerSettings()
    storage = get_oss_storage() if os.getenv("YUMU_OSS_BUCKET") else None
    engine = create_database_engine(Settings())
    gate = heavy.HeavyGate(engine)
    heavy.configure_gate(gate)
    recover(engine)
    try:
        cleanup_local_temp(engine)
    except SQLAlchemyError:
        logger.warning("启动时核对本地临时目录失败，保留目录待下次清理。")
    stopped = Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    threads: list[Thread] = []
    try:
        with httpx.Client(timeout=settings.request_timeout_seconds) as client:
            services = GenerationServices(settings, storage, client)
            # 画布与视频步骤线程共用同一 HeavyGate；等待渠道结果时不占本机处理名额。
            threads = [
                Thread(target=_member_reminders, args=(engine, stopped, settings), name="membership"),
                Thread(target=_daily_prices, args=(engine, stopped), name="savorheart-prices"),
                Thread(target=_run_canvas, args=(engine, services, stopped), name="canvas"),
            ]
            if storage:
                threads.extend((
                    Thread(target=run_idle_proxies, args=(engine, storage, settings, stopped), name="director-proxy"),
                    Thread(target=run_director_tasks, args=(engine, storage, settings, stopped), name="director"),
                    Thread(target=run_asset_validations, args=(engine, storage, settings, stopped), name="assets"),
                    Thread(target=run_exports, args=(engine, storage, settings, stopped), name="exports"),
                ))
            for thread in threads:
                thread.start()
            try:
                if storage:
                    _schedule_jobs(engine, services, stopped)
                else:
                    while not stopped.is_set():
                        stopped.wait(settings.poll_seconds)
            finally:
                stopped.set()
                for thread in threads:
                    if thread.is_alive():
                        thread.join()
    finally:
        stopped.set()
        heavy.configure_gate(None)
        engine.dispose()


if __name__ == "__main__":
    main()
