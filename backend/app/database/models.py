from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Text
from sqlalchemy import UniqueConstraint, false, func
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("email", name="uq_users_email"),
        CheckConstraint("email <> '' AND email = lower(btrim(email))", name="ck_users_normalized_email"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(Text)
    nickname: Mapped[str] = mapped_column(Text)
    avatar_url: Mapped[str | None] = mapped_column(Text)
    is_admin: Mapped[bool] = mapped_column(Boolean, server_default=false())
    is_disabled: Mapped[bool] = mapped_column(Boolean, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class EmailCode(Base):
    __tablename__ = "email_codes"
    __table_args__ = (
        CheckConstraint("email <> '' AND email = lower(btrim(email))", name="ck_email_codes_normalized_email"),
        CheckConstraint("length(code_digest) = 64", name="ck_email_codes_digest_length"),
        CheckConstraint("attempts >= 0", name="ck_email_codes_nonnegative_attempts"),
        CheckConstraint("expires_at > issued_at", name="ck_email_codes_expiry"),
    )

    email: Mapped[str] = mapped_column(Text, primary_key=True)
    generation: Mapped[UUID]
    code_digest: Mapped[str] = mapped_column(Text)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(server_default="0")


class EmailCodeSource(Base):
    __tablename__ = "email_code_sources"
    __table_args__ = (CheckConstraint("length(source_digest) = 64", name="ck_email_code_sources_digest_length"),)

    source_digest: Mapped[str] = mapped_column(Text, primary_key=True)
    recent_sends: Mapped[list[datetime]] = mapped_column(ARRAY(DateTime(timezone=True)))


class UserSession(Base):
    __tablename__ = "user_sessions"
    __table_args__ = (
        CheckConstraint("length(token_digest) = 64", name="ck_user_sessions_digest_length"),
        CheckConstraint("expires_at > created_at", name="ck_user_sessions_expiry"),
        Index("ix_user_sessions_user_id", "user_id"),
    )

    token_digest: Mapped[str] = mapped_column(Text, primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (
        CheckConstraint("version > 0", name="ck_projects_positive_version"),
        Index("ix_projects_owner_updated", "owner_id", "updated_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    title: Mapped[str] = mapped_column(Text)
    version: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class ProjectVersion(Base):
    __tablename__ = "project_versions"
    __table_args__ = (
        CheckConstraint("version > 0", name="ck_project_versions_positive_version"),
        CheckConstraint("jsonb_typeof(document) = 'object'", name="ck_project_versions_document_object"),
    )

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    document: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Asset(Base):
    __tablename__ = "assets"
    __table_args__ = (
        CheckConstraint("kind IN ('video', 'image')", name="ck_assets_kind"),
        CheckConstraint("status IN ('pending', 'ready', 'rejected')", name="ck_assets_status"),
        CheckConstraint("size > 0", name="ck_assets_size"),
        CheckConstraint("expires_at > created_at", name="ck_assets_expiry"),
        Index("ix_assets_owner_created", "owner_id", "created_at", "id"),
        Index("ix_assets_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(Text)
    filename: Mapped[str] = mapped_column(Text)
    content_type: Mapped[str] = mapped_column(Text)
    size: Mapped[int]
    width: Mapped[int | None]
    height: Mapped[int | None]
    duration_ms: Mapped[int | None]
    status: Mapped[str] = mapped_column(Text)
    reject_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    @property
    def staging_key(self) -> str:
        return f"staging/{self.owner_id}/{self.id}"

    @property
    def object_key(self) -> str:
        return f"assets/{self.owner_id}/{self.id}"
