# 悦目助手云端后端

云端服务采用 Python 3.12、FastAPI、PostgreSQL、SQLAlchemy 和 Alembic。

## 本地启动

进入 `backend/`，将 `.env.example` 复制为 `.env`，填写 `YUMU_DB_PASSWORD`，然后运行。

```sh
docker compose up --build
```

Compose 使用 PostgreSQL 17。数据库就绪后，服务先执行 Alembic 迁移，再在本机的 8000 端口启动。

- [数据库连通性](http://127.0.0.1:8000/api/v1/health)
- [Swagger UI](http://127.0.0.1:8000/api/v1/docs)
- [OpenAPI JSON](http://127.0.0.1:8000/api/v1/openapi.json)

也可以在独立 Python 环境中使用现有 PostgreSQL 实例。设置环境变量 `YUMU_DB_PASSWORD`，按需通过 `YUMU_DB_HOST`、`YUMU_DB_PORT`、`YUMU_DB_USER`、`YUMU_DB_NAME` 覆盖默认连接 `127.0.0.1:5432`、账号 `yumu`、数据库 `yumu`。

```sh
python -m pip install -e .
alembic upgrade head
uvicorn app.main:app --reload
```

## 接口约定

业务接口统一使用 `/api/v1`。成功响应直接返回 JSON 数据。错误响应保留 HTTP 状态码，并提供 `detail.code` 和 `detail.message`，与 Web 客户端当前的错误解析一致。请求校验错误使用 422。数据库不可用时健康检查返回 503，例如：

```json
{"detail":{"code":"DATABASE_UNAVAILABLE","message":"数据库暂时不可用。"}}
```

OpenAPI 由实际注册的路由生成。当前提供健康检查，业务路由随各模块落地后进入同一份接口文档。

## SV3.0 媒体与剪辑基础

在已安装 FFmpeg、FFprobe 的环境中，`app.media.intake` 可校验本地素材文件并读取原片实际时长。输入大小、商品图张数和图像尺寸按后端计划校验。视频按原版规则读取容器和音视频流的完整时间轴。

`app.editing.timeline.plan_timeline` 接收已分析的镜头、声音停顿和字幕或转写时间点。按原版优先级精确切成一到三段，优先留出编码余量，必要时放宽到每段仍不足 15 秒。不得不切过口播时，结果会列出需要复核的时间点。`app.editing.edit_spec` 校验商品、字幕和口播方案。

## 数据库迁移

初始迁移创建 `users`、`projects` 和 `project_versions`。画布内容以 JSONB 快照保存，项目记录对应的版本号。后续保存接口在同一个事务里更新项目版本并写入快照。

模型变更使用 Alembic 追加迁移，应用启动只管理数据库连接。Compose 本地入口负责先应用迁移再启动 API。
