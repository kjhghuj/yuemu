from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.dialects.postgresql import insert

from app.database.models import User
from app.config import DEVELOPER_EMAIL, DEVELOPMENT, ENVIRONMENT

from app.admin import access, accounts, finance, generation, site, videos

from app.api import inbox, memberships
from app.api.canvas_media import router as media_router
from app.api.canvas_runs import router as runs_router
from app.api.relays import router as relay_router
from app.api.assets import router as assets_router
from app.api.auth import router as auth_router
from app.api.director import router as director_router
from app.api.director_tasks import router as director_tasks_router
from app.api.errors import register_error_handlers
from app.api.health import router as health_router
from app.api.projects import router as projects_router
from app.api.videos import router as videos_router
from app.api.wallet import router as wallet_router
from app.config import Settings
from app.database.session import create_database_engine
from app.jobs import heavy
from app.jobs.local_temp import cleanup_local_temp

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    database = create_database_engine(Settings())
    app.state.database = database
    heavy.configure_gate(heavy.HeavyGate(database))
    try:
        cleanup_local_temp(database)
    except SQLAlchemyError:
        pass
    if DEVELOPMENT:
        with database.begin() as conn:
            account = insert(User).values(email=DEVELOPER_EMAIL, nickname="开发管理员", is_admin=True)
            app.state.developer = conn.scalar(account.on_conflict_do_update(
                index_elements=[User.email], set_={"is_admin": True, "is_disabled": False},
            ).returning(User.id))
    try:
        yield
    finally:
        heavy.configure_gate(None)
        database.dispose()


app = FastAPI(
    title="悦目助手 API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=f"{API_PREFIX}/docs" if DEVELOPMENT else None,
    openapi_url=f"{API_PREFIX}/openapi.json" if DEVELOPMENT else None,
    swagger_ui_oauth2_redirect_url=None,
    redoc_url=None,
)
if DEVELOPMENT:
    @app.middleware("http")
    async def local_only(request: Request, call_next):
        # 免登录接口只允许本机和本环境的页面访问，拒绝跨站请求。
        origin = request.headers.get("origin")
        if (not request.client or request.client.host != "127.0.0.1"
                or request.url.hostname not in ("127.0.0.1", "localhost")
                or (origin and origin not in {"http://127.0.0.1:3000", "http://127.0.0.1:3001",
                                              "http://127.0.0.1:8000"})
                or request.headers.get("sec-fetch-site") == "cross-site"):
            return Response(status_code=403)
        return await call_next(request)


@app.get(f"{API_PREFIX}/environment")
def environment():
    return {"environment": ENVIRONMENT, "managed_models": True}


register_error_handlers(app)
app.include_router(health_router, prefix=API_PREFIX)
app.include_router(auth_router, prefix=API_PREFIX)
app.include_router(projects_router, prefix=API_PREFIX)
app.include_router(media_router, prefix=API_PREFIX)
app.include_router(runs_router, prefix=API_PREFIX)
app.include_router(relay_router, prefix=API_PREFIX)
app.include_router(assets_router, prefix=API_PREFIX)
app.include_router(videos_router, prefix=API_PREFIX)
app.include_router(director_router, prefix=API_PREFIX)
app.include_router(director_tasks_router, prefix=API_PREFIX)
app.include_router(wallet_router, prefix=API_PREFIX)
app.include_router(site.public, prefix=API_PREFIX)
access.router.include_router(accounts.router)
access.router.include_router(finance.router)
access.router.include_router(generation.router)
access.router.include_router(videos.router)
app.include_router(inbox.router, prefix=API_PREFIX)
app.include_router(memberships.router, prefix=API_PREFIX)
access.router.include_router(memberships.admin)
access.router.include_router(inbox.admin)
access.router.include_router(site.router)
app.include_router(access.router, prefix=API_PREFIX)
