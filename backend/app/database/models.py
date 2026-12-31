from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, Boolean, CheckConstraint, DateTime, ForeignKey, Index, Text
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


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    admin_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    action: Mapped[str] = mapped_column(Text)
    target: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[dict[str, Any]] = mapped_column(JSONB)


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
        CheckConstraint("kind IN ('video', 'image', 'audio')", name="ck_assets_kind"),
        CheckConstraint(
            "status IN ('pending', 'uploaded', 'checking', 'ready', 'rejected', 'failed')",
            name="ck_assets_status",
        ),
        CheckConstraint("size > 0", name="ck_assets_size"),
        CheckConstraint("expires_at > created_at", name="ck_assets_expiry"),
        CheckConstraint(
            "(validation_lease_token IS NULL) = (validation_lease_expires_at IS NULL)",
            name="ck_assets_validation_lease_pair",
        ),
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
    failure_reason: Mapped[str | None] = mapped_column(Text)
    validation_lease_token: Mapped[UUID | None]
    validation_lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sha256: Mapped[str | None] = mapped_column(Text)
    cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    @property
    def staging_key(self) -> str:
        return f"staging/{self.owner_id}/{self.id}"

    @property
    def object_key(self) -> str:
        return f"assets/{self.owner_id}/{self.id}"


class DirectorProxy(Base):
    __tablename__ = "director_proxies"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    asset_id: Mapped[UUID] = mapped_column(ForeignKey("assets.id", ondelete="CASCADE"), primary_key=True)
    spec: Mapped[str] = mapped_column(Text, primary_key=True)
    status: Mapped[str] = mapped_column(Text)
    object_key: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())


class Wallet(Base):
    __tablename__ = "wallets"
    __table_args__ = (CheckConstraint("available_fen >= 0 AND frozen_fen >= 0", name="ck_wallets_balances"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    available_fen: Mapped[int] = mapped_column(BigInteger, server_default="0")
    frozen_fen: Mapped[int] = mapped_column(BigInteger, server_default="0")


class PriceRule(Base):
    __tablename__ = "price_rules"
    __table_args__ = (
        CheckConstraint("unit_price_fen > 0", name="ck_price_rules_unit_price"),
        CheckConstraint(
            "mode = 'auto' OR (mode = 'manual' AND unit_price_fen IS NOT NULL) "
            "OR (mode = 'disabled' AND unit_price_fen IS NULL)", name="ck_price_rules_mode",
        ),
    )

    model_id: Mapped[str] = mapped_column(Text, primary_key=True)
    resolution: Mapped[str] = mapped_column(Text, primary_key=True)
    mode: Mapped[str] = mapped_column(Text, server_default="manual")
    unit_price_fen: Mapped[int | None] = mapped_column(BigInteger)


class Quote(Base):
    __tablename__ = "quotes"
    __table_args__ = (
        CheckConstraint("duration_ms BETWEEN 2000 AND 45000", name="ck_quotes_duration"),
        CheckConstraint("unit_price_fen >= 0 AND total_fen >= 0", name="ck_quotes_price"),
        CheckConstraint("expires_at > created_at", name="ck_quotes_expiry"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    project_id: Mapped[UUID | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), index=True)
    market: Mapped[str] = mapped_column(Text)
    model_id: Mapped[str] = mapped_column(Text)
    video_mode: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text)
    resolution: Mapped[str] = mapped_column(Text)
    ratio: Mapped[str] = mapped_column(Text)
    brief: Mapped[str] = mapped_column(Text)
    pricing: Mapped[dict | None] = mapped_column(JSONB)
    routing: Mapped[dict] = mapped_column(JSONB)
    duration_ms: Mapped[int]
    unit_price_fen: Mapped[int] = mapped_column(BigInteger)
    total_fen: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    @property
    def billable_seconds(self) -> int:
        return (self.duration_ms + 999) // 1_000


class QuoteAsset(Base):
    __tablename__ = "quote_assets"
    __table_args__ = (
        UniqueConstraint("quote_id", "asset_id", name="uq_quote_assets_asset"),
        CheckConstraint("position >= 0", name="ck_quote_assets_position"),
    )

    quote_id: Mapped[UUID] = mapped_column(ForeignKey("quotes.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(primary_key=True)
    asset_id: Mapped[UUID] = mapped_column(ForeignKey("assets.id"), index=True)


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        UniqueConstraint("quote_id", name="uq_orders_quote"),
        UniqueConstraint("owner_id", "idempotency_digest", name="uq_orders_owner_request"),
        CheckConstraint("status IN ('frozen', 'settled', 'released')", name="ck_orders_status"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("wallets.user_id"))
    quote_id: Mapped[UUID] = mapped_column(ForeignKey("quotes.id"))
    idempotency_digest: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class VideoJob(Base):
    __tablename__ = "video_jobs"
    __table_args__ = (
        UniqueConstraint("order_id", name="uq_video_jobs_order"),
        CheckConstraint(
            "status IN ('queued', 'generating', 'review', 'completed', 'failed', 'closed')",
            name="ck_video_jobs_status",
        ),
        CheckConstraint("progress BETWEEN 0 AND 100", name="ck_video_jobs_progress"),
        CheckConstraint("total_segments BETWEEN 1 AND 3", name="ck_video_jobs_segments"),
        CheckConstraint(
            "(lease_token IS NULL) = (lease_expires_at IS NULL)", name="ck_video_jobs_lease_pair",
        ),
        Index("ix_video_jobs_status_created", "status", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    order_id: Mapped[UUID] = mapped_column(ForeignKey("orders.id"))
    status: Mapped[str] = mapped_column(Text)
    progress: Mapped[int]
    stage: Mapped[str | None] = mapped_column(Text)
    current_segment: Mapped[int | None]
    total_segments: Mapped[int]
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    lease_token: Mapped[UUID | None]
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    step_failures: Mapped[int] = mapped_column(server_default="0")
    generation_config: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default="{}")


class WalletTransaction(Base):
    __tablename__ = "wallet_transactions"
    __table_args__ = (
        UniqueConstraint("order_id", "type", name="uq_wallet_transactions_order_type"),
        CheckConstraint(
            "type IN ('recharge', 'freeze', 'consume', 'refund', 'unfreeze')", name="ck_wallet_transactions_type",
        ),
        CheckConstraint(
            "amount_fen > 0 AND available_after_fen >= 0 AND frozen_after_fen >= 0",
            name="ck_wallet_transactions_amounts",
        ),
        Index("ix_wallet_transactions_user_created", "user_id", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("wallets.user_id"))
    order_id: Mapped[UUID | None] = mapped_column(ForeignKey("orders.id"))
    type: Mapped[str] = mapped_column(Text)
    amount_fen: Mapped[int] = mapped_column(BigInteger)
    available_after_fen: Mapped[int] = mapped_column(BigInteger)
    frozen_after_fen: Mapped[int] = mapped_column(BigInteger)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class RechargeProduct(Base):
    __tablename__ = "recharge_products"
    __table_args__ = (
        CheckConstraint("price_fen IN (1000, 5000, 10000)", name="ck_recharge_products_price"),
        CheckConstraint("purchase_url LIKE 'https://%'", name="ck_recharge_products_url"),
    )

    price_fen: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    purchase_url: Mapped[str | None] = mapped_column(Text)


class RedemptionBatch(Base):
    __tablename__ = "redemption_batches"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    price_fen: Mapped[int] = mapped_column(ForeignKey("recharge_products.price_fen"))
    created_by: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RedemptionCode(Base):
    __tablename__ = "redemption_codes"
    __table_args__ = (
        UniqueConstraint("code_digest", name="uq_redemption_codes_digest"),
        UniqueConstraint("transaction_id", name="uq_redemption_codes_transaction"),
        CheckConstraint("length(code_digest) = 64", name="ck_redemption_codes_digest"),
        CheckConstraint("disabled_at IS NULL OR transaction_id IS NULL", name="ck_redemption_codes_state"),
        Index("ix_redemption_codes_batch", "batch_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    batch_id: Mapped[UUID] = mapped_column(ForeignKey("redemption_batches.id"))
    code_digest: Mapped[str] = mapped_column(Text)
    transaction_id: Mapped[UUID | None] = mapped_column(ForeignKey("wallet_transactions.id"))
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CostRecord(Base):
    __tablename__ = "cost_records"
    __table_args__ = (
        CheckConstraint("director_fen >= 0 AND storage_fen >= 0 AND platform_fen >= 0", name="ck_cost_amounts"),
    )

    order_id: Mapped[UUID] = mapped_column(ForeignKey("orders.id"), primary_key=True)
    director_fen: Mapped[int] = mapped_column(BigInteger)
    storage_fen: Mapped[int] = mapped_column(BigInteger)
    platform_fen: Mapped[int] = mapped_column(BigInteger)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class VideoOutput(Base):
    __tablename__ = "video_outputs"
    __table_args__ = (
        UniqueConstraint("job_id", name="uq_video_outputs_job"),
        CheckConstraint("review IN ('pending', 'approved', 'rejected')", name="ck_video_outputs_review"),
        CheckConstraint("duration_ms BETWEEN 2000 AND 45000", name="ck_video_outputs_duration"),
        CheckConstraint("expires_at > created_at", name="ck_video_outputs_expiry"),
        Index("ix_video_outputs_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    job_id: Mapped[UUID] = mapped_column(ForeignKey("video_jobs.id"))
    review: Mapped[str] = mapped_column(Text, server_default="pending")
    cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    @property
    def video_key(self) -> str:
        return f"outputs/{self.id}/video.mp4"

    @property
    def cover_key(self) -> str:
        return f"outputs/{self.id}/cover.jpg"


class VideoExport(Base):
    __tablename__ = "video_exports"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'ready', 'failed')", name="ck_video_exports_status",
        ),
        CheckConstraint(
            "(lease_token IS NULL) = (lease_expires_at IS NULL)", name="ck_video_exports_lease_pair",
        ),
        CheckConstraint("(result_key IS NULL) = (result_size IS NULL)", name="ck_video_exports_result"),
        CheckConstraint("(status = 'ready') = (result_key IS NOT NULL)", name="ck_video_exports_ready_result"),
        CheckConstraint("expires_at > created_at", name="ck_video_exports_expiry"),
        Index("ix_video_exports_output_created", "output_id", "created_at"),
        Index("ix_video_exports_status_created", "status", "created_at"),
        Index("ix_video_exports_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    output_id: Mapped[UUID] = mapped_column(ForeignKey("video_outputs.id"), index=True)
    resolution: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, server_default="queued")
    lease_token: Mapped[UUID | None]
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    result_key: Mapped[str | None] = mapped_column(Text)
    result_size: Mapped[int | None]
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def object_key(self) -> str:
        return f"exports/{self.id}/variant.mp4"


class DirectorTask(Base):
    __tablename__ = "director_tasks"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    node_id: Mapped[str] = mapped_column(Text)
    inputs: Mapped[dict] = mapped_column(JSONB)
    config: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(Text, default="queued")
    stage: Mapped[str] = mapped_column(Text, default="prepare")
    version: Mapped[int] = mapped_column(BigInteger, default=1)
    parts: Mapped[dict] = mapped_column(JSONB, default=dict)
    checkpoints: Mapped[dict] = mapped_column(JSONB, default=dict)
    sending: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict | None] = mapped_column(JSONB)
    message: Mapped[str | None] = mapped_column(Text)
    lease_token: Mapped[UUID | None]
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DirectorPreview(Base):
    __tablename__ = "director_previews"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    inputs: Mapped[dict] = mapped_column(JSONB)
    plan: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DirectorPlan(Base):
    __tablename__ = "director_plans"

    job_id: Mapped[UUID] = mapped_column(ForeignKey("video_jobs.id"), primary_key=True)
    outline: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class VideoSegment(Base):
    __tablename__ = "video_segments"
    __table_args__ = (
        UniqueConstraint("job_id", "ordinal", name="uq_video_segments_job_ordinal"),
        CheckConstraint(
            "ordinal BETWEEN 1 AND 3 AND start_ms >= 0 AND end_ms - start_ms BETWEEN 2000 AND 45000",
            name="ck_video_segments_span",
        ),
        CheckConstraint("(result_key IS NULL) = (result_size IS NULL)", name="ck_video_segments_result"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    job_id: Mapped[UUID] = mapped_column(ForeignKey("video_jobs.id"))
    ordinal: Mapped[int]
    start_ms: Mapped[int]
    end_ms: Mapped[int]
    reference_key: Mapped[str] = mapped_column(Text)
    prompt: Mapped[str | None] = mapped_column(Text)
    voiceover: Mapped[str | None] = mapped_column(Text)
    edit_spec: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    result_key: Mapped[str | None] = mapped_column(Text)
    result_size: Mapped[int | None]
    tail_confirmed: Mapped[bool] = mapped_column(Boolean, server_default=false())


class ProviderAttempt(Base):
    __tablename__ = "provider_attempts"
    __table_args__ = (
        UniqueConstraint("segment_id", "number", name="uq_provider_attempts_segment_number"),
        CheckConstraint("cost_fen >= 0", name="ck_provider_cost"),
        UniqueConstraint("provider", "task_id", name="uq_provider_attempts_remote_task"),
        CheckConstraint("number > 0", name="ck_provider_attempts_number"),
        CheckConstraint(
            "status IN ('submitting', 'submitted', 'completed', 'failed', 'unknown')",
            name="ck_provider_attempts_status",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    segment_id: Mapped[UUID] = mapped_column(ForeignKey("video_segments.id"))
    number: Mapped[int]
    provider: Mapped[str] = mapped_column(Text)
    cost_fen: Mapped[int | None] = mapped_column(BigInteger)
    task_id: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    request: Mapped[dict[str, Any]] = mapped_column(JSONB)
    review: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    duration_ms: Mapped[int | None]
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ProductUpload(Base):
    __tablename__ = "product_uploads"

    id: Mapped[str] = mapped_column(Text, primary_key=True)  # OSS 对象键
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    ready: Mapped[bool] = mapped_column(server_default=false())
    ordered: Mapped[bool] = mapped_column(server_default=false())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProductSubmission(Base):
    __tablename__ = "product_submissions"

    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    task_id: Mapped[UUID] = mapped_column(primary_key=True)
    # 空值表示核实后关闭的编号，不能再用于建单。
    images: Mapped[list[str] | None] = mapped_column(ARRAY(Text))


class CanvasRun(Base):
    __tablename__ = "canvas_runs"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    target: Mapped[dict] = mapped_column(JSONB)
    config: Mapped[dict] = mapped_column(JSONB)
    payload: Mapped[dict] = mapped_column(JSONB)
    amount: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(Text)
    upstream_id: Mapped[str | None] = mapped_column(Text)
    result: Mapped[Any | None] = mapped_column(JSONB)
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DirectVideoOutput(Base):
    __tablename__ = "direct_video_outputs"

    id: Mapped[UUID] = mapped_column(ForeignKey("canvas_runs.id"), primary_key=True)
    # 终止时仅登记可能已上传的文件，未交付的记录没有成片时长。
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def video_key(self) -> str:
        return f"outputs/direct/{self.id}/video"

    @property
    def cover_key(self) -> str:
        return f"outputs/direct/{self.id}/cover.jpg"


class DirectorQuota(Base):
    __tablename__ = "director_quotas"

    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    day: Mapped[date]
    chats: Mapped[int] = mapped_column(BigInteger, default=0)
    analyses: Mapped[int] = mapped_column(BigInteger, default=0)


class DirectorCall(Base):
    __tablename__ = "director_calls"

    chat_context: Mapped[str | None] = mapped_column(Text)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    project_id: Mapped[UUID]
    model: Mapped[str] = mapped_column(Text)
    stage: Mapped[str] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(Text)
    tokens: Mapped[dict | None] = mapped_column(JSONB)
    estimated_fen: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class Announcement(Base):
    __tablename__ = "announcements"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    content: Mapped[dict] = mapped_column(JSONB)
    published: Mapped[bool]
    withdrawn: Mapped[bool] = mapped_column(default=False)
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Message(Base):
    __tablename__ = "messages"
    owner: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    key: Mapped[str] = mapped_column(primary_key=True)
    category: Mapped[str]
    title: Mapped[str]
    body: Mapped[str]
    target: Mapped[str]
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MessageState(Base):
    __tablename__ = "message_states"
    owner: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    key: Mapped[str] = mapped_column(primary_key=True)
    seen: Mapped[bool] = mapped_column(default=False)
    hidden: Mapped[bool] = mapped_column(default=False)


class MembershipPlan(Base):
    __tablename__ = "membership_plans"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    tier: Mapped[UUID] = mapped_column(index=True)
    package: Mapped[UUID] = mapped_column(index=True)
    terms: Mapped[dict] = mapped_column(JSONB)
    state: Mapped[str]
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MembershipCode(Base):
    __tablename__ = "membership_codes"
    digest: Mapped[str] = mapped_column(primary_key=True)
    inventory: Mapped[UUID] = mapped_column(unique=True, default=uuid4)
    disabled: Mapped[bool] = mapped_column(default=False)
    batch: Mapped[UUID] = mapped_column(index=True)
    plan: Mapped[UUID] = mapped_column(ForeignKey("membership_plans.id"))
    value: Mapped[int] = mapped_column(BigInteger)
    used_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    issuer: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MembershipOrder(Base):
    __tablename__ = "membership_orders"
    __table_args__ = (UniqueConstraint("owner", "request"), Index("ix_period", "owner", "ends"))
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    request: Mapped[UUID]
    owner: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    plan: Mapped[UUID] = mapped_column(ForeignKey("membership_plans.id"))
    code: Mapped[str | None] = mapped_column(ForeignKey("membership_codes.digest"), unique=True)
    starts: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    anchor: Mapped[int]
    receipt: Mapped[dict] = mapped_column(JSONB)
    closed: Mapped[bool] = mapped_column(default=False)
    unsubscribed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MembershipEntry(Base):
    __tablename__ = "membership_entries"
    __table_args__ = (UniqueConstraint("purchase", "kind"), CheckConstraint("balance >= 0"))
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    purchase: Mapped[UUID] = mapped_column(ForeignKey("membership_orders.id"))
    movement: Mapped[UUID | None] = mapped_column(ForeignKey("wallet_transactions.id"), unique=True)
    kind: Mapped[str]
    delta: Mapped[int] = mapped_column(BigInteger)
    balance: Mapped[int] = mapped_column(BigInteger)
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
