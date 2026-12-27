"""本机重型处理名额：进程内优先级队列 + PostgreSQL 会话级咨询锁。

只在本地下载、解码、转码、分析、合成和封面阶段进入，等待模型 HTTP
或持有数据库事务时不得进入。真正互斥由独立连接上的会话级咨询锁保证。
"""
from __future__ import annotations

import logging
import subprocess
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import psycopg
from sqlalchemy.engine import Engine

logger = logging.getLogger(__name__)

PRIORITY_PAID = 0
PRIORITY_EXPORT = 1
PRIORITY_IDLE = 2
# 独立于 queue.SCHEDULER_LOCK (0x79756D75，事务锁) 的 64 位键。
# 不导入 queue，避免 media -> jobs.queue -> providers -> media 的循环依赖。
HEAVY_LOCK = 0x79756D7548454156
_MONITOR_SECONDS = 1.0
_LOCK_RETRY_SECONDS = 0.2

_local = threading.local()
_gate: HeavyGate | None = None


class HeavyBusy(RuntimeError):
    """空闲任务只尝试立即取得名额，不阻塞排队。"""


class HeavySlotLost(RuntimeError):
    """重型名额的协调连接丢失或所有权失效。调用方应按任务租约恢复。"""


@dataclass(frozen=True, slots=True)
class _Ticket:
    priority: int
    seq: int


class _RegisteredProcess:
    """将 Popen 的生命周期绑定到当前 permit；结束后自动注销。"""

    def __init__(self, permit: HeavyPermit, process: subprocess.Popen):
        self._permit = permit
        self._process = process

    def __getattr__(self, name: str):
        return getattr(self._process, name)

    def _forget(self) -> None:
        self._permit._forget(self._process)

    def __enter__(self):
        self._process.__enter__()
        return self

    def __exit__(self, exc_type, exc, traceback):
        try:
            result = self._process.__exit__(exc_type, exc, traceback)
        finally:
            if self._process.poll() is not None:
                self._forget()
        self._permit._raise_if_lost()
        return result

    def wait(self, *args, **kwargs):
        try:
            code = self._process.wait(*args, **kwargs)
        finally:
            if self._process.poll() is not None:
                self._forget()
        self._permit._raise_if_lost()
        return code

    def communicate(self, *args, **kwargs):
        try:
            result = self._process.communicate(*args, **kwargs)
        finally:
            if self._process.poll() is not None:
                self._forget()
        self._permit._raise_if_lost()
        return result


class HeavyPermit:
    """一次 heavy.slot() 的许可证；只在领取它的线程内有效。"""

    def __init__(self, gate: HeavyGate, ticket: _Ticket):
        self.gate = gate
        self.priority = ticket.priority
        self.seq = ticket.seq
        self.lost = threading.Event()
        self._lost_reason: str | None = None
        self._conn = None
        self._conn_lock = threading.Lock()
        self._backend_pid: int | None = None
        self._children: set[subprocess.Popen] = set()
        self._children_lock = threading.Lock()
        self._stop = threading.Event()
        self._monitor: threading.Thread | None = None

    @property
    def connection(self):
        return self._conn

    @property
    def backend_pid(self) -> int | None:
        return self._backend_pid

    def _error(self) -> HeavySlotLost:
        return HeavySlotLost(self._lost_reason or "重型处理名额连接已丢失。")

    def _raise_if_lost(self) -> None:
        if self.lost.is_set():
            raise self._error()

    def _mark_lost(self, reason: str) -> None:
        if not self.lost.is_set():
            self._lost_reason = reason
            self.lost.set()
        self._kill_children()

    def _kill_children(self) -> None:
        with self._children_lock:
            children = list(self._children)
        for process in children:
            try:
                if process.poll() is None:
                    process.kill()
            except Exception:
                logger.debug("终止重型子进程失败。", exc_info=True)

    def _forget(self, process: subprocess.Popen) -> None:
        with self._children_lock:
            self._children.discard(process)

    def _add_child(self, process: subprocess.Popen) -> None:
        with self._children_lock:
            if not self.lost.is_set():
                self._children.add(process)
                return
        try:
            process.kill()
        except Exception:
            logger.debug("终止重型子进程失败。", exc_info=True)
        raise self._error()

    def _connect(self):
        try:
            return psycopg.connect(**self.gate._connect_args, autocommit=True)
        except Exception as error:
            self._mark_lost("无法连接重型名额协调数据库。")
            raise self._error() from error

    def _acquire(self) -> bool:
        conn = self._connect()
        self._conn = conn
        self._backend_pid = conn.info.backend_pid
        try:
            while True:
                with self._conn_lock:
                    self._raise_if_lost()
                    with conn.cursor() as cursor:
                        cursor.execute("SELECT pg_try_advisory_lock(%s)", (HEAVY_LOCK,))
                        acquired = bool(cursor.fetchone()[0])
                # API 可能正占用数据库锁。等待期间到达的高优先级任务先行。
                with self.gate._cv:
                    if self.gate._waiters[0].priority < self.priority:
                        return False
                if acquired:
                    break
                if self.priority == PRIORITY_IDLE:
                    return False
                time.sleep(_LOCK_RETRY_SECONDS)
        except HeavySlotLost:
            raise
        except Exception as error:
            self._mark_lost("获取重型名额咨询锁失败。")
            raise self._error() from error

        monitor = threading.Thread(target=self._monitor_loop, name="heavy-slot-monitor", daemon=True)
        self._monitor = monitor
        monitor.start()
        return True

    def _monitor_loop(self) -> None:
        while not self._stop.wait(_MONITOR_SECONDS):
            try:
                with self._conn_lock:
                    if self._stop.is_set() or self.lost.is_set():
                        return
                    conn = self._conn
                    if conn is None or conn.closed:
                        raise ConnectionError("connection is closed")
                    with conn.cursor() as cursor:
                        cursor.execute("SELECT 1")
                        cursor.fetchone()
            except Exception:
                self._mark_lost("重型名额协调连接已断开。")
                return

    def check(self) -> None:
        """检查协调连接；失联立即抛出 HeavySlotLost。"""
        self._raise_if_lost()
        with self._conn_lock:
            self._raise_if_lost()
            conn = self._conn
            if conn is None or conn.closed:
                self._mark_lost("重型名额协调连接已关闭。")
                raise self._error()
            try:
                with conn.cursor() as cursor:
                    cursor.execute("SELECT 1")
                    cursor.fetchone()
            except Exception as error:
                self._mark_lost("重型名额协调连接已断开。")
                raise self._error() from error

    def popen(self, args, **kwargs):
        self._raise_if_lost()
        process = subprocess.Popen(args, **kwargs)
        try:
            self._add_child(process)
        except BaseException:
            try:
                if process.poll() is None:
                    process.kill()
            except Exception:
                logger.debug("终止重型子进程失败。", exc_info=True)
            raise
        return _RegisteredProcess(self, process)

    def run(self, args, **kwargs):
        """subprocess.run 的兼容入口；失联时抛 HeavySlotLost。"""
        self._raise_if_lost()
        capture_output = kwargs.pop("capture_output", False)
        if capture_output:
            if kwargs.get("stdout") is not None or kwargs.get("stderr") is not None:
                raise ValueError("stdout and stderr arguments may not be used with capture_output.")
            kwargs["stdout"] = subprocess.PIPE
            kwargs["stderr"] = subprocess.PIPE
        check = kwargs.pop("check", False)
        timeout = kwargs.pop("timeout", None)
        input_data = kwargs.pop("input", None)

        with self.popen(args, **kwargs) as process:
            try:
                stdout, stderr = process.communicate(input_data, timeout=timeout)
            except subprocess.TimeoutExpired:
                process.kill()
                stdout, stderr = process.communicate()
                self._raise_if_lost()
                raise
            except BaseException:
                process.kill()
                try:
                    process.communicate()
                except Exception:
                    pass
                raise
            returncode = process.poll()

        self._raise_if_lost()
        if check and returncode:
            raise subprocess.CalledProcessError(returncode, process.args, output=stdout, stderr=stderr)
        return subprocess.CompletedProcess(process.args, returncode, stdout, stderr)

    def _owns_lock(self) -> bool:
        conn = self._conn
        if conn is None or conn.closed:
            return False
        with conn.cursor() as cursor:
            cursor.execute(
                "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' "
                "AND pid = pg_backend_pid() AND granted AND objsubid = 1 "
                "AND classid::bigint = %s AND objid::bigint = %s)",
                (HEAVY_LOCK >> 32, HEAVY_LOCK & 0xFFFFFFFF),
            )
            return bool(cursor.fetchone()[0])

    def _join_monitor(self) -> None:
        monitor = self._monitor
        if monitor is not None and monitor is not threading.current_thread():
            monitor.join()
        self._monitor = None

    def _finish(self) -> None:
        self._raise_if_lost()
        self._stop.set()
        self._join_monitor()
        with self._conn_lock:
            self._raise_if_lost()
            conn = self._conn
            if conn is None or conn.closed:
                self._mark_lost("重型名额协调连接已关闭。")
                raise self._error()
            try:
                with conn.cursor() as cursor:
                    owned = self._owns_lock()
                    if owned:
                        cursor.execute("SELECT pg_advisory_unlock(%s)", (HEAVY_LOCK,))
                        owned = bool(cursor.fetchone()[0])
                if not owned:
                    raise RuntimeError("advisory lock ownership is gone")
            except Exception as error:
                self._mark_lost("重型名额连接或所有权校验失败。")
                raise self._error() from error
            finally:
                try:
                    conn.close()
                except Exception:
                    logger.debug("关闭重型名额连接失败。", exc_info=True)
                self._conn = None

    def _close(self) -> None:
        self._stop.set()
        self._join_monitor()
        with self._conn_lock:
            conn, self._conn = self._conn, None
            if conn is not None and not conn.closed:
                try:
                    conn.close()
                except Exception:
                    logger.debug("关闭重型名额连接失败。", exc_info=True)


class HeavyGate:
    """进程内按 (priority, seq) 排队，独立连接持有 PG 会话级咨询锁。"""

    def __init__(self, engine: Engine):
        self._connect_args = engine.url.translate_connect_args(username="user", database="dbname")
        self._cv = threading.Condition()
        self._waiters: list[_Ticket] = []
        self._owner: _Ticket | None = None
        self._seq = 0

    @contextmanager
    def slot(self, priority: int = PRIORITY_PAID) -> Iterator[HeavyPermit]:
        if getattr(_local, "depth", 0):
            raise RuntimeError("heavy.slot() 不能嵌套。")
        permit: HeavyPermit | None = None
        with self._cv:
            if priority == PRIORITY_IDLE and self._waiters:
                raise HeavyBusy()
            _local.depth = 1
            _local.permit = None
            self._seq += 1
            ticket = _Ticket(int(priority), self._seq)
            self._waiters.append(ticket)
            self._waiters.sort(key=lambda item: (item.priority, item.seq))
            self._cv.notify_all()
        try:
            while True:
                with self._cv:
                    if priority == PRIORITY_IDLE and self._waiters[0] is not ticket:
                        raise HeavyBusy()
                    while self._owner is not None or self._waiters[0] is not ticket:
                        self._cv.wait()
                    self._owner = ticket
                permit = HeavyPermit(self, ticket)
                if permit._acquire():
                    break
                if priority == PRIORITY_IDLE:
                    raise HeavyBusy()
                # 关闭连接也会释放刚取得的会话锁，保留原排队顺序。
                permit._close()
                with self._cv:
                    self._owner = None
                    self._cv.notify_all()
            _local.permit = permit
            try:
                yield permit
            except BaseException as error:
                if permit.lost.is_set() and not isinstance(error, HeavySlotLost):
                    raise permit._error() from error
                raise
            else:
                permit._finish()
        finally:
            if permit is not None:
                permit._close()
            with self._cv:
                if self._owner is ticket:
                    self._owner = None
                if ticket in self._waiters:
                    self._waiters.remove(ticket)
                self._cv.notify_all()
            _local.permit = None
            _local.depth = 0

    def check(self) -> None:
        permit = getattr(_local, "permit", None)
        if permit is not None:
            permit.check()

    def run(self, args, **kwargs):
        return _run_active(args, **kwargs)

    def popen(self, args, **kwargs):
        return _popen_active(args, **kwargs)


def configure_gate(engine: Engine | HeavyGate | None) -> HeavyGate | None:
    """配置进程级闸门；None 表示显式关闭，slot 退化为无锁透传。"""
    global _gate
    if engine is None:
        _gate = None
    elif isinstance(engine, HeavyGate):
        _gate = engine
    else:
        _gate = HeavyGate(engine)
    return _gate


@contextmanager
def slot(priority: int = PRIORITY_PAID) -> Iterator[HeavyPermit | None]:
    if _gate is not None:
        with _gate.slot(priority) as permit:
            yield permit
        return
    if getattr(_local, "depth", 0):
        raise RuntimeError("heavy.slot() 不能嵌套。")
    _local.depth = 1
    _local.permit = None
    try:
        yield None
    finally:
        _local.permit = None
        _local.depth = 0


def check() -> None:
    permit = getattr(_local, "permit", None)
    if permit is not None:
        permit.check()


def _run_active(args, **kwargs):
    permit = getattr(_local, "permit", None)
    if permit is not None:
        return permit.run(args, **kwargs)
    if _gate is None:
        return subprocess.run(args, **kwargs)
    raise RuntimeError("heavy.run() 必须在 heavy.slot() 内调用。")


def _popen_active(args, **kwargs):
    permit = getattr(_local, "permit", None)
    if permit is not None:
        return permit.popen(args, **kwargs)
    if _gate is None:
        return subprocess.Popen(args, **kwargs)
    raise RuntimeError("heavy.popen() 必须在 heavy.slot() 内调用。")


def run(args, **kwargs):
    return _run_active(args, **kwargs)


def popen(args, **kwargs):
    return _popen_active(args, **kwargs)
