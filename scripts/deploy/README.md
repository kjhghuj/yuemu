# 阶段一生产部署与只读基线采集

本目录服务于 [低资源部署计划](../../apps/docs/plans/yumu-low-resource-deployment.md) 的阶段一：
在开发机或 CI 构建镜像，目标机只加载镜像并启动；用只读采样记录 2 核 / 4 GB 主机上的资源基线。
目标机运行这四个服务需要 Docker Engine、Docker Compose v2，以及可用目标平台构建的镜像来源；
采样脚本额外需要主机有 Python 3。目标机不需要 Node、pnpm 或源码构建工具。

## 悦目助手自动更新

推送到 `kjhghuj/yuemu` 的 `main` 后，[生产部署工作流](../../.github/workflows/yuemu.yml) 在 GitHub 构建 API 和前后台镜像并发布到 GHCR。可在 Actions 里选 `main` 手动重跑。只在本地提交不会触发部署。

当前站点沿用独立 HTTP 端口，只更新 API 和 Web。脚本检查分支最新提交、镜像摘要和版本标签，备份数据库后切换服务。新版 API 启动时执行迁移。发布检查失败后，脚本恢复上一版镜像，跳过旧版无法识别的新迁移，复查生产标记、健康接口和前后台路由。回退成功后发布仍报失败。数据库保留最新数据，因此迁移必须允许旧版应用继续工作。Worker 运行时脚本停止发布，须先安排订单服务一起升级。

服务器首次配置或更新部署脚本时，由管理员同时核对并安装生产 Compose 和发布脚本。工作流不覆盖宿主机配置。

- 在 `/opt/yuemu` 放置 `backend/compose.production.yaml`、[独立端口配置](compose.direct.yaml)，分别命名为 `compose.yaml`、`compose.override.yaml`。在已有 `.env.production` 中保留全部凭据和两行镜像引用，设置 `YUMU_HTTP_PORT`。核实项目为 `yuemu`，原数据库已运行。独立 HTTP 入口不接收外部代理声明的客户端地址，正式登录前需部署 HTTPS 并调整入口。
- 服务器需有 jq、curl、flock 和支持 `!override` 的 Docker Compose，能访问 GitHub API 与 GHCR。将 [发布脚本](activate.sh) 安装为仅 root 可写的 `/usr/local/sbin/yuemu-deploy`。独立账号 `yuemu-deploy` 的公钥限定 `restrict,command="sudo -n /usr/local/sbin/yuemu-deploy"`，sudoers 仅放行该命令且禁止参数，不加入 Docker 组。
- GitHub 环境 `yuemu-production` 只允许分支 `main`，配置 `YUEMU_HOST`、核实过的 `YUEMU_KNOWN_HOSTS` 和专用 `YUEMU_SSH_KEY`。拉取镜像使用本次工作流的只读令牌。不要上传管理员登录密钥或生产配置。

在服务器查看 `/opt/yuemu/REVISION` 和 `docker compose --env-file .env.production --profile web ps`。每次切换前的配置与数据库备份位于 `releases/<完整提交>.<随机串>/`，仅管理员可读。定期核对磁盘余量、备份和旧镜像。

手动回退前先核实数据库兼容性和本地镜像。将该次 `previous.env` 中两行镜像引用写回 `.env.production`，设置 `YUMU_SKIP_MIGRATIONS=1`，执行 `docker compose --env-file .env.production --profile web up --wait --no-deps --pull never api web` 并复查接口。不要覆盖新增的订单或账号。回退期间保留这一行，重建旧版 API 时也会跳过迁移。下次自动发布会清除它，手动升级时须在启动新版前删除它。

## 文件

| 文件 | 用途 |
| --- | --- |
| `backend/compose.production.yaml` | 独立生产 Compose：只有 `image:`，无 `build:`；db/api/web/worker，保留 web/worker profile、db/api 健康检查、启动依赖与 API 迁移入口。 |
| `backend/.env.production.example` | 生产配置模板。复制成 `backend/.env.production` 后填写；该真实文件被 Git 忽略，不得提交。 |
| `scripts/deploy/build-images.sh` | 按 `--platform` 构建 `yumu-web`（根 Dockerfile 的 `yumu` 阶段）和 `yumu-api`（`backend/` 上下文），统一按提交打标，保存两个镜像的归档并生成校验清单。 |
| `scripts/deploy/collect-baseline.sh`、`collect-baseline.py` | 只读采集 JSONL 指标。 |

## 构建与转入镜像

构建必须在干净的 Git 工作树上进行：脚本会拒绝有未提交或未跟踪文件的仓库，避免镜像标签与实际内容不符。
平台必须按目标服务器选择，不能把当前开发机架构当作目标事实。例如目标为 x86_64 Linux 时：

```sh
bash scripts/deploy/build-images.sh --platform linux/amd64
```

默认输出到 `dist/deploy/`（已在 `.gitignore` 中忽略）：

- `yumu-images-<短提交>-<平台>.tar`：`docker save` 的两个镜像；
- `yumu-images-<tag>.tar.sha256`：归档的 SHA-256，清单文件中也记录同一值；
- `yumu-images-<tag>.manifest.json`：提交、平台、镜像引用、镜像 ID、RepoDigests（如有）和归档摘要；
- `yumu-images-<tag>.release.env`：`YUMU_API_IMAGE`、`YUMU_WEB_IMAGE` 两行，粘贴进 `.env.production`。

镜像标签由同一提交的前 12 位加平台组成，两个镜像都带
`org.opencontainers.image.revision=<完整提交>`。脚本不推送 Registry；目标机通过归档导入即可。
不保留或覆盖上一版标签、归档和清单；升级与回退都以清单中的引用/摘要为准。
同提交重建可能因为未完全锁定的 Python/apt 依赖而不同，不能拿“重新构建”代替已记录的摘要。

在目标机（以下命令假定已把归档和清单复制到 `dist/deploy/`）：

```sh
cd dist/deploy
sha256sum -c yumu-images-<tag>.tar.sha256
docker load --input yumu-images-<tag>.tar
cd ../..
```

目标目录不需要整个源码树，只需要 `compose.production.yaml`、实际的 `.env.production`（以及镜像）。
先检查归档校验值，再加载。不要用 `docker compose down -v`；它会删除数据库卷。

## 配置与启动

```sh
cp backend/.env.production.example backend/.env.production
chmod 600 backend/.env.production
# 编辑 backend/.env.production，填写所有空值；不要打印或提交该文件。
cat dist/deploy/yumu-images-<tag>.release.env >> backend/.env.production
```

模板列出了认证、兑换、模型加密、OSS、数据库和 Worker 的必填项；`YUMU_WORKER_ASR_MODEL_DIR` 在阶段一必须留空。
`YUMU_DB_PASSWORD` 同时用于 db、api 和 worker；`YUMU_API_IMAGE` / `YUMU_WEB_IMAGE` 来自构建清单。
Compose 会把 `YUMU_ENVIRONMENT=production`、`YUMU_DB_HOST=db`、`YUMU_DB_NAME=yumu`、`YUMU_DB_USER=yumu`
显式写入 api 和 worker，覆盖 env_file 中的同名值，避免误用开发环境名或库名。不要修改应用的数据库校验。

在仓库根目录启动（或把 Compose 和环境文件放到目标部署目录后按相同参数执行）：

```sh
docker compose -f backend/compose.production.yaml --env-file backend/.env.production \
  --profile web --profile worker up -d
docker compose -f backend/compose.production.yaml --env-file backend/.env.production \
  --profile web --profile worker ps
```

必须同时带两个 profile；缺省只会启动 db 和 api。容器重启后数据留在命名卷 `postgres-data` 中；
四个服务都设置了 `restart: unless-stopped`。API 是唯一迁移入口，worker 和 web 等待 API 健康后启动。
当前配置只有 db 和 api 健康检查；Worker 是否真正消费、订单是否完成仍要按下文走一笔订单验证。

部署前后只读检查：

```sh
curl -fsS http://127.0.0.1:3000/api/v1/health
curl -fsS http://127.0.0.1:3000/api/v1/environment
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/admin/
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/config.js
```

`/api/v1/environment` 应为 `production`。在真实域名入口验证 HTTPS、`/canvas`、`/admin/jobs` 的深层路由刷新、导演长请求和大画布保存。

上线前按[后端部署说明](../../backend/README.md)核对两项配置。

- 宿主机 HTTPS 入口须用已核实的客户端地址覆盖 `X-Forwarded-For`，再转给 `127.0.0.1:3000`。Web 只信任宿主网关，API 只信任 Web 容器。用两个不同公网出口验证登录发码分别计数。
- 确认 API 已完成 `0032_director_quotas` 迁移，Worker 使用同一数据库。在管理后台核对免费导演额度和单次采购价。缺价或当日预算不足时，服务会暂停新的导演调用。

## 只读基线采集

先确认四个服务在 `ps` 中均为运行状态，并完成一笔已授权、独立于生产数据的演练准备。
采集器不调用 OSS、不读取容器日志正文、不打印环境变量、密钥、素材、签名链接、SQL 文本或完整命令行：

```sh
mkdir -p dist/deploy
bash scripts/deploy/collect-baseline.sh --label idle --duration 60 \
  --output dist/deploy/idle.jsonl
bash scripts/deploy/collect-baseline.sh --label single-generation --duration 180 \
  --output dist/deploy/single-generation.jsonl
```

默认读取 `backend/compose.production.yaml` 和 `backend/.env.production`；也可用 `--compose-file`、`--env-file` 指向目标目录。
`--interval` 默认 2 秒，`--duration 0` 表示持续到 Ctrl+C。脚本只用 Docker / Compose 的只读命令和只读 SQL；
数据库查询运行在 `BEGIN READ ONLY` 事务中。任一指标采集失败会在样本的 `errors` 中留下名称并在结束时以非零退出；
出现非零退出或 `errors` 非空时，该次记录不应作为完整基线。

每行是一条 JSON：

- `header`：标签、间隔、主机与 Docker 版本/资源、采集开始时间；
- `sample`：主机负载/CPU 差分/内存/Swap/PSI/vmstat；db/api/web/worker 的状态、健康、CPU、内存、PIDs、块/网络 I/O、重启/OOM、可写层和日志文件大小；
- `media_processes`：各容器内 ffmpeg/ffprobe 的 pid、ppid、RSS/峰值 RSS、线程、CPU 时间和运行时长；
- `database`：连接状态计数、锁等待、最长事务/查询、数据库统计、checkpoint/WAL 统计、数据库/WAL 大小、最多 20 个在途 `video_jobs`/`director_tasks` 的编号、状态、阶段和进度；
- `disk`：根文件系统、Docker 根目录和 PostgreSQL 卷所在文件系统的可用字节/inode，`docker system df` 汇总，以及容器可写层/日志合计。

采集器会排除自己的数据库连接（`pg_backend_pid()`），但 `docker exec` 和 `psql` 本身仍会产生少量 CPU/连接开销；
各场景使用同样间隔。它不做递归目录 `du`，也不访问浏览器端或 OSS 侧；临时目录增长由容器可写层与文件系统值间接观察。
不要把该脚本当作密钥扫查工具，也不要把原始日志直接合并到结果中。

建议逐个场景采集并覆盖完整任务周期：先 idle，再单次上传、单段生成、多段合成、服务器去重（另加后续的混合负载）。
每段采集前记录 UTC 开始时间，结束时记录任务编号、阶段边界和成片参数；用样本里的 `video_jobs.stage`、
`director_tasks.stage` 和 `media_processes` 的起止时间，把峰值归因到源片校验、导演分析、生成后校验、合成、
发布封面或服务器去重。不要把容器值与其子进程 RSS 相加，也不要把预算表里的预留值当成硬限制。

## 验收记录模板

把一次完整记录放在 `dist/deploy/`（不提交）或按项目约定归档。下列字段必须来自实际测量：

| 项目 | 记录 |
| --- | --- |
| 记录时间（UTC）/执行人 | |
| 目标主机 | CPU 型号与核数、内存总量、系统盘、内核、是否启用交换 |
| 系统 / 镜像 | OS 版本；Docker / Compose 版本；`yumu-web`、`yumu-api` 引用、image ID 与归档 SHA-256；上一版引用 |
| 隔离条件 | 演练项目与卷、数据库与 OSS Bucket/前缀、测试账号、授权样片；确认未连接生产卷/Bucket |
| 场景与标签 | `idle` / `upload` / `single-generation` / `multi-segment` / `server-dedup`；每条 JSONL 路径 |
| 样本规格 | 原片与商品图数量、时长、分辨率、帧率、编码、有无音轨、文件大小；成片时长、分辨率、编码、帧率、大小 |
| 任务编号与阶段 | 订单/`video_job` 编号、导演任务编号、素材/成片编号；从开始到交付的排队、渠道、合片、发布时间 |
| 资源低点与峰值 | 主机最低 `MemAvailable`；各容器 CPU/内存峰值；单次任务增量；ffmpeg/ffprobe 最大 RSS；磁盘最低可用字节/inode、日志与可写层增长 |
| 峰值归因 | 峰值时间、对应任务阶段、对应进程 pid/阶段标签；是否触发 Swap、重启或 OOM |
| 结果 | 是否登录前后台、`/api/v1/environment` 是否为 `production`、订单是否交付、是否有错误与退出码 |
| 复核 | 是否保留当前与上一版镜像和归档；是否满足 [阶段一验收条件](../../apps/docs/plans/yumu-low-resource-deployment.md#L79) 与 [后续完整验收](../../apps/docs/plans/yumu-low-resource-deployment.md#L154-L165) 中对应的项目 |

### 阶段一最低验收清单

- [ ] 目标机未安装 Node/pnpm，仅加载镜像即以两个 profile 启动四服务（`ps` 看到 db/api/web/worker）。
- [ ] `docker compose ps` 中 db、api 为 healthy；`/api/v1/health` 返回成功，`/api/v1/environment` 为 `production`。
- [ ] 重启服务或主机后，数据库记录、账号和订单仍在，前后台都能登录。
- [ ] 用授权素材完成一笔订单：提交、查进度、成片交付可追踪；记录每个阶段的耗时与资源峰值。
- [ ] 采集覆盖整个任务周期；峰值能对应到具体 `video_job`/`director_task` 编号、阶段和媒体子进程。
- [ ] 记录 `errors` 为空、采样脚本退出码为 0；空值与未测项目按未通过处理，不用预算表冒充实测。
- [ ] 未把 `YUMU_ENVIRONMENT=test` 直接代入该 Compose（会因 `db` 主机不满足回环校验而启动失败）。

### 测试与生产式演练的隔离

应用要求 `test` 的库名和用户均为 `yumu_test` 且数据库主机为 `localhost`/`127.0.0.1`。
本生产 Compose 的 `db` 主机不能满足它，因此：

1. 先用本机回环上的隔离 PostgreSQL、`YUMU_ENVIRONMENT=test`、独立的 API/Worker 进程做业务演练；
   测试 OSS 的自动前缀是 `yumu/test/`，仍应使用独立 Bucket 或只允许该前缀的凭据。
2. 目标容器拓扑只能用 `production` 演练。另起一个一次性 Compose 项目、全新数据库卷/密码和独立账号；
   **必须使用独立 OSS Bucket**，因为 `production` 下对象前缀固定为 `yumu/production/`，不能靠改环境变量换路径。
3. 不得用真实生产卷、Bucket、SMTP 或密钥做基线；管理员账号的初始化仍按现有后端说明手工设置，不写入本目录的镜像或配置。

并发、关页续跑、故障恢复、完整回滚和备份恢复是后续阶段的联合验收，不能由本阶段的单笔基础测量替代。
