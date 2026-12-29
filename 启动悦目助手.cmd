@goto launcher
r"""
:launcher
@echo off
setlocal
cd /d "%~dp0"
title Yumu Assistant %~1
if not exist "backend\.venv\Scripts\python.exe" (
    echo Missing backend\.venv. See README-Windows.md
    pause
    exit /b 1
)
"backend\.venv\Scripts\python.exe" -u -x "%~f0" %*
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
import secrets
import shutil
import psycopg
from psycopg import sql
from cryptography.fernet import Fernet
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
PROFILES = {"development": ("开发", "yumu_dev", 3000, 8000),
            "test": ("测试", "yumu_test", 3100, 8180),
            "production": ("生产", "yumu_prod", 3200, 8200)}


def prepare_profile(mode):
    label, name, port, api = PROFILES[mode]
    source = dotenv_values(BACKEND / ".env", interpolate=False)
    path = BACKEND / f".env.{mode}"
    if not path.exists():
        # 环境文件不复制密钥，开发环境的 OSS 在启动时单独加载。
        cfg = {key: value or "" for key, value in source.items() if key.startswith(
            ("YUMU_WORKER_", "YUMU_AUTH_", "YUMU_OSS_"))}
        for key in cfg:
            if key.endswith("_API_KEY") or key.startswith("YUMU_OSS_") and not key.endswith("_SECONDS"):
                cfg[key] = ""
        if cfg.get("YUMU_AUTH_SMTP_HOST") not in ("localhost", "127.0.0.1"):
            cfg["YUMU_AUTH_SMTP_PASSWORD"] = ""
        cfg.update(YUMU_ENVIRONMENT=mode, YUMU_DB_NAME=name, YUMU_DB_USER=name,
                   YUMU_DB_PASSWORD=secrets.token_urlsafe(), YUMU_AUTH_SECRET=secrets.token_urlsafe(),
                   YUMU_REDEMPTION_SECRET=secrets.token_urlsafe(),
                   YUMU_MODEL_ENCRYPTION_KEY=Fernet.generate_key().decode())
        with path.open("x", encoding="utf-8") as file:
            for key, value in cfg.items():
                file.write(f"{key}={json.dumps(value, ensure_ascii=False)}\n")
    profile = dotenv_values(path, interpolate=False)
    if mode == "development" and not profile.get("YUMU_OSS_BUCKET"):
        profile.update({k: v for k, v in source.items() if k.startswith("YUMU_OSS_")})
    if (profile.get("YUMU_ENVIRONMENT"), profile.get("YUMU_DB_NAME"), profile.get("YUMU_DB_USER")) != (mode, name, name):
        raise RuntimeError(f"{path.name} 与所选环境不匹配。")
    env = {k: v for k, v in os.environ.items() if not k.startswith("YUMU_")}
    env.update({k: v for k, v in profile.items() if k.startswith("YUMU_") and v is not None})
    print(f"{label}环境  {name}  {path.name}")
    return env


def prepare_database(env):
    name = env["YUMU_DB_NAME"]
    with psycopg.connect(host="127.0.0.1", dbname="yumu", user="yumu",
                         password=dotenv_values(BACKEND / ".env")["YUMU_DB_PASSWORD"], autocommit=True) as conn:
        role = sql.Identifier(name)
        if not conn.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (name,)).fetchone():
            conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(role, sql.Literal(env["YUMU_DB_PASSWORD"])))
        if not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (name,)).fetchone():
            conn.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(role, role))
            conn.execute(sql.SQL("REVOKE CONNECT ON DATABASE {} FROM PUBLIC").format(role))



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
    uvicorn.run(app, host="127.0.0.1", port=api_port, access_log=False, proxy_headers=False)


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
    prepare_database(env)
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
    home = f"http://127.0.0.1:{port}/"
    if not available(port):
        raise RuntimeError(f"{port} 已占用，请检查已启动的环境。")
    pages = [
        ("后端", f"http://127.0.0.1:{api_port}/api/v1/health", '"status":"ok"',
         [sys.executable, "-u", "-x", str(Path(__file__).resolve()), "api"]),
        ("管理后台", f"http://127.0.0.1:{port + 1}/admin/", "<title>悦目助手管理后台</title>",
         pnpm + ["--dir", "apps/admin", "dev", "--port", str(port + 1), "--clearScreen", "false"]),
        ("前台", home, "<title>悦目助手</title>",
         pnpm + ["--dir", "apps/web", "dev", "--host", "127.0.0.1", "--port", str(port), "--strictPort", "--clearScreen", "false"]),
        ("本地画布", "http://127.0.0.1:17371/", "<title>无限画布 · 本地工作台</title>",
         pnpm + ["--dir", "apps/cli", "dev"]),
    ]
    if mode != "development":
        pages.pop()
    for name, url, _, command in pages:
        if not available(httpx.URL(url).port):
            if name != "本地画布":
                raise RuntimeError(f"{name}地址已占用：{url}")
            print(f"检查已有{name}  {url}")
            continue
        print(f"正在启动{name} …")
        options = dict(cwd=BACKEND, env=env) if name == "后端" else dict(
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
            env=os.environ | {"YUMU_API_PORT": str(api_port), "YUMU_ADMIN_PORT": str(port + 1),
                              "VITE_YUMU_API_BASE": "/api/v1"})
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
    env = prepare_profile(mode)
    if env.get("YUMU_DB_HOST", "127.0.0.1") not in ("localhost", "127.0.0.1") or env.get("YUMU_DB_PORT", "5432") != "5432":
        raise RuntimeError("本脚本只用于本机 5432 端口的开发数据库。")
    start_database(env)
    home = start_pages(pnpm, env)

    print("正在启动视频 Worker，已有排队任务会继续处理。")
    services["视频 Worker"] = subprocess.Popen([sys.executable, "-m", "app.jobs.worker"], cwd=BACKEND, env=env)
    print(f"\n前台  {home}\n后台  {home}admin/")
    print("请保留此窗口，按 Ctrl+C 停止本次启动的服务。")
    if "--no-browser" not in sys.argv:
        webbrowser.open(home)
    while True:
        check_processes()
        time.sleep(1)


if sys.argv[1:] == ["api"]:
    api_port = PROFILES[os.environ["YUMU_ENVIRONMENT"]][3]
    run_api()
    sys.exit(0)

if sys.argv[1:] == ["prepare"]:
    for mode in PROFILES:
        start_database(prepare_profile(mode))
    sys.exit(0)

mode = sys.argv[1] if len(sys.argv) > 1 else input("选择环境  1 开发（默认）  2 测试  3 生产：").strip()
mode = {"": "development", "1": "development", "2": "test", "3": "production"}.get(mode, mode)
if mode not in PROFILES:
    sys.exit("未知环境")
label, _, port, api_port = PROFILES[mode]
if sys.argv[2:] in (["--channels"], ["--receipts"]):
    flags = ["--receipts"] if sys.argv[2] == "--receipts" else []
    sys.exit(subprocess.call([sys.executable, "-m", "app.manage_relays", *flags], cwd=BACKEND, env=prepare_profile(mode)))
if sys.argv[2:3] == ["--first-admin"]:
    if mode == "development":
        sys.exit("开发环境已提供管理员。")
    env = prepare_profile(mode)
    email = input(f"请输入已经登录过{label}环境的首位管理员邮箱：").strip().lower()
    with psycopg.connect(host="127.0.0.1", dbname=env["YUMU_DB_NAME"], user=env["YUMU_DB_USER"],
                         password=env["YUMU_DB_PASSWORD"]) as conn:
        conn.execute("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE")
        if conn.execute("SELECT 1 FROM users WHERE is_admin").fetchone():
            sys.exit("本环境已有管理员。")
        if not conn.execute("UPDATE users SET is_admin=true WHERE email=%s AND NOT is_disabled RETURNING id",
                            (email,)).fetchone():
            sys.exit("该邮箱未在当前环境完成登录或账号已停用。")
    print(f"已设置{label}环境首位管理员。")
    sys.exit(0)

with (BACKEND / f".venv/yumu-{mode}.lock").open("a+b") as lock:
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
