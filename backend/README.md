# 悦目助手云端后端

云端服务采用 Python 3.12、FastAPI、PostgreSQL、SQLAlchemy 和 Alembic。

## 本地启动

进入 `backend/`，将 `.env.example` 复制为 `.env`，填写 `YUMU_DB_PASSWORD`，然后运行。

```sh
docker compose up --build
```

Compose 使用 PostgreSQL 17。数据库就绪后，服务先执行 Alembic 迁移，再在本机的 8000 端口启动。

2 核 4 GB 单机生产部署使用独立的生产 Compose 预构建镜像，不安装前端构建工具；目标架构构建、镜像摘要、只读基线采集和升级回退步骤见 [部署与基线采集说明](../scripts/deploy/README.md)。

- [数据库连通性](http://127.0.0.1:8000/api/v1/health)
- 仅本机开发环境开放 [Swagger UI](http://127.0.0.1:8000/api/v1/docs) 和 [OpenAPI JSON](http://127.0.0.1:8000/api/v1/openapi.json)。

## 前后端联调

在 `backend/` 可用 `docker compose --profile web up --build` 同时启动数据库、API 和悦目助手前后台。需要视频生成时，先配置模型和 OSS，再加 `--profile worker`。默认仅绑定本机，访问 [前台](http://127.0.0.1:3000/) 和 [管理后台](http://127.0.0.1:3000/admin/)。如果使用此方式，请勿同时运行占用相同端口的 Vite 服务。

部署验收时直接打开并刷新 `/canvas` 和 `/admin/jobs`，确认两套应用分别加载、登录后能回到目标页面。检查 `/api/v1/health` 返回 JSON，缺失的静态资源返回 404。公网部署前还需验证域名、TLS、代理来源、导演长请求及大画布保存。

在仓库根目录分别运行 `pnpm dev:admin` 和 `pnpm dev:web`，通过 [前台](http://127.0.0.1:3000/) 和 [管理后台](http://127.0.0.1:3000/admin/) 访问。两个开发入口默认把 `/api/v1` 转发到本机 8000 端口。生产部署也需将该路径代理至 API。

两端固定访问同源 `/api/v1`。仅启动或打包进程显式设置 `VITE_YUMU_API_BASE=mock` 时使用浏览器演示数据，API 断线时保留云端模式。真实登录、上传和生成需要分别配置邮件、OSS 和 Worker。不要把平台凭据放进前端环境变量。

前台和管理后台分别登录。可在同一浏览器同时使用客户账号与管理员账号，退出其中一个不会退出另一个。管理员完成邮箱验证码登录后即可进入后台。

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

OpenAPI 由实际注册的路由生成，包含健康检查、账号会话、项目、素材、视频任务和钱包。

## SV3.0 媒体与剪辑基础

在已安装 FFmpeg、FFprobe 的环境中，`app.media.intake` 可校验本地素材文件并读取原片实际时长。输入大小、商品图张数和图像尺寸按后端计划校验。视频按原版规则读取容器和音视频流的完整时间轴。

全片模式允许上传 2～45 秒的素材，预览、报价与提交另按渠道核对计费秒数。赏心 HappyWan 支持 10～45 秒，生成一条完整参考视频，编码后最多 30 MB。导演可分窗口复核，最终输出一份全片提示词。渠道能否接受 45 秒输入仍需实测，明确拒绝时停止并保留方案。

Wan3 模式接收 2 秒至不足 45 秒的原片，每段参考视频最多 10 MB。`app.media.analysis.analyze_source` 使用原版逐帧镜头检测和 FFmpeg 声音停顿检测，在同一原片时间轴上提取候选剪点。`app.editing.timeline.plan_timeline` 接收这些候选点以及字幕或转写时间点。按原版优先级精确切成一到三段，优先留出编码余量，必要时放宽到每段仍不足 15 秒。不得不切过口播时，结果会列出需要复核的时间点。`app.editing.edit_spec` 校验商品、字幕和口播方案。

`app.media.reference.prepare_wan_reference` 按原片时间轴制作参考片，校验音视频轨、时长、编码、帧数和文件大小后发布到任务目录，并返回 SHA-256。

未指定配乐时，视频模型收到的参考片会带上同一时段的原片音轨，其中可能包含人声。提示词要求模型沿用已有 BGM，不带入原有说话声。没有音轨的原片不补音轨。用户明确要求「保留 BGM」或「保留原声」时，提交静音参考片，合片时使用原片完整音轨，包括原有人声，并按需混入核准的口播。

原声时间码可通过 `app.media.transcript.read_srt` 读取人工字幕，或由 `transcribe_source` 在独立进程内用本地模型转写。ASR 沿用原片时钟对齐选中的音轨，提取句尾和停顿，并标记低置信度条目。选用 ASR 时安装 `.[asr]`，并传入已准备好的多语种 CTranslate2 模型目录。也可以传入单独准备的 ASR 环境的 Python 路径。 [Faster Whisper 本地模型说明](https://github.com/SYSTRAN/faster-whisper#model-download)

导演复核窗口采用原版 12 fps 低码率无声代理，可经 `app.media.reference.prepare_director_proxy` 生成。复核窗口可以保留完整动作和前后上下文，分段参考片继续按 Wan3 的实际时长规则校验。

导演剪点规划通过 `app.director.outline.plan_director_outline` 执行。它根据无声复核窗口、商品图和可核实的原声时间码确认动作落点，再从已知候选点中选出剪点。不合规或跨口播的建议回退到服务端备选方案，并记录原因和已有的调用用量。

导演草案由 `app.director.drafts.draft_wan_segment` 生成。导演根据实际参考片编写镜头、替换、字幕和声音方案，后续段沿用已核对的商品外观。时间码和核准商品宣称通过校验后，`build_wan_prompt` 才生成对应视频模型的提示词。

用 `app.director.workflow.prepare_video_plan` 串接素材校验、原声时间码、画面复核、参考片和导演草案。调用方提供上传复核片并返回 HTTPS 签名地址的函数。任务目录保留可复核的参考片，每段返回已核准提示词或待复核原因。

## 视频选项与模型协议

`GET /api/v1/videos/options` 返回视频生成支持的市场、语言、分辨率、画幅、生成模式、模型 ID、时长范围和已定价清晰度。导演可选择智谱官方的 `glm-5.3-flash`，通过兼容 OpenAI 的接口发送参考视频和商品图，并读取 JSON 方案和模型用量。导演和视频均从后台渠道目录选择。

两个视频模式沿用 SV3.0 的 SavorHeart 请求字段，凭同一供应商任务号查询和读取结果。提交后未能确认任务号时交由任务调度核查。

### 导演对话和提示词预览

执行迁移至最新版本。API 进程需要与 Worker 一致的模型、存储、转写配置和 `YUMU_MODEL_ENCRYPTION_KEY`。对话与预览调用所选导演模型，可能产生供应商费用，不会冻结钱包或提交视频生成任务。

升级 API 与 Worker 依赖并应用 `0032_director_quotas`。在后台「接单限制」可调整免费导演额度。默认每个账号每天 30 次对话、10 次分析，同时最多 1 个对话和 1 个排队或运行中的分析。受理后计次，主动重做计一次分析，重复取回同一任务不重复计次。请求体上限 1 MiB，输入文本合计最多 6 万字符，对话最多携带 20 条历史和本次消息。

全站免费导演每天默认预算 100 元（后台填写 10000 分），与账号次数一起按北京时间零点重置。先配置导演模型单次采购估价。每次上游请求含重试都按当前估价预占，回执不明或调用失败仍保留估算。缺价或预算不足时拒绝新请求，进行中的分析在下一次调用前停止并提示，保留原稿。后台概览单列当日预估支出，实际费用以渠道账单为准。


- 登录后向 `POST /api/v1/videos/director/chat` 提交与报价相同的字段及 `messages`，每条含 `role`（user 或 assistant）和 `text`，导演历史消息可带 `questions`。对话请求启用上游流式输出，若渠道直接返回普通 JSON 则一次显示完整回复。
- 对话响应为 `application/x-ndjson`，按行读取 JSON。`type` 为 `status` 时展示 `text` 进度，为 `delta` 时追加 `text` 正文。仅 `done` 可保存完整的 `reply`、`questions`（每项含 `question` 和 `options`）和 `brief`。收到 `error` 时显示 `message`，中途断流不得采用未完成的方案。
- 向 `POST /api/v1/videos/director/tasks` 提交任务 `id`、`node_id`、含创作要求的 `request` 和画布来源 `source`。用同一路径加 `/{task_id}/events` 订阅进度。完成快照的 `result` 包含模式、预计费用、起止毫秒、提示词、核对事项和警告。HappyWan 返回一份六部分全片方案，Wan3 逐段返回五层方案。原动作与替换指令共用段内时间码。各段的 `parameters` 只含当前渠道的 `model`、`seconds`、`resolution`、`aspect_ratio`，不含素材地址。只有所有分段都通过校验时才返回可采用的 `preview_id`。
- 用相同参数重新报价，创建任务时附上 `preview_id`。服务端核对项目、素材顺序、参数、创作要求和导演指令，直接复用预览的参考片与提示词。任一项不匹配时拒绝接单。必须提供预览编号，修改提示词后用 `POST /api/v1/videos/director/preview/{preview_id}/revision` 取得新编号。

`app.media.delivery.review_generated_clip` 检查模型输出能否解码、音轨能否覆盖核准口播时段以及画面是否覆盖原片区间。`assemble_delivery` 对原片时间轴的累计剪点做 30fps 帧舍入，按容器时钟对齐画面和声音，自动裁去多余尾部并输出 H.264、AAC MP4。成片尺寸按选定画幅和短边分辨率计算。

在 `backend/` 目录可运行离线协议测试。

```sh
python -m unittest discover -s tests -p 'test_*protocol*.py'
```

商业渠道验收需用对应服务的测试账户和业务测试素材，分别核对真实导演结果、两种视频模式三档清晰度的生成与下载，以及各次调用的账单。

## 账号会话

登录使用 `POST /api/v1/auth/send-code` 发送邮件，再用 `POST /api/v1/auth/login` 提交邮箱和六位验证码。首次验证成功后创建账号。邮箱验证码保留摘要，验证结果与创建会话在同一事务内提交。

使用支持 STARTTLS 的 SMTP 服务，并按 `.env.example` 填写所有 `YUMU_AUTH_*` 配置。用随机生成的密钥填写 `YUMU_AUTH_SECRET`，验证码有效期、重发间隔、发码频率、错误次数和会话有效期须明确配置。

生产 Compose 启用 `web` 时，宿主机 HTTPS 入口应将所有路径转至 `127.0.0.1:3000`，并用已核实的客户端 IP 覆盖传入的 `X-Forwarded-For`。直接终止公网 TLS 的 Nginx 可使用 `proxy_set_header X-Forwarded-For $remote_addr;`。如前面还有 CDN，先仅对可信 CDN 还原来源。不要把公网流量直接转给 8000。

专用网络默认使用 `172.30.254.0/29`，冲突时在 `.env.production` 修改 `YUMU_PROXY_NET` 的三段前缀。Web 只信任宿主网关（.1），API 只信任 Web（.2）。更新 Web 镜像并重建两个容器后，用不同公网来源核实发码来源分别计数。若入口或 Docker 网络模式不同，须按实际对端重新配置，不能放开到所有地址。

服务端通过 Bearer 会话识别用户。`GET /api/v1/auth/me` 读取当前用户，`POST /api/v1/auth/logout` 注销当前会话。过期、已注销和被禁用的账号会话不再获得访问权限。

## 云端画布

`GET /api/v1/projects` 和 `GET /api/v1/projects/{id}` 返回所属账号的当前画布快照及 `version`。`POST /api/v1/projects` 创建项目，`PUT /api/v1/projects/{id}` 保存画布，包括自动保存场景。服务端在同一事务内递增版本并追加快照，最后一次保存的内容生效。保存响应丢失后可以直接重存当前本地文档。

悦目助手 Web 的 Nginx 入口允许新建和保存项目的完整 JSON 请求体最大为 4 MiB。超出时返回 413，原版本保持不变，精简画布后可继续保存。部署 HTTPS 入口时同步核对这两条路径的大小限制，其他接口和 OSS 直传规则不变。

`POST /api/v1/projects/{id}/duplicate` 可选传入副本标题。副本保留画布内容、视口及已有成品，生成独立项目编号并从版本 1 开始。原项目的运行任务与待提交标识会从副本中移除。`DELETE /api/v1/projects/{id}` 删除所属账号的项目。本组接口使用 Bearer 会话。

## 云端素材

填入 `.env.example` 的 `YUMU_OSS_*` 配置，使用私有 OSS Bucket 和限定到该 Bucket 的服务账号。Bucket 的跨域规则应允许业务站点发起 `PUT`、`GET` 和 `HEAD`，并允许浏览器上传时使用的 `Content-Type`。上传签名绑定文件大小，请求的 `Content-Length` 由浏览器根据 Blob 设置。

登录后调用 `POST /api/v1/assets/upload-url` 申请 HTTPS PUT 地址，上传后把 `asset_id` 提交给 `POST /api/v1/assets/complete`。完成接口登记上传并交给后台 Worker 校验，立即返回 `uploaded` 或 `checking`（HTTP 202）；校验通过后变为 `ready`，内容不合格变为 `rejected` 并附原因，校验服务失败变为 `failed` 并附 `failure_reason`。`GET /api/v1/assets` 列出账号下未过期的素材，包含上述状态；只有 `ready` 素材可提取用于报价、导演任务或下单，只有它返回签名地址。通过校验的素材另存到 `assets/`，暂存对象不能覆盖后的内容。

输入素材自申请起保留七天，下载签名最晚到素材到期。到期后素材从用户列表隐藏。

## 到期文件清理

应用数据库迁移后，在连接目标工作区的后端环境运行 `python -m app.jobs.cleanup` 可预览待清理数量；加 `--details` 同时列出候选记录编号和对象键。核对数据库和私有 Bucket 后，可在部署环境的定时任务中运行 `python -m app.jobs.cleanup --apply`。Compose 环境使用 `docker compose exec -T api python -m app.jobs.cleanup`，执行删除时在末尾追加 `--apply`。清理账号需要对应对象的 OSS 列表和删除权限。

清理按数据库到期时间处理原片、商品图片及对应暂存对象，成片和封面，以及服务器去重导出的视频（随源成片到期）。排队、生成、待人工核查等仍冻结的订单会保护关联素材，校验租约仍在有效期内的素材也暂不删除；正在被锁定的记录留到下次处理。对象全部删除成功后记录清理时间，保留历史和资金流水。删除失败时命令返回非零，下次执行重新处理未完成记录。`job-work/` 中仅删除已不被冻结订单、活跃导演任务或有效预览引用，且修改时间早于 24 小时任务最长存活期的对象；有效预览指输入素材均未过期的预览。

## 视频报价和钱包

`POST /api/v1/videos/quote` 校验项目和素材归属，从视频实测时长计算计费秒数。按秒时整片时长向上取整一次，按次时只计一次。报价有效期为 10 分钟，提交时重新核对模型、规格和售价。未定价时允许对话和预览，报价和下单均会被拦截。上传内容相同的多张商品图会在报价时被识别。

`POST /api/v1/videos/jobs` 提交 `quote_id`、`preview_id` 和 `idempotency_key`。服务端重新检查报价、素材和余额，在同一事务里创建订单与排队任务、冻结余额并记录流水。同一账号用同一个提交编号重试时返回原任务，每份报价只可创建一笔订单。`GET /api/v1/videos/jobs/{id}` 查询持久化进度，`GET /api/v1/wallet` 和 `GET /api/v1/wallet/transactions` 返回账号余额与流水。

## 充值商品与兑换

`0008_redemption` 初始化 10 元、50 元和 100 元三档商品。登录后调用 `GET /api/v1/wallet/products`，只会返回 `recharge_products.purchase_url` 已配置的商品。初始列表为空，需填写对应的链动小铺 HTTPS 购买链接。

使用独立的随机密钥设置 `YUMU_REDEMPTION_SECRET`，至少 32 个字符。发码和核销必须使用同一密钥，直接更换将导致未兑换库存失效。仅在创建批次时返回明文，数据库保存 HMAC-SHA256 摘要。

`POST /api/v1/wallet/redeem` 接收 `{"code":"兑换码"}`。服务端在同一事务内锁定可兑换的库存记录、增加可用余额、写入充值流水并关联核销记录。成功返回 `available_fen` 和 `frozen_fen`。无效、已用或停用的码统一返回 409，缺少有效密钥时返回 503。

## 视频 Worker

填写数据库、OSS、模型加密密钥和下列 Worker 运行参数，在 `backend/` 下运行 `docker compose --profile worker up --build`。仅启动 API 时，已提交的任务会留在队列中。独立运行时先执行 `alembic upgrade head`，将配置导入进程环境，再运行 `python -m app.jobs.worker`。收到 SIGINT 或 SIGTERM 后，Worker 在当前步骤结束后退出。

在服务器配置连接后，按管理后台展示的匿名编号更新模型并填写公共 ID。视频模型选择整片或分段后可作为电商模型，留空只用于普通画布。发布同一公共模型前，先取消原渠道发布，核对排队任务。

渠道密钥由服务器加密保存，导演、视频与画布使用同一渠道配置。先配置渠道模型和默认选择，再接单。保存配置不验证供应商额度。

- `LEASE_SECONDS` 是租约时长，`HEARTBEAT_SECONDS` 是续租间隔且须小于租约时长。`POLL_SECONDS` 控制空闲轮询、模型续查和故障重试间隔。`REQUEST_TIMEOUT_SECONDS` 用于模型 HTTP 请求。以上均以秒计，使用完整的 `YUMU_WORKER_` 前缀。
- `STEP_ATTEMPTS` 限定每段导演草案的尝试次数和处理步骤连续失败次数。`WAN_ATTEMPTS` 限定每段视频的生成次数。两者均包含首次执行。草案不可用时不下单。未交付且无待核查提交的失败订单全额解冻，渠道回执未知或部分交付时保留冻结并转人工核账。
- 可选的 `YUMU_WORKER_ASR_MODEL_DIR` 指向 Worker 可读的本地多语种模型目录。启用时需安装 `pip install -e ".[asr]"` 的可选依赖，默认容器未包含该依赖和模型。需要口播却缺少有效转写时进入核查。

导演任务先保存方案和参考片，视频 Worker 按已确认的快照整片提交或向 Wan3 分段提交。已有任务号时继续查询，提交结果未知时转核查。通过媒体校验后直接保存分段并合成交付，无需导演复审和人工确认剪点。处理中间对象存放在私有 OSS 的 `job-work/` 前缀下。

API 与 Worker 的本地重处理共用同一个 PostgreSQL 会话级咨询锁：Worker 内按优先级和入队顺序派发，付费视频及其素材校验、导演分析先于服务器去重导出，已开始的工作正常收尾。下载、解码校验、逐帧分析、转码、合成、封面和导出才会占用名额；等待渠道结果和重试间隔不占名额，多个视频任务可在等待模型时各自续查。协调连接丢失会停止已启动的 FFmpeg/FFprobe 子进程，旧执行者不能写入结果。普通画布下载改为分块流式转发并在正常、断开和异常路径关闭 OSS 响应流；Worker 和 API 启动时只清理属于 `yumu-*` 且已无有效任务租约或已超过任务存活期的临时目录。

### 任务租约

任务执行基础位于 `app.jobs.queue`。领取时以 PostgreSQL 锁串行判断全站三项、单账号一项的配额。Worker 用当前租约更新状态或续期，租约过期后可被重领，旧租约随即失效。`close_overdue_job` 在 24 小时后关闭并解冻普通超时订单。回执不明、仍有待查询任务号或部分分段已完成的异常订单保留冻结，转人工核账。实际处理和定时调用由 Worker 进程驱动。

素材校验任务复用 `assets` 表的租约字段，服务器去重使用 `video_exports` 队列表。升级时先停旧 Worker，执行 `alembic upgrade head` 应用 `0031_export_resolution`，再一起启用新版 API 和 Worker。`POST /api/v1/videos/outputs/{id}/variant` 可传查询参数 `resolution`（`480p`、`720p` 或 `1080p`），省略时保留原片尺寸。同一成片、同一分辨率参数下复用排队中、处理中或未过期的可用任务。`GET /api/v1/videos/exports/{task_id}` 查询处理状态，`GET /api/v1/videos/exports/{task_id}/download` 在复核账号、成片状态和有效期后签发下载地址。导出结果沿用源成片的到期时间。

## 成片发布

`app.jobs.publication.publish_delivery` 复核已合成的 MP4，生成封面并写入私有 OSS。视频和封面的对象大小、类型及校验值需与上传结果一致。确认对象可读取并且租约有效后，服务端在同一事务中登记成片、结算订单和记录扣款流水。

`GET /api/v1/videos/outputs` 返回账号成片历史，`GET /api/v1/videos/outputs/{id}/download` 按需签发预览或下载地址。成片和封面保留 30 天，到期后历史保留，接口停止签发预览和下载地址。

## 管理后台

在受信任环境中将已注册账号的 `users.is_admin` 设为真。管理接口统一位于 `/api/v1/admin` 下，使用邮箱登录取得的 Bearer 会话。每次请求都检查会话有效期、账号状态和管理员权限。未登录、会话过期或账号已停用时返回 401，普通账号返回 403。

- `/users` 查询余额和账号状态，停用时注销该用户全部会话。`/recharges` 和 `/logs` 查询充值与操作记录。
- `POST /codes` 提交面额 `price_fen` 和数量 `count`，每批 1 至 500 张。前端须直接使用本次响应导出明文，刷新后无法恢复。`GET /codes` 可按 `batch_id` 和 `status` 筛选，code 字段仅展示库存编号。`POST /codes/disable` 提交 `ids`，仅停用未使用的码。
- `GET/PUT /prices` 按公共模型 ID 和计费规格管理售价。保存时提交当前计费单位 `unit` 和同一公共模型有变化的 `prices`。每行含 `model_id`、`resolution`、`mode`、`unit_price_fen`。按秒及分辨率按次使用清晰度，普通按次和按张分别用 `call`、`image`。手动价 `manual` 填正整数分，停用 `disabled` 和恢复自动 `auto` 填 `null`。保存渠道或恢复自动时，已分类模型按已启用渠道的采购价加价 20%，四舍五入到分。仅正采购价可自动定价。同一规格采购价冲突时，保存渠道不覆盖原售价。
- `GET/PUT /site` 管理站点和购买链接。公开接口 `GET /api/v1/site` 返回 Logo 和客服联系方式。

### 价格同步与版本切换

每日任务与 `POST /api/v1/admin/relays/prices/sync` 都只同步已启用且支持自动同步的分组，按分组倍率折算采购价，加价 20% 后舍入到分。仅更新来源明确的自动售价档，保留手动售价和停用档。同路径 GET 查看同步报告。查看建议价、填入草稿不写库。

升级前停止旧 Worker 并核对冻结订单、提交记录与渠道任务号。旧版待裁尾订单要逐笔核账，禁止重发。备份定价和订单记录，执行 `alembic upgrade head` 后一起启用新版 API、后台、前台和 Worker。`0023_price_modes` 将没有来源的已有售价视作手动价。切勿让旧同步进程写入新表。

回退前停止同步和接单并保留在途任务，按同一版本恢复交付、后台和接口。旧版无法表示停用与自动档，存在这些记录时降级脚本会中止。先归档并确认处理方式，不要直接删除价格状态或用旧快照覆盖新订单。

## 任务监控与对账

以下路径使用 `/api/v1/admin` 前缀和有效的管理员会话。

- `GET /overview` 按北京时间统计当日充值、扣款、退款、已核对模型成本、待核对订单数和成功率，同时展示当前任务状态、延迟和过期租约数。成功率按当日结束的订单计算。成本归入订单结束日，退款归入冲正日。当日仍有订单待核算时毛利为空。
- `GET /videos/jobs` 返回订单号、任务状态和租约，`GET /videos/jobs/{id}` 返回分段与调用记录。向 `POST /videos/jobs/{id}/review` 提交 action。核对供应商回执后用 `resume_task`、`attempt_id` 和 `task_id` 续查。无法交付时用 `release` 结束任务并解冻。
- `GET /videos/outputs` 查询成片，`GET /videos/outputs/{id}/url` 签发预览地址。`POST /videos/outputs/{id}/review` 提交 approved 布尔值。驳回后停止签发用户下载和封面地址，已签发的地址仍可用至过期。
- `GET /orders/{id}` 读取收入、退款、成本和毛利。订单结束后按实际账单向 `PUT /orders/{id}/costs` 提交导演总费用 director_fen、存储和流量 storage_fen、平台手续费 platform_fen 及 attempts 字典。字典必须包含每次视频模型 调用编号及费用，含失败和重做，免费调用填 0。金额均为整数分，更正时整单替换。未核对前订单成本和毛利为空。
- `POST /orders/{id}/refund` 提交 reason，对已结算订单全额退回站内余额。冲正单独记账，保留原订单、扣款和成片审核状态。重复请求返回已退款的结果。

## 模型与接单设置

在服务器加载目标环境并完成数据库初始化后，从 `backend/` 运行 `python -m app.manage_relays`。Compose 可在运行中的 API 容器执行 `docker compose exec api python -m app.manage_relays`，生产使用对应的 Compose 文件和环境。选择分组或回车新增，按提示配置 HTTPS 服务地址、价格 API 与不回显的密钥。价格 API 输入 `-` 关闭。更换地址需要新密钥，先核清在途任务。确认后记录终端展示的匿名编号，刷新管理后台。

API、配置命令和 Worker 使用同一环境的 `YUMU_MODEL_ENCRYPTION_KEY`。匿名编号依赖 `YUMU_AUTH_SECRET`，更换后需要刷新页面重新选择。已配渠道直接沿用。更新服务时同时替换前后台静态资源和 API，清除旧缓存，并让管理员关闭旧版配置页。

- `GET /api/v1/admin/relays` 返回匿名分组和模型。保存与更新模型只提交 `enabled`、`models` 和 `cost_version`。公共 ID 和发布名不可含渠道标识、链接或密钥。
- `POST /api/v1/admin/relays/{identifier}/update-models` 从服务端配置读取价目表，按模型和倍率匹配，金额按分返回。不自动保存或发布。
- `PUT /api/v1/admin/relays/{identifier}` 保存分组模型，`GET/PUT /api/v1/admin/relay-routing` 用匿名选项管理默认模型。
- 用 `python -m app.manage_relays --receipts` 在服务器核对画布或视频任务的原始回执。确认缺失且可恢复时，按提示补录任务号，再回后台确认续查。此命令不发起生成或扣款。
- `GET/PUT /api/v1/admin/directors` 管理 SV3.0 导演、提示词、编辑规则、市场和语言。市场和语言列表为空时使用全部选项。停用导演或任一必需的模型将暂停接单。新任务保存导演要求和渠道标识，执行时读取同一渠道当前密钥。
- `GET/PUT /api/v1/admin/limits` 读取或整体保存接单规则。site_concurrency 默认 3，user_concurrency 默认 1，超出配额排队，调低配额不会中断已在运行的任务。paused_resolutions 指定暂停接单的清晰度。
- daily_budget_fen 默认空，不设金额。达到预算后禁止新报价和新接单，已提交的任务继续处理，幂等重放仍可取回原任务。预算依据北京时间当日结束订单的已核对模型费用，未对账费用和在途任务可能导致实际采购金额超过预算。

## 渠道余额及重做费用

`GET/PUT /api/v1/admin/channels` 读取或整体保存配置。两项控制初始均关闭。

- balances 按渠道分组 ID 分别填写手工核对的 balance_fen 和 alert_fen。余额小于或等于告警线时，管理概览 low_balance_channels 返回该渠道名称，接单不受影响。更新余额需要重新录入，删除对应项可关闭告警。
- wan_retry 留空时不设重做费用上限。启用时填写单任务上限 max_job_fen 和 unit_price_fen 字典，字典需包含 480p、720p、1080p 三档实际采购单价，单位为分每秒。新任务接单时固定这些设置。
- 每段首轮生成和原任务续查不占重做预算。Worker 在新一轮提交前按申请生成的整秒时长乘以单价，并累加该任务各段已发起的重做费用，预计超过上限则停止提交并全额解冻。分段中的 estimated_retry_fen 只用于预算判断，实际费用 cost_fen 以供应商账单核对结果为准。

## 数据库迁移

迁移依次创建账号与画布、验证码与会话、素材、价格与报价、钱包与流水、订单、视频任务与租约和成片。`0007_video_segments` 保存导演方案、分段、模型调用和审核记录。`0025_media_queues` 扩展素材的排队/校验/失败状态与租约，并新增 `video_exports` 去重导出队列。画布内容以 JSONB 快照保存，项目记录对应的版本号，保存时在同一个事务里更新项目版本并写入快照。

模型变更使用 Alembic 追加迁移，应用启动只管理数据库连接。Compose 本地入口负责先应用迁移再启动 API。
