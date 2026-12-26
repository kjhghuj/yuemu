import hmac
import secrets
from uuid import UUID, uuid4

from pydantic import Field, SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.billing.wallets import lock_wallet, record_movement
from app.database.models import RechargeProduct, RedemptionBatch, RedemptionCode, User, Wallet


class RedemptionSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_REDEMPTION_", hide_input_in_errors=True)

    secret: SecretStr = Field(min_length=32)


def _secret() -> bytes:
    try:
        return RedemptionSettings().secret.get_secret_value().encode()
    except ValidationError:
        raise ApiError(503, "REDEMPTION_UNAVAILABLE", "兑换服务暂不可用。") from None


def _digest(secret: bytes, code: str) -> str:
    return hmac.digest(secret, code.encode(), "sha256").hex()


def issue_batch(
    database: Session, admin: User, *, price_fen: int, count: int,
) -> tuple[RedemptionBatch, dict[UUID, SecretStr]]:
    if not admin.is_admin or admin.is_disabled:
        raise ApiError(403, "ADMIN_REQUIRED", "需要管理员权限。")
    if count < 1 or database.get(RechargeProduct, price_fen) is None:
        raise ApiError(422, "INVALID_BATCH", "请检查兑换码面额和数量。")
    secret = _secret()
    batch = RedemptionBatch(price_fen=price_fen, created_by=admin.id)
    database.add(batch)
    database.flush()
    # 明文只交给本次发码调用方，后续查询只能使用库存编号。
    inventory = {}
    for _ in range(count):
        code_id = uuid4()
        code = secrets.token_urlsafe(32)
        inventory[code_id] = SecretStr(code)
        database.add(RedemptionCode(id=code_id, batch_id=batch.id, code_digest=_digest(secret, code)))
    database.flush()
    return batch, inventory


def disable_codes(database: Session, admin: User, code_ids: list[UUID]) -> list[UUID]:
    if not admin.is_admin or admin.is_disabled:
        raise ApiError(403, "ADMIN_REQUIRED", "需要管理员权限。")
    return list(database.scalars(
        update(RedemptionCode).where(
            RedemptionCode.id.in_(code_ids), RedemptionCode.transaction_id.is_(None),
            RedemptionCode.disabled_at.is_(None),
        ).values(disabled_at=func.clock_timestamp()).returning(RedemptionCode.id)
    ))


def redeem_code(database: Session, user_id: UUID, code: str) -> Wallet:
    item = database.scalar(
        select(RedemptionCode).where(
            RedemptionCode.code_digest == _digest(_secret(), code.strip()),
            RedemptionCode.transaction_id.is_(None), RedemptionCode.disabled_at.is_(None),
        ).with_for_update()
    )
    if item is None:
        raise ApiError(409, "REDEMPTION_CODE_UNAVAILABLE", "兑换码无效、已使用或已停用。")

    amount = database.get(RedemptionBatch, item.batch_id).price_fen
    wallet = lock_wallet(database, user_id)
    wallet.available_fen += amount
    transaction = record_movement(
        database, wallet, kind="recharge", amount=amount, now=database.scalar(select(func.clock_timestamp())),
        note="兑换码充值",
    )
    database.flush()
    from app.database.messages import notify
    notify(database, user_id, f"credit:{transaction.id}", "账户", "充值成功",
           f"钱包已到账 {amount / 100:.2f} 元。", "/billing")
    item.transaction_id = transaction.id
    return wallet
