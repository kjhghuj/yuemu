from pathlib import Path

from pydantic import Field, PositiveInt, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class ModelRequestSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_WORKER_", hide_input_in_errors=True, env_ignore_empty=True)

    request_timeout_seconds: float = Field(gt=0, allow_inf_nan=False)


class WorkerSettings(ModelRequestSettings):
    glm_api_key: SecretStr = Field(min_length=1)
    wan_api_key: SecretStr = Field(min_length=1)
    lease_seconds: PositiveInt
    heartbeat_seconds: PositiveInt
    poll_seconds: PositiveInt
    step_attempts: PositiveInt
    wan_attempts: PositiveInt
    asr_model_dir: Path | None = None

    @model_validator(mode="after")
    def validate_heartbeat(self) -> "WorkerSettings":
        if self.heartbeat_seconds >= self.lease_seconds:
            raise ValueError("心跳间隔须小于任务租约时长。")
        if self.asr_model_dir is not None and not self.asr_model_dir.is_dir():
            raise ValueError("离线转写模型目录不可用。")
        return self
