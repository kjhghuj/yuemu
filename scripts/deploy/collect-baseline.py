#!/usr/bin/env python3
"""只读采集 2C/4G 单机基线的 JSONL 指标。

只输出白名单内的主机、容器、媒体子进程、PostgreSQL 和磁盘指标；
不读取环境变量文件内容，不输出密钥、素材、签名链接、SQL 文本、
完整命令行、日志正文或数据库业务内容。
"""

import argparse
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_COMPOSE = ROOT / "backend" / "compose.production.yaml"
DEFAULT_ENV = ROOT / "backend" / ".env.production"
SERVICES = ("db", "api", "web", "worker")
SCHEMA = 1

INSPECT_TEMPLATE = (
    '{{.Id}}|{{index .Config.Labels "com.docker.compose.service"}}|'
    "{{.Config.Image}}|{{.Image}}|{{.RestartCount}}|{{.SizeRw}}|{{.LogPath}}|{{json .State}}"
)

# 只读事务；只选聚合值、状态和有限数量的任务编号，不选任何任务 JSONB/提示词/文本。
DB_SQL = """
BEGIN READ ONLY;
SET LOCAL statement_timeout = 5000;
SELECT json_build_object(
  'server_version_num', current_setting('server_version_num')::int,
  'database_size_bytes', pg_database_size(current_database()),
  'connections', coalesce((
    SELECT json_object_agg(state, total)
    FROM (
      SELECT coalesce(state, 'unknown') AS state, count(*) AS total
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
      GROUP BY 1
    ) s
  ), '{}'::json),
  'waiting_lock_queries', (
    SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
      AND wait_event_type = 'Lock'
  ),
  'longest_transaction_ms', coalesce((
    SELECT max(floor(extract(epoch FROM (clock_timestamp() - xact_start)) * 1000)::bigint)
    FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
  ), 0),
  'longest_query_ms', coalesce((
    SELECT max(floor(extract(epoch FROM (clock_timestamp() - query_start)) * 1000)::bigint)
    FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
      AND state = 'active' AND query_start IS NOT NULL
  ), 0),
  'database', coalesce((
    SELECT json_build_object(
      'xact_commit', xact_commit, 'xact_rollback', xact_rollback,
      'blks_read', blks_read, 'blks_hit', blks_hit,
      'tup_returned', tup_returned, 'tup_fetched', tup_fetched,
      'tup_inserted', tup_inserted, 'tup_updated', tup_updated,
      'tup_deleted', tup_deleted, 'conflicts', conflicts,
      'temp_files', temp_files, 'temp_bytes', temp_bytes,
      'deadlocks', deadlocks, 'blk_read_time', blk_read_time,
      'blk_write_time', blk_write_time
    )
    FROM pg_stat_database WHERE datname = current_database()
  ), '{}'::json),
  'checkpointer', coalesce((SELECT to_jsonb(c) FROM pg_stat_checkpointer c), '{}'::jsonb),
  'wal', coalesce((SELECT to_jsonb(w) FROM pg_stat_wal w), '{}'::jsonb),
  'jobs_open_total', (
    SELECT count(*) FROM video_jobs WHERE status IN ('queued', 'generating', 'review')
  ),
  'jobs_open', coalesce((
    SELECT json_agg(row_to_json(j) ORDER BY j.created_at)
    FROM (
      SELECT id::text AS id, status, stage, current_segment, total_segments, progress,
        created_at,
        greatest(0, floor(extract(epoch FROM (clock_timestamp() - created_at)) * 1000))::bigint AS age_ms,
        CASE WHEN lease_expires_at IS NULL THEN NULL
             ELSE floor(extract(epoch FROM (lease_expires_at - clock_timestamp())) * 1000)::bigint
        END AS lease_remaining_ms,
        step_failures
      FROM video_jobs
      WHERE status IN ('queued', 'generating', 'review')
      ORDER BY created_at
      LIMIT 20
    ) j
  ), '[]'::json),
  'director_tasks_open_total', (
    SELECT count(*) FROM director_tasks WHERE status IN ('queued', 'running', 'review')
  ),
  'director_tasks_open', coalesce((
    SELECT json_agg(row_to_json(t) ORDER BY t.created_at)
    FROM (
      SELECT id::text AS id, status, stage, created_at,
        greatest(0, floor(extract(epoch FROM (clock_timestamp() - created_at)) * 1000))::bigint AS age_ms,
        CASE WHEN lease_expires_at IS NULL THEN NULL
             ELSE floor(extract(epoch FROM (lease_expires_at - clock_timestamp())) * 1000)::bigint
        END AS lease_remaining_ms
      FROM director_tasks
      WHERE status IN ('queued', 'running', 'review')
      ORDER BY created_at
      LIMIT 20
    ) t
  ), '[]'::json)
);
COMMIT;
"""

WAL_SQL = """
BEGIN READ ONLY;
SET LOCAL statement_timeout = 5000;
SELECT coalesce(sum(size), 0)::bigint FROM pg_ls_waldir();
COMMIT;
"""

SIZE_UNITS = {
    "b": 1,
    "kb": 1_000,
    "mb": 1_000_000,
    "gb": 1_000_000_000,
    "tb": 1_000_000_000_000,
    "kib": 1_024,
    "mib": 1_024**2,
    "gib": 1_024**3,
    "tib": 1_024**4,
}


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def parse_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def parse_percent(value):
    try:
        return round(float(str(value).strip().rstrip("%")), 3)
    except (TypeError, ValueError):
        return None


def parse_docker_size(value):
    if not value:
        return None
    match = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)", str(value))
    if not match:
        return None
    factor = SIZE_UNITS.get(match.group(2).lower())
    if factor is None:
        return None
    return int(round(float(match.group(1)) * factor))


def parse_docker_pair(value):
    if not value or "/" not in str(value):
        return None, None
    first, second = str(value).split("/", 1)
    return parse_docker_size(first), parse_docker_size(second)


def read_meminfo():
    text = read_text("/proc/meminfo")
    if not text:
        return {}
    wanted = {
        "MemTotal": "mem_total_bytes",
        "MemAvailable": "mem_available_bytes",
        "MemFree": "mem_free_bytes",
        "Cached": "cached_bytes",
        "SReclaimable": "sreclaimable_bytes",
        "Shmem": "shmem_bytes",
        "SwapTotal": "swap_total_bytes",
        "SwapFree": "swap_free_bytes",
        "Dirty": "dirty_bytes",
        "Writeback": "writeback_bytes",
    }
    result = {}
    for line in text.splitlines():
        name, separator, rest = line.partition(":")
        key = wanted.get(name)
        if not separator or key is None:
            continue
        value = parse_int(rest.strip().split()[0])
        if value is not None:
            # 上述字段的单位均为 kB（KiB）。
            result[key] = value * 1024
    return result


def read_cpu_model():
    text = read_text("/proc/cpuinfo")
    if not text:
        return None
    for line in text.splitlines():
        if line.lower().startswith("model name"):
            return line.split(":", 1)[-1].strip() or None
    return None


def read_pressure():
    result = {}
    for resource in ("cpu", "memory", "io"):
        path = Path("/proc/pressure") / resource
        text = read_text(path)
        if not text:
            continue
        entries = {}
        for line in text.splitlines():
            pieces = line.split()
            if len(pieces) < 2:
                continue
            values = {}
            for item in pieces[1:]:
                key, separator, raw = item.partition("=")
                if not separator:
                    continue
                number = parse_int(raw)
                if number is None:
                    try:
                        number = round(float(raw), 3)
                    except ValueError:
                        continue
                values[key] = number
            entries[pieces[0]] = values
        if entries:
            result[resource] = entries
    return result


def read_vmstat():
    text = read_text("/proc/vmstat")
    if not text:
        return {}
    wanted = {
        "pswpin", "pswpout", "pgmajfault", "oom_kill",
        "pgscan_direct", "pgsteal_direct",
    }
    result = {}
    for line in text.splitlines():
        key, separator, value = line.partition(" ")
        if separator and key in wanted:
            number = parse_int(value)
            if number is not None:
                result[key] = number
    return result


def read_swaps():
    text = read_text("/proc/swaps")
    if not text:
        return {"count": 0, "total_bytes": 0, "used_bytes": 0}
    count = total_kib = used_kib = 0
    for line in text.splitlines()[1:]:
        pieces = line.split()
        if len(pieces) < 4:
            continue
        size, used = parse_int(pieces[2]), parse_int(pieces[3])
        if size is None or used is None:
            continue
        count += 1
        total_kib += size
        used_kib += used
    return {"count": count, "total_bytes": total_kib * 1024, "used_bytes": used_kib * 1024}


class Collector:
    def __init__(self, compose_file, env_file, db_user="yumu", db_name="yumu"):
        self.compose_prefix = [
            "docker", "compose",
            "-f", str(compose_file),
            "--env-file", str(env_file),
            "--profile", "web",
            "--profile", "worker",
        ]
        self.db_user = db_user
        self.db_name = db_name
        self.docker_root = None
        self.previous_cpu = None
        self.postgres_mount_path = None
        self.warned = set()
        self.had_errors = False
        self.clock_ticks = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100

    def run(self, argv, *, input_text=None, timeout=20):
        try:
            return subprocess.run(
                argv, input=input_text, capture_output=True, text=True,
                timeout=timeout, check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None

    def compose(self, *args, **kwargs):
        return self.run([*self.compose_prefix, *args], **kwargs)

    def warn(self, errors, name):
        errors.append(name)
        self.had_errors = True
        if name not in self.warned:
            self.warned.add(name)
            print(f"[collect-baseline] 暂不可用的指标：{name}", file=sys.stderr)

    def header(self, label, interval, duration):
        info = {}
        completed = self.run([
            "docker", "info", "--format",
            "{{.Driver}}|{{.DockerRootDir}}|{{.NCPU}}|{{.MemTotal}}|"
            "{{.ServerVersion}}|{{.OSType}}|{{.Architecture}}",
        ], timeout=15)
        if completed is not None and completed.returncode == 0:
            fields = completed.stdout.strip().split("|")
            if len(fields) == 7:
                info = {
                    "driver": fields[0],
                    "docker_root_dir": fields[1],
                    "ncpu": parse_int(fields[2]),
                    "mem_total_bytes": parse_int(fields[3]),
                    "server_version": fields[4],
                    "ostype": fields[5],
                    "architecture": fields[6],
                }
                self.docker_root = info["docker_root_dir"]
        version = self.run(["docker", "version", "--format", "{{.Server.Version}}"], timeout=15)
        if version is not None and version.returncode == 0:
            info["server_version"] = version.stdout.strip()
        compose_version = self.compose("version", "--short", timeout=15)
        if compose_version is not None and compose_version.returncode == 0:
            info["compose_version"] = compose_version.stdout.strip()
        memory = read_meminfo()
        host = {
            "system": platform.system(),
            "kernel_release": platform.release(),
            "machine": platform.machine(),
            "logical_cpus": os.cpu_count(),
            "cpu_model": read_cpu_model(),
            "mem_total_bytes": memory.get("mem_total_bytes"),
            "swap_total_bytes": memory.get("swap_total_bytes"),
        }
        return {
            "record": "header",
            "schema": SCHEMA,
            "collected_at": utc_now(),
            "label": label,
            "interval_seconds": interval,
            "duration_seconds": duration if duration > 0 else None,
            "host": host,
            "docker": info,
            "read_only": True,
        }

    def host_metrics(self, errors):
        loadavg = None
        try:
            loadavg = [round(value, 3) for value in os.getloadavg()]
        except (OSError, AttributeError):
            pass

        cpu = {}
        cpu_read = False
        text = read_text("/proc/stat")
        if text:
            lines = text.splitlines()
            first = lines[0].split() if lines else []
            if first and first[0] == "cpu":
                try:
                    values = [int(value) for value in first[1:11]]
                    if len(values) >= 8:
                        idle, iowait, steal = values[3], values[4], values[7]
                        total = sum(values[:8])
                        idle_all = idle + iowait
                        cpu_read = True
                        previous = self.previous_cpu
                        self.previous_cpu = (total, idle_all, iowait, steal)
                        if previous is not None:
                            delta_total = total - previous[0]
                            if delta_total > 0:
                                cpu = {
                                    "utilization_pct": round(100 * (delta_total - (idle_all - previous[1])) / delta_total, 3),
                                    "iowait_pct": round(100 * (iowait - previous[2]) / delta_total, 3),
                                    "steal_pct": round(100 * (steal - previous[3]) / delta_total, 3),
                                }
                except ValueError:
                    pass
        if not cpu:
            cpu = {"utilization_pct": None, "iowait_pct": None, "steal_pct": None}

        memory = read_meminfo()
        if not memory:
            self.warn(errors, "host_memory")
        if not cpu_read:
            self.warn(errors, "host_cpu")

        return {
            "loadavg": loadavg,
            "cpu": cpu,
            "memory": memory,
            "swap": read_swaps(),
            "psi": read_pressure(),
            "vmstat": read_vmstat(),
        }

    def containers(self, errors):
        result = {name: None for name in SERVICES}
        completed = self.compose("ps", "--all", "-q", timeout=20)
        if completed is None or completed.returncode != 0:
            self.warn(errors, "compose_ps")
            return result, {}
        ids = [line.strip() for line in completed.stdout.splitlines() if line.strip()]
        if not ids:
            self.warn(errors, "compose_containers_missing")
            return result, {}

        id_to_service = {}
        for container_id in ids:
            inspect = self.run(
                ["docker", "inspect", "--size", "--type", "container", "--format", INSPECT_TEMPLATE, container_id],
                timeout=20,
            )
            if inspect is None or inspect.returncode != 0:
                self.warn(errors, "container_inspect")
                continue
            parts = inspect.stdout.rstrip("\n").split("|", 7)
            if len(parts) != 8:
                self.warn(errors, "container_inspect")
                continue
            (full_id, service, image_ref, image_id, restart_count,
             size_rw, log_path, state_json) = parts
            try:
                state = json.loads(state_json)
            except ValueError:
                self.warn(errors, "container_inspect")
                continue
            if service not in result:
                continue
            health_info = state.get("Health")
            health = health_info.get("Status", "none") if isinstance(health_info, dict) else "none"
            state_status = state.get("Status")
            log_bytes = None
            if log_path:
                try:
                    log_bytes = Path(log_path).stat().st_size
                except OSError:
                    pass
            result[service] = {
                "container_id": full_id,
                "state": state_status,
                "health": health,
                "image_ref": image_ref,
                "image_id": image_id,
                "restart_count": parse_int(restart_count),
                "oom_killed": bool(state.get("OOMKilled")),
                "writable_layer_bytes": parse_int(size_rw),
                "log_bytes": log_bytes,
                "started_at": state.get("StartedAt"),
                "running": state_status == "running",
            }
            id_to_service[full_id] = service
        return result, id_to_service

    def add_stats(self, containers, errors):
        id_to_service = {}
        running_ids = []
        for service, info in containers.items():
            if not info or not info.get("running"):
                continue
            container_id = info["container_id"]
            id_to_service[container_id] = service
            running_ids.append(container_id)
        if not running_ids:
            return
        completed = self.run(
            ["docker", "stats", "--no-stream", "--format", "{{json .}}", *running_ids],
            timeout=30,
        )
        if completed is None or completed.returncode != 0:
            self.warn(errors, "docker_stats")
            return
        found = set()
        for line in completed.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except ValueError:
                self.warn(errors, "docker_stats")
                continue
            container_id = item.get("Container", "")
            service = id_to_service.get(container_id)
            if service is None:
                short_id = item.get("ID", "")
                matches = [
                    name for cid, name in id_to_service.items()
                    if short_id and (cid.startswith(short_id) or short_id.startswith(cid[:12]))
                ]
                if len(matches) == 1:
                    service = matches[0]
            if service is None or containers[service] is None:
                continue
            found.add(service)
            info = containers[service]
            memory_used, memory_limit = parse_docker_pair(item.get("MemUsage"))
            net_rx, net_tx = parse_docker_pair(item.get("NetIO"))
            block_read, block_write = parse_docker_pair(item.get("BlockIO"))
            info.update({
                "cpu_percent": parse_percent(item.get("CPUPerc")),
                "memory_usage_bytes": memory_used,
                "memory_limit_bytes": memory_limit,
                "memory_percent": parse_percent(item.get("MemPerc")),
                "pids": parse_int(item.get("PIDs")),
                "network_rx_bytes": net_rx,
                "network_tx_bytes": net_tx,
                "block_read_bytes": block_read,
                "block_write_bytes": block_write,
                "stats_available": True,
            })
        for service, info in containers.items():
            if info and info.get("running") and service not in found:
                info["stats_available"] = False
                self.warn(errors, "docker_stats")

    def media_processes(self, id_to_service, errors):
        if platform.system() != "Linux":
            self.warn(errors, "proc_unavailable")
            return []
        try:
            entries = list(Path("/proc").iterdir())
        except OSError:
            self.warn(errors, "proc_unavailable")
            return []
        uptime_text = read_text("/proc/uptime")
        uptime = None
        if uptime_text:
            try:
                uptime = float(uptime_text.split()[0])
            except (ValueError, IndexError):
                pass
        result = []
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                program = read_text(entry / "comm")
                if program is None or program.strip() not in ("ffmpeg", "ffprobe"):
                    continue
                cgroup = read_text(entry / "cgroup") or ""
                service = next(
                    (name for cid, name in id_to_service.items() if cid and cid in cgroup),
                    None,
                )
                if service is None:
                    continue
                status_text = read_text(entry / "status") or ""
                fields = {}
                for line in status_text.splitlines():
                    key, separator, value = line.partition(":")
                    if separator:
                        fields[key.strip()] = value.strip()
                stat_text = read_text(entry / "stat")
                if stat_text is None:
                    continue
                after_comm = stat_text.rsplit(") ", 1)[-1].split()
                if len(after_comm) < 20:
                    continue
                ppid = parse_int(after_comm[1])
                utime = parse_int(after_comm[11]) or 0
                stime = parse_int(after_comm[12]) or 0
                start_ticks = parse_int(after_comm[19])
                result.append({
                    "service": service,
                    "pid": int(entry.name),
                    "ppid": ppid,
                    "program": program.strip(),
                    "state": after_comm[0],
                    "rss_bytes": self._status_kib(fields.get("VmRSS")),
                    "peak_rss_bytes": self._status_kib(fields.get("VmHWM")),
                    "threads": parse_int(fields.get("Threads")),
                    "cpu_seconds_total": round((utime + stime) / self.clock_ticks, 3),
                    "age_seconds": round(max(0.0, uptime - start_ticks / self.clock_ticks), 3)
                    if uptime is not None and start_ticks is not None else None,
                })
            except (OSError, ValueError, IndexError):
                continue
        result.sort(key=lambda item: (item["service"], item["pid"]))
        return result

    @staticmethod
    def _status_kib(value):
        if not value:
            return None
        parts = value.split()
        if not parts:
            return None
        number = parse_int(parts[0])
        return number * 1024 if number is not None else None

    def psql(self, sql, timeout=15):
        command = [
            *self.compose_prefix, "exec", "-T", "db", "psql",
            "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
            "-U", self.db_user, "-d", self.db_name,
        ]
        return self.run(command, input_text=sql, timeout=timeout)

    def database(self, errors):
        completed = self.psql(DB_SQL)
        if completed is None or completed.returncode != 0:
            self.warn(errors, "database_query")
            return {"available": False}
        payload = None
        for line in completed.stdout.splitlines():
            stripped = line.strip()
            if stripped.startswith("{"):
                try:
                    payload = json.loads(stripped)
                    break
                except ValueError:
                    continue
        if not isinstance(payload, dict):
            self.warn(errors, "database_query")
            return {"available": False}
        payload["available"] = True
        wal = self.psql(WAL_SQL)
        if wal is not None and wal.returncode == 0:
            for line in reversed(wal.stdout.splitlines()):
                stripped = line.strip()
                if stripped.isdigit():
                    payload["wal_bytes"] = int(stripped)
                    break
        if "wal_bytes" not in payload:
            payload["wal_bytes"] = None
            self.warn(errors, "database_wal")
        return payload

    def filesystem(self, path):
        try:
            stat = os.statvfs(path)
        except (OSError, AttributeError):
            return None
        return {
            "path": path,
            "total_bytes": stat.f_blocks * stat.f_frsize,
            "free_bytes": stat.f_bfree * stat.f_frsize,
            "available_bytes": stat.f_bavail * stat.f_frsize,
            "inode_total": stat.f_files,
            "inode_free": stat.f_ffree,
            "inode_available": stat.f_favail,
        }

    def docker_system_df(self, errors):
        completed = self.run(
            ["docker", "system", "df", "--format", "{{json .}}"],
            timeout=20,
        )
        if completed is None or completed.returncode != 0:
            self.warn(errors, "docker_system_df")
            return []
        result = []
        for line in completed.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                self.warn(errors, "docker_system_df")
                continue
            result.append({
                "type": row.get("Type"),
                "total_count": parse_int(row.get("TotalCount")),
                "active_count": parse_int(row.get("Active")),
                "size_bytes": parse_docker_size(row.get("Size")),
                "reclaimable_bytes": parse_docker_size(row.get("Reclaimable")),
            })
        return result

    def postgres_mountpoint(self, containers):
        if self.postgres_mount_path is not None:
            return self.postgres_mount_path
        info = containers.get("db")
        if not info:
            return None
        completed = self.run([
            "docker", "inspect", "--format",
            '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Mountpoint}}{{end}}{{end}}',
            info["container_id"],
        ], timeout=10)
        if completed is not None and completed.returncode == 0 and completed.stdout.strip():
            self.postgres_mount_path = completed.stdout.strip()
        return self.postgres_mount_path

    def disk(self, containers, errors):
        filesystems = {}
        for name, path in (
            ("root", "/"),
            ("docker_root", self.docker_root),
            ("postgres_data", self.postgres_mountpoint(containers)),
        ):
            if not path:
                continue
            usage = self.filesystem(path)
            if usage is not None:
                filesystems[name] = usage
        writable = [info["writable_layer_bytes"] for info in containers.values()
                    if info and info.get("writable_layer_bytes") is not None]
        logs = [info["log_bytes"] for info in containers.values()
                if info and info.get("log_bytes") is not None]
        return {
            "filesystems": filesystems,
            "docker_system_df": self.docker_system_df(errors),
            "container_writable_bytes_total": sum(writable) if writable else None,
            "container_log_bytes_total": sum(logs) if logs else None,
        }

    def sample(self, sequence, started, label):
        errors = []
        collected_at = utc_now()
        host = self.host_metrics(errors)
        containers, id_to_service = self.containers(errors)
        self.add_stats(containers, errors)
        media = self.media_processes(id_to_service, errors)
        database = self.database(errors)
        disk = self.disk(containers, errors)
        return {
            "record": "sample",
            "sequence": sequence,
            "collected_at": collected_at,
            "elapsed_seconds": round(time.monotonic() - started, 3),
            "label": label,
            "host": host,
            "containers": containers,
            "media_processes": media,
            "database": database,
            "disk": disk,
            "errors": errors,
        }


def positive_float(value):
    number = float(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("必须大于 0")
    return number


def nonnegative_float(value):
    number = float(value)
    if number < 0:
        raise argparse.ArgumentTypeError("不能小于 0")
    return number


def build_parser():
    parser = argparse.ArgumentParser(
        description="只读采集悦目助手生产栈的 2C/4G 基线指标，输出 JSONL。",
    )
    parser.add_argument(
        "--compose-file", type=Path, default=DEFAULT_COMPOSE,
        help="生产 Compose 文件（默认 backend/compose.production.yaml）",
    )
    parser.add_argument(
        "--env-file", type=Path, default=DEFAULT_ENV,
        help="供 Docker Compose 插值使用的生产环境文件（默认 backend/.env.production）；脚本不读取其内容",
    )
    parser.add_argument("--label", default="baseline", help="场景标签，例如 idle、upload 或 single-generation")
    parser.add_argument("--interval", type=positive_float, default=2.0, help="采样间隔秒数，默认 2")
    parser.add_argument(
        "--duration", type=nonnegative_float, default=0.0,
        help="采样总时长秒数；0 表示一直采样到 Ctrl+C",
    )
    parser.add_argument("--output", type=Path, help="写入 JSONL 的文件；省略时写 stdout（建议用本参数保留 0600 权限）")
    parser.add_argument("--db-user", default="yumu", help=argparse.SUPPRESS)
    parser.add_argument("--db-name", default="yumu", help=argparse.SUPPRESS)
    return parser


def write_record(stream, record):
    stream.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
    stream.flush()


def main():
    parser = build_parser()
    args = parser.parse_args()
    try:
        compose_file = args.compose_file.expanduser().resolve(strict=True)
        env_file = args.env_file.expanduser().resolve(strict=True)
    except OSError:
        parser.error("找不到 --compose-file 或 --env-file。")
    if shutil.which("docker") is None:
        parser.error("未找到 docker。")

    collector = Collector(compose_file, env_file, args.db_user, args.db_name)
    preflight = collector.compose("version", "--short", timeout=15)
    if preflight is None or preflight.returncode != 0:
        parser.error("Docker Compose 不可用。")

    output_stream = None
    if args.output is not None:
        output = args.output.expanduser()
        existed = output.exists()
        try:
            fd = os.open(str(output), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        except OSError as error:
            parser.error(f"无法创建输出文件：{error.strerror}")
        if not existed:
            os.chmod(output, 0o600)
        output_stream = os.fdopen(fd, "w", encoding="utf-8")
    else:
        output_stream = sys.stdout

    stop = threading.Event()

    def request_stop(_signum, _frame):
        stop.set()

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)

    started = time.monotonic()
    deadline = started + args.duration if args.duration > 0 else None
    label = args.label.replace("\n", " ").replace("\r", " ")
    print(
        f"[collect-baseline] 只读采样开始：label={label} interval={args.interval}s "
        f"duration={args.duration or '直到 Ctrl+C'}s",
        file=sys.stderr,
    )
    count = 0
    try:
        write_record(output_stream, collector.header(label, args.interval, args.duration))
        while not stop.is_set():
            sample_started = time.monotonic()
            record = collector.sample(count + 1, started, label)
            write_record(output_stream, record)
            count += 1
            now = time.monotonic()
            if deadline is not None and now >= deadline:
                break
            wait_for = max(0.0, args.interval - (now - sample_started))
            if deadline is not None:
                wait_for = min(wait_for, max(0.0, deadline - now))
            if wait_for > 0:
                stop.wait(wait_for)
    finally:
        if output_stream is not sys.stdout:
            output_stream.close()

    print(
        f"[collect-baseline] 完成：{count} 个样本；采集告警={len(collector.warned)}。"
        "只读采集未读取环境变量内容、素材内容或容器日志正文。",
        file=sys.stderr,
    )
    return 1 if collector.had_errors else 0


if __name__ == "__main__":
    sys.exit(main())
