from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.admin import access, accounts, finance, generation, site, videos

from app.api.assets import router as assets_router
from app.api.auth import router as auth_router
from app.api.director import router as director_router
from app.api.director_settings import router as director_settings_router
from app.api.errors import register_error_handlers
from app.api.health import router as health_router
from app.api.projects import router as projects_router
from app.api.videos import router as videos_router
from app.api.wallet import router as wallet_router
from app.config import Settings
from app.database.session import create_database_engine

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    database = create_database_engine(Settings())
    app.state.database = database
    try:
        yield
    finally:
        database.dispose()


app = FastAPI(
    title="悦目助手 API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=f"{API_PREFIX}/docs",
    openapi_url=f"{API_PREFIX}/openapi.json",
    swagger_ui_oauth2_redirect_url=None,
    redoc_url=None,
)
register_error_handlers(app)
app.include_router(health_router, prefix=API_PREFIX)
app.include_router(auth_router, prefix=API_PREFIX)
app.include_router(projects_router, prefix=API_PREFIX)
app.include_router(assets_router, prefix=API_PREFIX)
app.include_router(videos_router, prefix=API_PREFIX)
app.include_router(director_router, prefix=API_PREFIX)
app.include_router(director_settings_router, prefix=API_PREFIX)
app.include_router(wallet_router, prefix=API_PREFIX)
app.include_router(site.public, prefix=API_PREFIX)
app.include_router(access.auth_router, prefix=API_PREFIX)
access.router.include_router(accounts.router)
access.router.include_router(finance.router)
access.router.include_router(generation.router)
access.router.include_router(videos.router)
access.router.include_router(site.router)
app.include_router(access.router, prefix=API_PREFIX)
