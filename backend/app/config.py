import os
from typing import Literal

from pydantic import SecretStr, model_validator

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

ENVIRONMENT = os.getenv("YUMU_ENVIRONMENT", "production")
DEVELOPMENT = ENVIRONMENT == "development"
DEVELOPER_EMAIL = "developer@yumu.local"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="YUMU_")

    environment: Literal["development", "test", "production"] = "production"

    @model_validator(mode="after")
    def check_database(self):
        name = {"development": "yumu_dev", "test": "yumu_test", "production": "yumu_prod"}[self.environment]
        if self.db_name == "yumu" and self.environment == "production":
            return self
        if self.db_name != name or self.db_user != name or self.db_host not in ("localhost", "127.0.0.1"):
            raise ValueError("环境和本机数据库配置不匹配。")
        return self

    db_host: str = "127.0.0.1"
    db_port: int = 5432
    db_name: str = "yumu"
    db_user: str = "yumu"
    db_password: SecretStr

    @property
    def database_url(self) -> URL:
        return URL.create(
            "postgresql+psycopg",
            username=self.db_user,
            password=self.db_password.get_secret_value(),
            host=self.db_host,
            port=self.db_port,
            database=self.db_name,
        )
