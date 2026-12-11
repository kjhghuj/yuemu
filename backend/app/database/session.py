from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.config import Settings


def create_database_engine(settings: Settings) -> Engine:
    return create_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True)


def get_session(request: Request) -> Iterator[Session]:
    with Session(request.app.state.database) as session:
        yield session


DatabaseSession = Annotated[Session, Depends(get_session)]
