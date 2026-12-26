# 悦目助手 Windows 本机运行

双击 [启动悦目助手.cmd](./启动悦目助手.cmd)，选择 1 开发、2 测试或 3 生产。每个窗口只启动一套环境，可以同时打开三个窗口。脚本显示服务地址并打开前台。使用期间保留窗口，在对应窗口按 Ctrl+C 停止服务，等待 Worker 结束当前步骤。Docker 与数据库会继续运行。

| 环境 | 前台 | 后台 | API 端口 | 数据库及账号 | 配置文件 |
| --- | --- | --- | --- | --- | --- |
| 开发 | [3000](http://127.0.0.1:3000/) | [模型中转站](http://127.0.0.1:3000/admin/relays) | 8000 | `yumu_dev` | `backend/.env.development` |
| 测试 | [3100](http://127.0.0.1:3100/) | [后台](http://127.0.0.1:3100/admin/) | 8180 | `yumu_test` | `backend/.env.test` |
| 生产 | [3200](http://127.0.0.1:3200/) | [后台](http://127.0.0.1:3200/admin/) | 8200 | `yumu_prod` | `backend/.env.production` |

PowerShell 可直接运行 `.\启动悦目助手.cmd development`、`.\启动悦目助手.cmd test` 或 `.\启动悦目助手.cmd production`。末尾加 `--no-browser` 可跳过打开网页。后台内部端口依次为 3001、3101、3201。开发环境还会启动[独立本地工作台](http://127.0.0.1:17371/)。悦目助手使用表中的前台入口。

## 账号与计费

- 开发仅限本机，使用固定开发管理员，无需登录。平台余额无限，保留报价与任务，平台不冻结或扣款。**三个环境调用真实模型都可能产生渠道费用，Worker 启动后会继续处理已排队任务。**
- 测试与生产分别登录，前后台会话独立。测试从本环境后台生成兑换码，使用虚拟余额。生产使用本环境实际平台余额。提交时冻结，交付后结算，明确失败时解冻。待核查任务先对照画布任务号、用户、渠道记录与上游任务号，再决定恢复查询或终止解冻。
- 本机配置的 `YUMU_AUTH_SMTP_HOST` 为 localhost 或 127.0.0.1 时，验证码仅显示在该环境启动窗口。请勿分享屏幕。外部 SMTP 需要在对应配置中填写发信信息。首次管理测试或生产环境时，先用自己的邮箱完成该环境登录，再在项目根目录运行 `.\启动悦目助手.cmd test --first-admin` 或 `.\启动悦目助手.cmd production --first-admin`，按提示填写已登录的邮箱。仅在该库尚无管理员时生效。刷新后用相同邮箱登录后台。

## 模型与存储

1. 在对应后台的「模型中转站」选择[赏心](https://www.savorheart.com/docs)、[BeefTV](https://docs.beeftv.cn/docs/overview/user-guide) 或[见微灵矩](https://transefr.api.g7zy.com/docs)。填写该分组的 API Key，拉取模型或手动添加。不同令牌可用「为本站新增密钥分组」。保存后密钥留在服务端，修改地址需重新输入。
2. 核对模型 ID、能力、计费单位、采购价与售价，金额单位为分。启用并保存渠道。开发可选已分类的四类生成模型。测试与生产要求已发布、正售价且发布名唯一，普通用户看不到后台凭据。扩展能力先入目录。分类以当前令牌和模型实际支持的接口为准，见微灵矩独立语音接口尚待核实。
3. 在「电商导演与视频生成」独立选择导演和视频模型。导演需实际验证视频理解、商品图、多轮问答与分镜后再标记。视频模型需支持商品图和参考片。按次以一张电商订单为单位，按秒以原片时长向上取整。选择原平台配置时沿用「模型管理」和清晰度定价。切换后旧定稿需重新预览，已下单任务沿用原配置。
4. 开发、测试、生产的素材及结果均使用私有 OSS，按 `yumu/<环境名>/` 隔离。开发环境未指定 Bucket 时，启动脚本从 `backend/.env` 读取整套 OSS 配置，使用 `yumu/development/` 前缀。原磁盘素材需重新上传。测试和生产只读取各自环境文件。
   OSS 配置包括 `YUMU_OSS_REGION`、`YUMU_OSS_BUCKET`、`YUMU_OSS_ACCESS_KEY_ID`、`YUMU_OSS_ACCESS_KEY_SECRET` 和 `YUMU_OSS_URL_LIFETIME_SECONDS`。允许对应前台来源跨域使用 PUT、GET、HEAD 和 Content-Type，重启 API 与 Worker。导演默认使用 OSS 签名链接，开发环境勾选「导演令牌支持直传」时仍可将 OSS 素材传给中转站。
   如果上传返回 `403 AccessDenied`（`0003-00000001`），核对密钥所属账号和目标 Bucket。开发环境需要在 `acs:oss:*:*:<Bucket 名>/yumu/development/*` 上拥有 `oss:PutObject`、`oss:GetObject` 和 `oss:DeleteObject` 权限。保持 Bucket 私有。
5. 新配置不会自动继承旧库的业务数据、模型密钥或 OSS 凭据。请妥善保管各自的配置和 `YUMU_MODEL_ENCRYPTION_KEY`，丢失后无法解密旧任务凭据。

## 本机依赖

保留 Docker Desktop、PostgreSQL 容器 `yumu-postgres-dev`、Node.js 22+、项目指定的 pnpm、FFmpeg、FFprobe、`node_modules`、Python 3.12 虚拟环境 `backend/.venv` 和原 `backend/.env`。脚本使用原库账号建立独立数据库和角色，分别执行 Alembic 升级。各环境仅使用本机回环地址，生产模式仍在本机运行。不要额外启动同一环境的 Worker，也不要把当前开发服务暴露到公网。
