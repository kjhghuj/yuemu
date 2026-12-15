---
version: alpha
name: 悦目助手
description: "跨境电商 AI 视频创作工作台的视觉规范：暖灰纸面上的无限画布，蓝紫到电光青的一道电光只留给品牌与生成。"
---

# 悦目助手设计规范

## Overview

把界面想成**一间跨境视频工作室的剪辑台**。台面是一张暖灰色的哑光纸，参考视频、商品图片、参数卡和成片像场记卡一样摊在上面，随手拖动、自由排布；台面上只亮着一盏灯——渲染机的指示灯，从蓝紫 {colors.brand} 亮到电光青 {colors.electric}。灯亮着，就是在生成。

使用者是跨境电商卖家，先服务菲律宾市场。他们不是设计师，也不想理解模型和工作流，只关心三件事：**这次要花多少钱、现在做到哪一步、成片能不能直接拿去投放**。界面要让人不用学习也敢按下「生成」，所以气质是专业、镇定、不喧宾夺主：画面里最鲜艳的东西永远是用户自己的商品图和成片，界面退后。

设计语言延续开源的无限画布（Infinite Canvas）原版：暖石灰的画布与节点、扁平到几乎看不见的工具栏、shadcn/ui 控件、在顶栏切换并记住选择的浅色与深色主题。悦目助手在这套语言上只加了三样东西——品牌的电光色、一眼可读的钱与进度、围绕「上传 → 选参数 → 生成 → 下载」收敛出来的四种业务节点（参考视频、商品图片、SV 电商视频、生成结果）。

- **内容最亮，界面退后。** 界面只用中性灰与石灰，彩色留给用户的素材、成片和状态。任何一屏去掉文字后，都应该是一张安静的灰阶图。
- **电光只属于生成。** 蓝紫到电光青的渐变只出现在品牌标识、生成进度和「一键生成」这一个动作上。它越少出现，出现时越有分量。
- **钱和进度永远看得清。** 报价、余额、冻结金额和任务进度用全对比文字与等宽数字直接写在面上，不藏进悬停提示，也不用颜色暗示。
- **一屏一件事，少开弹窗。** 选参数、看报价、按下生成都在同一张节点卡里完成；弹窗只用于必须打断的操作，例如删除确认和查看大图。
- **画布要宽敞。** 画布就是产品本身，工具栏不占视觉重量，面板按需出现。
- **电脑优先，手机可用。** 创作流程按桌面设计；手机端保证上传、选参数、生成和下载走得通。

## Colors

四组颜色：**界面灰阶**负责一切结构与文字，**画布暖灰**负责创作台面，**蓝紫与电光青**是品牌，**状态色**只在有事发生时出现。除了品牌色与状态色，界面没有别的彩色。

```yaml
colors:
  # 品牌：两种主题下取值不变
  brand: "#7C3AED"
  electric: "#06B6D4"
  on-brand: "#FFFFFF"
  light:
    background: "#FFFFFF"
    foreground: "#0A0A0A"
    card: "#FFFFFF"
    muted: "#F5F5F5"
    muted-foreground: "#737373"
    border: "#E5E5E5"
    primary: "#171717"
    primary-foreground: "#FAFAFA"
    destructive: "#B91C1C"
    brand-ink: "#7C3AED"
    success: "#047857"
    info: "#0369A1"
    canvas-background: "#F4F2ED"
    node-fill: "#E7E5DF"
    node-panel: "#FBFAF7"
    node-stroke: "#D6D3CA"
    node-text: "#292524"
    node-muted: "#78716C"
  dark:
    background: "#0A0A0A"
    foreground: "#FAFAFA"
    card: "#171717"
    muted: "#262626"
    muted-foreground: "#A3A3A3"
    border: "rgba(255, 255, 255, 0.1)"
    primary: "#E5E5E5"
    primary-foreground: "#171717"
    destructive: "#F87171"
    brand-ink: "#A78BFA"
    success: "#34D399"
    info: "#38BDF8"
    canvas-background: "#181715"
    node-fill: "#292524"
    node-panel: "#1F1D1A"
    node-stroke: "#44403C"
    node-text: "#F5F5F4"
    node-muted: "#D6D3D1"
```

- **墨色**（{colors.light.primary}，深色主题为 {colors.dark.primary}）是灰阶里最深的一级，承载所有日常主操作——登录、新建项目、上传素材、立即兑换、下载 MP4——以及需要压过次要文字的强调文字。它故意不是品牌色：日常操作保持安静，品牌色才有分量。
- **界面灰阶**：页面底 {colors.light.background}，卡片 {colors.light.card}，弱化面 {colors.light.muted}，分隔线与描边 {colors.light.border}。浅色主题是纯中性灰，不带色相；深色主题下卡片比页面亮一级，描边是 10% 的白。次要文字用 {colors.light.muted-foreground}。
- **画布暖灰**：画布底 {colors.light.canvas-background} 带一点暖色，像铺了纸的台面；节点 {colors.light.node-fill} 是石灰，节点内的卡片 {colors.light.node-panel} 更浅，描边 {colors.light.node-stroke}。节点文字用 {colors.light.node-text}，辅助说明用 {colors.light.node-muted}。
- **蓝紫** {colors.brand} 是品牌固有色：品牌标识、生成按钮、进度条的起点、拖入素材时的反馈。作为文字或图标出现时改用随主题提亮的 {colors.light.brand-ink}（深色主题为 {colors.dark.brand-ink}），保证在页面和卡片上都读得清。
- **电光青** {colors.electric} 是渐变的终点，也是「生成中」的那道光。它太亮，压不住白字（对比度只有 2.4:1），所以永远不在它上面放文字或需要辨认的图标。
- **状态色**：成功 {colors.light.success}、进行中 {colors.light.info}、失败与危险 {colors.light.destructive}。浅色主题取较深的一档，是为了让它们作为文字时，在白色和自身 10% 的淡底上都能达到 4.5:1。状态只说明事实，不拿来装饰。

**品牌渐变**从 {colors.brand} 到 {colors.electric}：品牌标识用 135°，进度条用 90°。

**对比度约定**

- 界面层（页面、卡片、浮层）里任何文字与其底色不低于 4.5:1。次要文字 {colors.light.muted-foreground} 只放在页面、卡片或白色上，不放在弱化面 {colors.light.muted} 上；需要弱化底色的标签直接用墨色文字。
- 渐变和电光青上不放文字。带文字的品牌按钮用纯色 {colors.brand} 配 {colors.on-brand}（5.7:1）。
- 画布节点内的辅助说明沿用原版画布的低对比暖灰 {colors.light.node-muted}（浅色主题下约 3.8:1），只承载提示、计数和占位；金额、费用、状态和按钮文字一律使用 {colors.light.node-text}。

## Typography

只用系统自带的无衬线字体，不加载 Web 字体：首屏更快，离线可用，中文交给系统排版。西文与数字落在系统界面字体上（Apple 是 SF Pro，Windows 是 Segoe UI），中文回落到苹方或微软雅黑。基准是 14px / 22px，这也是整个工作台的默认字号。

```yaml
typography:
  headline-display:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 48px
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: -0.025em
  sm:
    headline-display:
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
      fontSize: 36px
      fontWeight: 600
      lineHeight: 1.25
      letterSpacing: -0.025em
  headline-md:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.3333
    letterSpacing: -0.025em
  headline-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.5556
    letterSpacing: -0.025em
  title-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 16px
    fontWeight: 500
    lineHeight: 1.5
  body-lg:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.75
  body-md:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.57143
  body-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.7143
  caption-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.3333
  label-md:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.4286
  label-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.3333
  data-lg:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 30px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: -0.025em
    fontFeature: '"tnum"'
  data-md:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif'
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.4286
    fontFeature: '"tnum"'
```

- **三级文字强度，而不是更多颜色**：强调用 foreground，正文用默认墨色，说明用次要灰。一屏之内靠这三级拉开层级，不再加第四级。
- **标题克制**：页面标题只比正文大两级（{typography.headline-md}），需要压过卡片的节标题用 {typography.headline-sm}；卡片标题和导航项用 {typography.title-sm}——字号跟正文一样是 16px，只把字重提到 500，卡片才不会一张张跳出来。只有首页主标题到 {typography.headline-display}，余额到 {typography.data-lg}。标题用 600 字重并收紧行高与字距；正文和说明用 400；按钮、表单标签与数值用 500。全站只用这三种字重。
- **数字是内容**：金额、余额、时长、进度、时间一律用 {typography.data-md} 的等宽数字（tabular），刷新时数位不跳动；金额永远保留两位小数。
- **画布节点更小一号**：节点正文 12px，角标 10–11px，为的是一屏放下更多节点；节点里的按钮沿用 14px。
- 不用全大写，不拉开字距做小标题。中文没有大小写，西文标签保持句首大写。

## Layout

工作台是「固定顶栏 + 居中内容区」，画布是「全屏台面」，管理后台是「左侧导航 + 内容区」。所有尺寸落在 4px 网格上，靠留白和细线分组，不靠色块。

```yaml
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  section: 56px
  header-height: 56px
  page-gutter: 16px
  page-gutter-wide: 24px
  card-padding: 24px
  card-padding-compact: 20px
  content-width: 1152px
  content-width-narrow: 768px
  admin-sidebar: 240px
```

- **顶栏**高 {spacing.header-height}：左侧是品牌与主导航，右侧是余额、主题切换和账号菜单。页面内容水平居中，列表页最宽 {spacing.content-width}，个人中心 {spacing.content-width-narrow}，左右留白 {spacing.page-gutter}，640px 起放宽到 {spacing.page-gutter-wide}。登录与弹窗里的表单不超过 384px。
- **页面骨架**：页头（标题、一句说明、右侧主操作）下接一条分隔线，再接内容。页面上下留白 {spacing.xl}，卡片之间 {spacing.md}，卡片内边距 {spacing.card-padding-compact} 到 {spacing.card-padding}。首页分区之间上下各留 {spacing.section}。
- **卡片网格**随宽度增加列数：手机 1–2 列，平板 2–3 列，桌面 3–5 列。卡片等高、顶对齐，缩略图尊重原始比例。
- **画布**没有内容宽度限制：节点默认 320–340px 宽，同一创作组的节点之间留 60px，创作组之间留出明显间隔。面板按需出现，把空间还给画布。
- **管理后台**：宽屏左侧导航固定 {spacing.admin-sidebar}，内容区左右留白 32px；窄屏时导航变成顶部横向滚动的一行。
- **响应式断点**：640px 起双列与更宽留白，768px 起显示横向导航，1024px 起多列网格与固定侧栏。窄屏下导航收进抽屉，余额只显示图标，悬停可见数值。

## Elevation & Depth

这是一个扁平的系统。层级靠**面的明度**和**1px 描边**表达，不靠阴影：页面之上是卡片——浅色主题下同为白色，靠 {colors.light.border} 描边区分；深色主题下卡片比页面亮一级——卡片之内再用弱化面 {colors.light.muted} 承托标签、引用和次要区块。

只有真正离开页面的层才有阴影：对话框、下拉菜单、气泡卡片、顶部消息和画布底部停靠栏。阴影短而软，是 `0 6px 16px rgb(0 0 0 / 8%)` 一类的双层投影；深色主题下阴影几乎不可见，改用比页面更亮的面板色区分。

- 顶栏是 90% 不透明的页面底色加背景模糊，滚动的内容从下面经过时保持可读。
- 画布顶部工具栏和状态栏**无边框、无阴影、无底色**，直接融入画布，只有轻微的悬停反馈；底部停靠栏才是一块带描边的面板。
- 悬停是明度的轻微变化（弱化面），选中是弱化面底色加中等字重。按下不缩放，也不加深阴影。
- 不用发光、玻璃态和大面积彩色背景。唯一的彩色阴影是首页主按钮下方 20% 的品牌色柔影，用来把那一屏唯一的品牌按钮从页面上托起来。

## Shapes

圆角柔和但不圆腻：小控件收紧，容器放宽，徽章和头像做成胶囊。同一层级的容器用同一档圆角。

```yaml
rounded:
  sm: 6px
  md: 8px
  lg: 10px
  xl: 14px
  2xl: 18px
  4xl: 26px
  full: 9999px
```

- 按钮、输入框、下拉和导航项：{rounded.md}。
- 画布节点和节点内的卡片：{rounded.xl}；管理后台的面板信息更密，同样用 {rounded.xl}。
- 客户界面的卡片（项目、素材、成片、兑换码商品）：{rounded.2xl}。
- 卡片里和节点里的缩略图与小方块（商品图片网格、成片封面、素材预览）：{rounded.lg}。
- 参数选项、状态徽章、进度条和余额标签：胶囊。
- 图片和视频缩略图跟随容器圆角裁切。节点的圆角由宿主决定，节点内容直接继承。
- 图标只用 lucide-react 的线性图标：默认 16px，节点标题栏和小号按钮里 14px，卡片图标块里 20px，上传位与空状态的占位图标 24–32px。不用 emoji，不用文字符号充当图标。

## Motion & Micro-interaction

动效短促、可预期，只为说明「状态变了」，不为好看。没有任何装饰性动画。

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.4, 0, 0.2, 1)
  surface-enter:
    duration: 150ms
    delay: 0ms
    timingFunction: ease
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: ease
  progress:
    duration: 500ms
    delay: 0ms
    timingFunction: linear
```

- 悬停、按下、切换、选中：{motion.state-change}，变化的是颜色、边框和透明度。
- 对话框、下拉、气泡卡片：淡入并从 95% 缩放到 100%（{motion.surface-enter}），关闭时反向（{motion.surface-exit}）。卡片上的操作按钮在悬停或键盘聚焦时淡入。
- 生成进度条的宽度按 {motion.progress} 线性过渡，让后端每次刷新看起来是平滑推进而不是跳变。进度数字本身不做计数动画。
- 唯一持续运动的是加载指示的旋转圈。没有弹跳、回弹、视差和无限循环的装饰动画。
- 尊重 `prefers-reduced-motion`：新写的动效在该偏好下关闭；旋转圈和进度条属于状态提示，可以保留。
- 只动 `transform` 和 `opacity`，进度条的宽度过渡是唯一例外。

## Voice & Content Strategy

- **语气**：平实、确定、不推销。说清楚会发生什么、要花多少，不用感叹号，不用「惊喜」「震撼」「一键爆单」这类词，也不开玩笑。
- **术语**：一个概念只用一个词。

  | 统一用 | 不用 |
  | --- | --- |
  | 项目 | 画布、工作区、文件 |
  | 创作组 | 工作流、节点组、流水线 |
  | 素材 | 文件、资源、物料 |
  | 成片 | 作品、输出、结果（页面入口沿用「历史作品」，节点名沿用「生成结果」） |
  | 任务 | 作业、渲染队列 |
  | 余额、冻结金额 | 钱包、点数、积分、金币 |
  | 兑换码 | 卡密、充值码 |
  | 报价、预计费用 | 单次生成的价格、收费（首页的资费介绍和后台维护单价的页面沿用「价格」） |
  | 主图、辅助图片 | 首图、附图 |
  | 生成 | 渲染、合成、跑模型 |

- **按钮与操作**：用「动词 + 对象或结果」命名，说清楚点了会发生什么——上传素材、新建项目、立即兑换、下载 MP4、再次生成。不用「确定」「提交」「OK」。会花钱的按钮把金额写进文案：「一键生成视频 · ¥4.00」。破坏性操作点名对象：「删除项目」。
- **空、加载与错误**：空状态说明这里本来会出现什么，并给一个直接动作（「素材库还是空的」→「上传素材」）。加载显示「正在加载…」并保留页面骨架，不清空成整页转圈。错误说清什么失败了、下一步做什么；直接展示上游返回的原因，不二次包装，不暴露服务地址与堆栈。省略号统一用「…」。
- **数字与单位**：金额写作 `¥4.00`，符号紧贴数字，保留两位小数，单价写作 `¥0.20 / 秒`。时间按本地时间到分钟，24 小时制，写作 `2026/12/12 14:05`。时长写作 `0:20`，分辨率写作 `720P`，画幅写作 `9:16`，进度写作 `45%`。文件大小数字与单位之间留一个空格，如 `12.5 MB`。

## Components

令牌在代码里就是 `@packages/workbench/src/styles/globals.css` 中的 CSS 变量，经 Tailwind 映射为同名类：`bg-brand`、`text-on-brand`、`text-brand-ink`、`text-success`、`text-info`、`bg-background`、`text-muted-foreground` 等。画布内的颜色一律取宿主注入的 `theme`，取值在 `@packages/workbench/src/lib/canvas-theme.ts`。按钮的实现是 `@packages/plugin-sdk/src/ui/button.tsx`。

### 按钮

- **墨色主按钮**（默认变体）：一屏一般只有一个，放在页头右侧或表单底部。
- **品牌按钮**：只用于「生成」这一类动作——首页的「开始创作」、节点里的「一键生成视频」、充值页的「购买兑换码」。纯色蓝紫配白字，悬停时底色降到 90% 不透明，不用渐变。
- **轮廓与幽灵按钮**：次级操作与工具条图标按钮，沿用 shadcn/ui 的 outline 与 ghost。
- 高度：默认 36px，小号 32px，大号 40px；图标按钮与同号高度一致的正方形。
- 状态：悬停改变底色明度；键盘聚焦是 3px、50% 不透明的焦点环；禁用保持 50% 不透明；提交中在文字前显示旋转圈并把文案换成「正在提交…」。
- 画布内的操作按钮默认扁平：透明底色，只有悬停时的轻微底色反馈，靠图标和文字表达。

### 参数选项

节点里选择市场、语言、清晰度和画幅的胶囊按钮，高 28px、等宽排成一行。未选中：{colors.light.node-stroke} 描边与 {colors.light.node-muted} 文字。选中：描边换成近黑的选中描边（浅色主题 `#1C1917`，深色主题 `#FAFAF9`），底色是与节点同色的灰 {colors.light.node-fill}，文字用 {colors.light.node-text}。这种灰色高亮只用来表达选中，不当装饰底色。

### 卡片

项目、素材、成片和兑换码商品卡片：{colors.light.card} 底、1px {colors.light.border} 描边、{rounded.2xl} 圆角，没有阴影。悬停时描边换成 50% 的 {colors.brand}，表示可以进入；拖入文件时上传位用 {colors.brand} 描边并铺一层 5% 的品牌色。卡片上的重命名、删除等按钮平时隐藏，悬停或键盘聚焦时出现。视频封面衬在黑色底上；播放按钮、时长和过期提示压在 55%–65% 的黑色遮罩上，配白字——遮罩是为了盖住底下的视频内容，不算界面用色，遮罩上的图标和文字也不套用界面的灰阶。

### 状态徽章

高 20px 的胶囊，状态色 10% 的淡底配状态色文字：成功用 {colors.light.success}，进行中用 {colors.light.info}，失败用 {colors.light.destructive}。排队中、已关闭这类中性状态用弱化面 {colors.light.muted} 配墨色文字。徽章只放状态词，不放解释；解释放在旁边的正文里。

### 生成进度

任务进行时，节点里显示一块 {colors.light.node-panel} 底的进度卡：阶段名、分段进度、一条 6px 高的进度条和一句说明。进度条轨道是 {colors.light.node-stroke}，填充是从 {colors.brand} 到 {colors.electric} 的品牌渐变——这是整个产品里渐变最主要的出现位置。进度、阶段和百分比全部来自后端任务状态，前端不做模拟。

### 节点

四种业务节点共用同一种骨架：40px 高的标题栏用于拖动，左侧 14px 类型图标，右侧是状态或计数；下面是内容区。节点本体、描边和文字全部取自 `theme`。报价区是节点内的一张 {colors.light.node-panel} 卡片，四项——成片时长、单价、预计费用、可用余额——两列排布，预计费用用 600 字重。SV 电商视频节点在标题栏下放置 44px 高的通栏「与导演对话」按钮，提示词输入框使用中部剩余空间，带金额的生成按钮高 32px，靠右下角排列。小地图上四种节点各有一个识别色，只用于小地图：参考视频 `#06B6D4`，商品图片 `#A78BFA`，SV 电商视频 `#7C3AED`，生成结果 `#34D399`。

### 商品图片

商品图片排成三列等宽的缩略图网格，{rounded.lg} 圆角；第一张是主图，拖动缩略图调整顺序。每张图左上角压着一枚 10px 的角标，底色 {colors.light.node-panel}、文字 {colors.light.node-text}，用来盖住底下的图片保证可读：主图的角标只写「主图」，其余写「辅助」并带一枚标签图标。点辅助图片的角标，在缩略图下方展开一张气泡卡片，里面只有一个输入框，占位文字举例「细节、场景、包装」；回车或点别处保存，清空即取消标记。标记之后角标直接显示用途，过长时省略，悬停可看全称。气泡卡片沿用宿主的浮层配色（`bg-popover`），不在画布节点里另造一套输入样式。

### 导航

顶栏主导航是文字链：当前项用墨色下划线与中等字重，其余是次要灰，悬停回到前景色。管理后台的导航项圆角 {rounded.md}，当前项用弱化面底色。

### 输入与表单

标签在控件上方，14px、500 字重；说明与错误在控件下方，12px。错误用 {colors.light.destructive} 文字并配 `role="alert"`，输入框本身不变成红底。占位文字只举例，不代替标签。

### 表格与金额

表格行高 40px 级别，表头是次要灰，行之间用 1px {colors.light.border} 分隔。金额列右对齐并使用等宽数字；让余额增加的记录用 {colors.light.success}，扣减用默认墨色，冻结用次要灰。余额与冻结金额是卡片里的数字块：标签用次要灰，数值用 {typography.data-lg}；管理后台的统计卡信息更密，数值用 {typography.headline-md}。

### 品牌标识

后台配置了 Logo 时用 Logo；否则是一个 20px 的圆角方块，铺 135° 的品牌渐变，中间一枚白色播放三角。标识旁是「悦目助手」，管理后台在后面追加次要灰的「管理后台」。标识是装饰，文字才是名称。

```yaml
components:
  page:
    backgroundColor: "{colors.light.background}"
    textColor: "{colors.light.foreground}"
    typography: "{typography.body-md}"
  page-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.foreground}"
  page-title:
    textColor: "{colors.light.foreground}"
    backgroundColor: "{colors.light.background}"
    typography: "{typography.headline-md}"
  card:
    backgroundColor: "{colors.light.card}"
    textColor: "{colors.light.foreground}"
    rounded: "{rounded.2xl}"
    padding: "{spacing.card-padding}"
  card-dark:
    backgroundColor: "{colors.dark.card}"
    textColor: "{colors.dark.foreground}"
  surface-muted:
    backgroundColor: "{colors.light.muted}"
    textColor: "{colors.light.primary}"
    rounded: "{rounded.md}"
  surface-muted-dark:
    backgroundColor: "{colors.dark.muted}"
    textColor: "{colors.dark.primary}"
  text-secondary:
    textColor: "{colors.light.muted-foreground}"
    backgroundColor: "{colors.light.background}"
    typography: "{typography.caption-sm}"
  text-secondary-dark:
    textColor: "{colors.dark.muted-foreground}"
    backgroundColor: "{colors.dark.background}"
  divider:
    backgroundColor: "{colors.light.border}"
  divider-dark:
    backgroundColor: "{colors.dark.border}"
  button-primary:
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.primary-foreground}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 36px
    padding: 0 16px
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.primary-foreground}"
  button-brand:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.on-brand}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 36px
    padding: 0 16px
  text-brand:
    textColor: "{colors.light.brand-ink}"
    backgroundColor: "{colors.light.background}"
  text-brand-dark:
    textColor: "{colors.dark.brand-ink}"
    backgroundColor: "{colors.dark.background}"
  badge-success:
    backgroundColor: "#E6F2EE"
    textColor: "{colors.light.success}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-success-dark:
    backgroundColor: "#1A2A24"
    textColor: "{colors.dark.success}"
  badge-info:
    backgroundColor: "#E6F0F6"
    textColor: "{colors.light.info}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-info-dark:
    backgroundColor: "#1A282D"
    textColor: "{colors.dark.info}"
  badge-danger:
    backgroundColor: "#F7E8E8"
    textColor: "{colors.light.destructive}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-danger-dark:
    backgroundColor: "#2D2020"
    textColor: "{colors.dark.destructive}"
  brand-mark:
    backgroundColor: "{colors.brand}"
  generation-bar:
    backgroundColor: "{colors.brand}"
    rounded: "{rounded.full}"
  generation-bar-end:
    backgroundColor: "{colors.electric}"
  canvas:
    backgroundColor: "{colors.light.canvas-background}"
    textColor: "{colors.light.node-text}"
  canvas-dark:
    backgroundColor: "{colors.dark.canvas-background}"
    textColor: "{colors.dark.node-text}"
  canvas-node:
    backgroundColor: "{colors.light.node-fill}"
    textColor: "{colors.light.node-text}"
  canvas-node-dark:
    backgroundColor: "{colors.dark.node-fill}"
    textColor: "{colors.dark.node-text}"
  canvas-node-panel:
    backgroundColor: "{colors.light.node-panel}"
    textColor: "{colors.light.node-muted}"
    rounded: "{rounded.xl}"
    padding: 12px
  canvas-node-panel-dark:
    backgroundColor: "{colors.dark.node-panel}"
    textColor: "{colors.dark.node-muted}"
  canvas-node-outline:
    backgroundColor: "{colors.light.node-stroke}"
  canvas-node-outline-dark:
    backgroundColor: "{colors.dark.node-stroke}"
```

## Do's and Don'ts

- **Do** 让用户的素材和成片成为画面里最鲜艳的东西。
- **Do** 把报价和余额放在「生成」按钮之前，让人先看到钱再按下。
- **Do** 用面的明度和 1px 描边区分层级。
- **Do** 在画布内从宿主的 `theme` 取色，在页面里用语义类（`bg-background`、`text-muted-foreground`、`text-destructive`）。
- **Do** 给金额、时间和进度使用等宽数字。
- **Don't** 把品牌渐变当作通用按钮底色，渐变和电光青上不放文字。
- **Don't** 在一屏里放两个品牌按钮；品牌按钮只留给「生成」这一个动作。
- **Don't** 使用调色板类名（如 `violet-600`、`cyan-500`、`emerald-600`）或写死的十六进制颜色，只用本文件的令牌。
- **Don't** 给画布顶部工具栏和状态栏加边框、阴影或胶囊底色。
- **Don't** 把选中态的灰色高亮或节点底色当作普通按钮的填充底色。
- **Don't** 使用发光、玻璃态、大面积彩色背景或装饰性动画。
- **Don't** 用感叹号和营销夸张词，也不要把内部错误、地址或堆栈展示给用户。
- **Don't** 新增弹窗去做能在当前面板里完成的事。
