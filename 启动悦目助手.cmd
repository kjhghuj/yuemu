@goto launcher
r"""
:launcher
@echo off
setlocal
cd /d "%~dp0"
title Yumu Assistant
if not exist "backend\.venv\Scripts\python.exe" (
    echo Missing backend\.venv. See README-Windows.md
    pause
    exit /b 1
)
"backend\.venv\Scripts\python.exe" -u -x "%~f0"
if errorlevel 1 (
    echo See README-Windows.md
    pause
    exit /b 1
)
exit /b 0
"""

import json
import msvcrt
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
import webbrowser

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parent
BACKEND = ROOT / "backend"
DB = "yumu-postgres-dev"
services = {}


def run_api():
    sys.path.insert(0, str(BACKEND))
    import uvicorn
    from app.auth.email import get_email_delivery
    from app.main import app

    if os.getenv("YUMU_AUTH_SMTP_HOST") in ("localhost", "127.0.0.1"):
        def display_code(settings, recipient, code):
            with open("CONOUT$", "w", encoding="utf-8") as console:
                print(f"\n[本地登录] {recipient}  验证码 {code}  有效期 {settings.code_lifetime_seconds} 秒", file=console)

        app.dependency_overrides[get_email_delivery] = lambda: display_code
        print("本地登录已启用，验证码仅显示在本窗口，请勿分享窗口内容。")
    uvicorn.run(app, host="127.0.0.1", port=8000, access_log=False)


def start_database(env):
    print("正在启动 Docker Desktop 和 PostgreSQL …")
    if subprocess.run(["docker", "info"], capture_output=True).returncode:
        subprocess.run(["docker", "desktop", "start"], check=True)
    subprocess.run(["docker", "start", DB], check=True)
    while True:
        status = subprocess.run(["docker", "exec", DB, "pg_isready", "-h", "127.0.0.1",
                                 "-U", "yumu", "-d", "yumu"])
        if not status.returncode:
            break
        if status.returncode not in (1, 2):
            raise RuntimeError("数据库启动失败，请检查 Docker 容器。")
        time.sleep(1)
    print("正在更新本地数据库结构 …")
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"],
                   cwd=BACKEND, env=env, check=True)


def check_processes():
    for name, process in services.items():
        if process.poll() is not None:
            raise RuntimeError(f"{name} 已退出，退出码 {process.returncode}，请查看上方日志。")


def available(port):
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def start_pages(pnpm, env):
    port = 3000 if available(3000) else 3002
    home = f"http://127.0.0.1:{port}/"
    if port != 3000:
        print("端口 3000 已占用，前台使用", home)
    pages = [
        ("后端", "http://127.0.0.1:8000/api/v1/health", '"status":"ok"',
         [sys.executable, "-u", "-x", str(Path(__file__).resolve()), "api"]),
        ("管理后台", "http://127.0.0.1:3001/admin/", "<title>悦目助手管理后台</title>",
         pnpm + ["--dir", "apps/admin", "dev", "--clearScreen", "false"]),
        ("前台", home, "<title>悦目助手</title>",
         pnpm + ["--dir", "apps/web", "dev", "--host", "127.0.0.1", "--port", str(port), "--strictPort", "--clearScreen", "false"]),
        ("本地画布", "http://127.0.0.1:17371/", "<title>无限画布 · 本地工作台</title>",
         pnpm + ["--dir", "apps/cli", "dev"]),
    ]
    for name, url, _, command in pages:
        if not available(httpx.URL(url).port):
            print(f"检查已有{name}  {url}")
            continue
        print(f"正在启动{name} …")
        options = dict(cwd=BACKEND, env=env) if name == "后端" else dict(creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
        services[name] = subprocess.Popen(command, **options)
    with httpx.Client(trust_env=False, timeout=None) as client:
        for name, url, marker, _ in pages:
            while True:
                check_processes()
                try:
                    response = client.get(url)
                    break
                except httpx.ConnectError:
                    if name not in services:
                        raise RuntimeError(f"{name}端口被占用，请检查 {url}") from None
                    time.sleep(0.5)
            if response.status_code != 200 or marker not in response.text:
                raise RuntimeError(f"{name}地址被占用或响应异常：{url}（HTTP {response.status_code}）")
            print(f"{name}已就绪  {url}")
        client.get(home + "admin/").raise_for_status()
        client.get(home + "api/v1/health").raise_for_status()
    return home


def main():
    for path in [BACKEND / ".env", ROOT / "node_modules"]:
        if not path.exists():
            raise RuntimeError(f"缺少 {path}，请参阅 README-Windows.md。")
    for tool in ["docker", "node", "ffmpeg", "ffprobe"]:
        if not shutil.which(tool):
            raise RuntimeError(f"未找到 {tool}，请检查 PATH。")

    version = json.loads((ROOT / "package.json").read_text("utf-8"))["packageManager"].split("@")[1]
    entry = Path(os.environ["LOCALAPPDATA"]) / "node/corepack/v1/pnpm" / version / "bin/pnpm.mjs"
    pnpm = ["node", str(entry)] if entry.exists() else ["pnpm.cmd"]
    config = {k: v for k, v in dotenv_values(BACKEND / ".env").items() if k.startswith("YUMU_") and v is not None}
    env = os.environ | config
    if env.get("YUMU_DB_HOST", "127.0.0.1") not in ("localhost", "127.0.0.1") or env.get("YUMU_DB_PORT", "5432") != "5432":
        raise RuntimeError("本脚本只用于本机 5432 端口的开发数据库。")
    start_database(env)
    home = start_pages(pnpm, env)

    print("正在启动视频 Worker，已有排队任务会继续处理。")
    services["视频 Worker"] = subprocess.Popen([sys.executable, "-m", "app.jobs.worker"], cwd=BACKEND, env=env)
    print(f"\n前台  {home}\n后台  {home}admin/\n本地画布  http://127.0.0.1:17371/")
    print("请保留此窗口，按 Ctrl+C 停止本次启动的服务。")
    webbrowser.open(home)
    while True:
        check_processes()
        time.sleep(1)


if sys.argv[1:] == ["api"]:
    run_api()
    sys.exit(0)

with (BACKEND / ".venv/yumu.lock").open("a+b") as lock:
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        print("已有启动窗口，请查看原窗口。")
        sys.exit(0)
    try:
        try:
            main()
        except Exception as error:
            print(f"\n启动或运行失败：{error}")
            if any(p.poll() is None for p in services.values()):
                print("其余服务仍在运行，请按 Ctrl+C 停止后再重试。")
                while True:
                    time.sleep(1)
            sys.exit(1)
    except KeyboardInterrupt:
        print("正在停止服务 …")
    finally:
        # Python 服务直接收到 Ctrl+C。通知独立的 pnpm 进程组，避免逐个确认终止批处理。
        for name, process in services.items():
            if name in ("管理后台", "前台", "本地画布") and process.poll() is None:
                process.send_signal(signal.CTRL_BREAK_EVENT)
        for process in services.values():
            process.wait()
