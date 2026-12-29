<div align="center">

# 🏡 家游汇 · Family Trip Hub

**面向中国家庭的 AI 旅行规划与攻略平台**

把行程、12306 车次、天气、地图路线和出行清单，放进同一条家庭旅行链路。

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![AI](https://img.shields.io/badge/AI-DeepSeek%20%2F%20OpenAI%20Compatible-4d6bfe)
![Map](https://img.shields.io/badge/map-AMap-1677ff)
![License](https://img.shields.io/badge/license-MIT-blue)
![Demo](https://img.shields.io/badge/demo-online-success)

[🌐 在线体验](https://familytravelhublz.top) ·
[核心能力](#核心能力) ·
[技术架构](#技术架构) ·
[快速开始](#快速开始) ·
[环境配置](#环境配置)

</div>

> [!IMPORTANT]
> 家游汇不是只给出一段旅行文案的聊天机器人。它会结合家庭成员的实际情况，生成逐日行程，并继续查询天气、火车班次、地图位置和出行清单。
>
> AI 服务不可用时，内置规则引擎会自动接管，核心流程仍然可以完整使用。

## 项目简介

家庭旅行通常要同时考虑老人和孩子的体力、饮食忌口、预算、交通、天气和每天的节奏。信息分散在多个平台时，规划一趟旅行往往比旅行本身更累。

**家游汇**将这些问题收进一个清晰的产品流程：

```text
选择目的地与同行人
        ↓
生成个性化逐日行程
        ↓
查询 12306 车次与所选日期天气
        ↓
在地图上查看每日地点与路线
        ↓
生成与本次行程匹配的出行清单
```

项目使用 **原生 HTML / CSS / JavaScript + Node.js** 实现，不需要前端框架和 npm 运行时依赖，部署简单，也适合低配置服务器运行。

## 参赛团队

> 2026 年第九届传智杯 AI WEB 网页开发挑战赛 · 国赛参赛作品

| 项目 | 信息 |
| --- | --- |
| 学校 | 江西软件职业技术大学 |
| 团队 | 糯叽叽队 |
| 团队成员 | 朱祺鹏（全栈与 AI 接入）、严晟辰（前端与视觉）、宋雅丽（测试与文档） |
| 指导教师 | 汤建军、卢泽阳 |

## 核心能力

| 能力 | 说明 |
| --- | --- |
| 👤 账户与 AI 额度 | 注册 / 登录、图形验证、访客体验、账户级 AI 额度与扣点；新账户默认赠送 15 点，使用邀请码注册可得 300 点 |
| 🤖 AI 家庭行程规划 | 根据出发地、目的地、日期、老人儿童、预算、节奏、兴趣和特殊要求生成逐日行程 |
| 🔎 本地 RAG 引用 | BM25 双字检索目的地、适老、餐饮与打包知识，行程中展示可点击依据 |
| 🧰 Agent 工具编排 | 模型自主选择本地检索、12306 和天气工具，记录调用轨迹并限制轮次与白名单 |
| 💬 流式 AI 管家 | SSE 阶段状态、逐字输出与安全降级，回答附带本次采用的来源 |
| 📷 攻略截图导入 | 识别截图中的目的地、日期、同行人与忌口，经用户确认后预填规划表单 |
| 🚄 12306 真实车次 | 高铁与火车方案优先使用真实车次、时刻和票价，避免让 AI 编造班次 |
| 🗺️ 高德地图路线 | 按天展示景点、餐饮、车站和自由活动点，支持步行、驾车路线与地点详情 |
| 🌤️ 目的地天气 | 结合所选出行日期展示天气预报，主数据源失败时自动切换备用数据源 |
| 🎒 AI 出行清单 | 支持短期、中期、长期和超详细模式，并可关联最近一次行程规划 |
| 🏞️ 家庭目的地库 | 40+ 国内家庭旅行目的地，包含实景图片、当地美食和适老提示 |
| 🌏 中英双语 | 页面、表单、提示和主要生成内容支持中英文切换 |
| 👵 长辈模式 | 全站字号统一放大 25%、高对比和大按钮 |
| 🛟 多级降级 | AI、天气或地图异常时给出明确提示，文字行程与规则引擎仍可继续工作 |
| 🧾 额度账本 | 会员页分「充值方案 / 额度明细」，按时间展示赠送、充值、扣点与退回流水及变动后余额 |
| 🕘 行程版本 | 生成与应用修改都会归档版本，可查看新旧差异并恢复，最多保留 12 个本机版本 |
| 📅 日历与分享 | 一键导出行程 `.ics` 日历文件；支持系统分享与复制文字摘要 |
| 📱 今天与长辈极简 | 手机端按日期显示「行程预览 / 今天 / 最近行程」，另有四卡大字的司机地址页 |
| 📶 离线查看 | Service Worker 缓存主要页面与脚本，断网时仍可打开今天、长辈极简和行程页读取本机计划 |
| 🔌 MCP 工具协议 | Node 内置 stdio JSON-RPC MCP Server / Client，检索、车次与天气工具可经 MCP 执行并失败回退本地 |
| 🛡 返程日校准 | 服务端校验末天与所选返程车次，早于 12:00 的返程自动清除冲突安排并写入校准标记 |

## 在线体验

**演示地址：** <https://familytravelhublz.top>

首次访问会进入登录页：可以注册新账户（新账户默认赠送 15 点 AI 额度），也可以点「立即体验」以访客身份查看规则引擎和本地数据。注册登录后无需填写 API Key，会自动获得站点 AI 额度；可在「旅行档案」查看个人行程，在「会员方案」查看额度说明（当前支付仍为测试占位，不会真实扣款）。

推荐体验顺序：

1. 注册或登录后，在首页浏览精选家庭目的地。
2. 进入目的地详情，查看亮点、美食、天气和适老提示。
3. 打开「行程规划」，填写家庭出行需求。
4. 生成逐日行程，查看天气与 12306 车次。
5. 点击「进入地图工作台」，检查每日地点与路线（地图依赖高德 JS API 域名授权；本地 `localhost` 可能出现授权告警，正式域名需复测）。
6. 前往「出行清单」，生成与行程关联的打包方案。
7. 切换中英文、长辈模式与 AI 依据，检查不同家庭成员的体验。
8. 在「会员方案」查看额度明细；在计划页查看版本历史、导出日历或分享行程。
9. 手机端打开「今天」「长辈极简」；首次联网加载后断网也能查看已缓存页面和本机计划。

> 初次使用请直接看 [`docs/快速上手.md`](docs/快速上手.md)：3 分钟走完主链路，含 AI 体验方式与常见问题。

> 部署到 Ubuntu 前按 [`docs/Ubuntu上线前检查.md`](docs/Ubuntu上线前检查.md) 完成真实 Key、SSE 代理、地图域名和回滚检查。

> 本次 AI 升级的自动化、浏览器、并发和作品包结果见 [`docs/AI升级验收记录.md`](docs/AI升级验收记录.md)。

## 功能截图

| 首页 | 目的地库 |
| --- | --- |
| ![首页](docs/screenshots/01-home.jpg) | ![目的地库](docs/screenshots/02-destinations.jpg) |

| 家庭约束输入 | 行程地图工作台 |
| --- | --- |
| ![家庭约束输入](docs/screenshots/03-plan.jpg) | ![行程地图工作台](docs/screenshots/04-map.jpg) |

| 出行清单 | 发现下一站 |
| --- | --- |
| ![出行清单](docs/screenshots/05-packing.jpg) | ![发现下一站](docs/screenshots/06-discovery.jpg) |

![AI 依据、流式回答与工具轨迹测试](docs/screenshots/08-ai-evidence.png)

<p align="center">
  <img src="docs/screenshots/07-mobile-home.jpg" alt="手机端首页" width="320" />
</p>


## 技术架构

```mermaid
flowchart LR
  U[浏览器 / 桌面 / 手机] --> F[原生 HTML + CSS + JavaScript]

  subgraph NODE[Node.js 服务端]
    S[server.js<br/>静态服务 + REST API]
    A[lib/ai.js<br/>AI 接入与安全]
    P[lib/planner.js<br/>行程规划与规则降级]
    G[lib/rag.js<br/>本地知识检索与引用]
    K[lib/agent.js<br/>工具调用循环]
    R[lib/recommend.js<br/>清单与攻略]
    T[lib/train.js<br/>12306 车次]
    W[lib/weather.js<br/>天气预报]
    C[lib/collector.js<br/>平台热度]
    D[data/*.json<br/>目的地与规则数据]
  end

  F --> S
  S --> A
  S --> P
  S --> G
  S --> K
  S --> R
  S --> T
  S --> W
  S --> C
  S --> D

  F --> M[高德地图 JS API<br/>POI / 标记 / 路线]
  A --> L[DeepSeek / OpenAI 兼容模型]
  T --> X[12306 公开查询服务]
  W --> Y[中国天气网 / Open-Meteo]
```

### 技术栈

| 层级 | 技术方案 |
| --- | --- |
| 前端 | 原生 HTML、CSS、JavaScript，响应式布局，无构建步骤 |
| 服务端 | Node.js 18+，CommonJS，原生 `http` 服务 |
| AI | OpenAI 兼容 `/chat/completions`，默认 DeepSeek |
| 地图 | 高德地图 Web 端 JS API |
| 数据 | 本地 JSON 数据与规则库 |
| 部署 | PM2 + Nginx + HTTPS |

## 一次 AI 行程如何生成

1. 浏览器提交目的地、日期、家庭偏好和交通要求。
2. 服务端从本地知识库检索适老、餐饮、景点与打包依据，并保留来源。
3. 模型在检索、12306 和天气三个白名单工具之间自主选择并调用。
4. 工具结果回填后，通过 OpenAI 兼容接口生成结构化逐日行程。
5. 对 AI 结果进行 JSON 清洗、景点去重，并附上引用与工具轨迹。
6. 后台任务返回结果，前端展示逐日行程、可点击依据和 Agent 调用记录。
7. AI 超时或失败时，由内置规则引擎生成可执行方案；核心事实仍来自工具和本地数据。

## 快速开始

### 环境要求

- Node.js 18 或更高版本
- 现代浏览器：Chrome、Edge、Safari 或 Firefox
- AI 与地图能力为可选配置；不配置时仍可使用规则引擎和文字行程

### 本地运行

```bash
git clone https://github.com/ZIPzP/jiayouhui.git
cd jiayouhui
node server.js
```

浏览器打开：

```text
http://localhost:3000
```

项目不需要执行 `npm install`。

Windows 可以直接双击根目录的 `启动.bat`（macOS / Linux 用 `bash 启动.sh`）：它会检查 Node 版本、端口占用，缺少配置时自动复制模板，然后打开浏览器。

## 环境配置

复制配置模板：

```bash
cp config.local.example.json config.local.json
```

Windows PowerShell：

```powershell
Copy-Item config.local.example.json config.local.json
```

`config.local.json` 已被 `.gitignore` 排除，**不要提交到仓库**。

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `AI_API_KEY` | AI 服务端 API Key |
| `AI_BASE_URL` | OpenAI 兼容接口地址 |
| `AI_MODEL` | 模型名称 |
| `AI_VISION_MODEL` | 截图识别模型，默认 `deepseek-flash` |
| `AI_MAX_TOKENS` | 单次模型输出上限，默认 8000 |
| `AI_TIMEOUT_MS` | AI 请求超时时间（默认 120000） |
| `AI_ALLOW_PRIVATE_BASE_URL` | 设为 `1` 时才允许浏览器填写内网 AI 地址，仅私有化部署使用，默认关闭 |
| `AI_MAX_CONCURRENT` | 同时打到上游模型的最大请求数（默认 3），超出排队，防止小服务器被一起拖慢 |
| `AI_MAX_QUEUE` | 上游排队上限（默认 40），超过直接提示稍后再试 |
| `AMAP_JS_KEY` | 高德地图 Web 端 JS API Key |
| `AMAP_SECURITY_CODE` | 高德地图安全密钥 |
| `AMAP_GATE_MODE` | 地图按需开关模式：`auto`（默认，有人访问自动开、无人 30 分钟自动关）/ `on`（常开）/ `off`（暂停） |
| `AMAP_GATE_IDLE_MINUTES` | 无人使用多少分钟后自动关闭地图，默认 `30` |
| `TAVILY_API_KEY` | Tavily 全网搜索 Key，用于「发现」页补充文旅文章（可选） |
| `PORT` | 服务端口，默认 `3000` |
| `HOST` | 监听地址，默认 `0.0.0.0` |

以上变量都可以不配置：不配 AI Key 时走内置规则引擎，不配地图 Key 时保留文字行程与清单。地图接口默认按需开启：有人打开网站/地图页才下发 Key，无人使用 30 分钟后自动关闭（详见“高德地图配置”）。

## AI 配置

默认配置：

```text
Base URL: https://api.deepseek.com/v1
Model:    deepseek-flash
```

也支持其他 OpenAI 兼容服务。推荐将服务端 Key 写入本地配置，而不是提交到代码中：

```bash
node tools/set-key.js 你的APIKey
```

清除服务端 Key：

```bash
node tools/set-key.js --clear
```

页面「⚙️ 设置 → AI 设置」也支持填写个人 Key，仅保存在当前浏览器。

### 服务端 AI 签名密钥

服务端 AI 使用 HMAC-SHA256 签名令牌鉴权。登录账户会自动收到由服务端签名口令签发的 AI 令牌，再用账户额度扣点；用户不需要手动输入这个口令。请保留一个非空的签名口令：

```bash
node tools/set-invite.js 你的随机签名口令
```

该口令可以用 `AI_INVITE_CODE` 环境变量或 `config.local.json` 的 `ai.inviteCode` 配置。`node tools/set-invite.js --clear` 会清空口令并导致服务端 AI 不可用。签名口令不会下发到浏览器，**服务端 API Key 也不会下发到浏览器**。

另有一套仅用于注册活动的邀请码（`JYH` + 5 位数字，一本一码，仅保存 SHA-256 哈希）；它与上面的服务端签名口令是两套机制。

### AI 额度与充值回调

服务端 AI 默认给每个新注册账户 15 点初始额度（填写活动邀请码注册时为 300 点），并在 `config.json` 的 `billing.credits` 中配置操作成本：

- 生成行程：3 点
- 局部修改、问答、截图识别：1 点
- 打包清单、目的地攻略：1 点

按当前页面定价，完整行程的实际售价约为：

- 45 点体验包（¥9.9）：约 15 次，单次约 ¥0.66
- 150 点常用包（¥24.9）：约 50 次，单次约 ¥0.50
- 450 点高频包（¥59.9）：约 150 次，单次约 ¥0.40
- 600 点家庭 AI 年卡（¥68）：约 200 次，单次约 ¥0.34

模型成本、竞品价格和定价依据见 [`docs/AI成本与定价说明.md`](docs/AI成本与定价说明.md)。

额度记录保存在运行目录的 `tmp/ai-credits.json`。余额不足时接口返回 HTTP 402，前端提示充值；调用失败或规则降级会自动退回额度。登录后可在会员页的「额度明细」查看赠送、充值、扣点和退回流水的完整时间线，或调用 `GET /api/auth/credits`（需登录；支持 `limit` 参数，默认 40、最多 100）获取。

支付平台成功收款后调用 `POST /api/billing/webhook`，使用 `BILLING_WEBHOOK_SECRET` 对原始请求体计算 HMAC-SHA256，并通过 `x-billing-signature` 传递签名。请求体为：

```json
{
  "accountId": "注册账户 ID",
  "credits": 30,
  "orderId": "支付平台唯一订单号"
}
```

同一个 `orderId` 只会入账一次。没有支付回调时，前端“充值”按钮只记录购买意向，不会直接增加额度。

## 高德地图配置

在[高德开放平台](https://lbs.amap.com/)创建 Web 端 JS API Key 和安全密钥，然后执行：

```bash
node tools/set-map.js 你的高德JSKey 你的安全密钥
```

清除地图配置（保留开关设置）：

```bash
node tools/set-map.js --clear
```

### 按需开关（默认启用）

为避免高德 Key 在没人使用网站时也一直被下发、被持续消耗调用量，地图接口默认是“按需开启”的：

- 平时关闭：无人使用、没有有效访问凭证时，`GET /api/map/config` 不返回 Key，地图页显示“地图暂时关闭/暂未开启”；
- 有人打开网站或地图页时，页面心跳 `POST /api/map/activity` 领取访问凭证（HttpOnly Cookie），随后才能拿到 Key 并加载地图；
- 没人使用（页面关闭或标签页隐藏）30 分钟后，凭证自动过期，接口自动关闭；
- 页面可见时每分钟续期一次，所以只要有人正在浏览网站，地图就保持可用。

查看状态 / 手动切换：

```bash
node tools/set-map.js --status      # 查看当前模式、空闲分钟数、Key 是否已配置（不打印密钥）
node tools/set-map.js --gate auto   # 默认：有人访问自动开，无人 30 分钟自动关
node tools/set-map.js --gate on     # 常开：任何人访问都能加载地图
node tools/set-map.js --gate off    # 暂停：不向任何访客下发 Key（地图页显示暂停提示）
```

也可以在 `config.local.json` 的 `map.gate`（`{"mode":"auto","idleMinutes":30}`）里配置，或设置环境变量 `AMAP_GATE_MODE` / `AMAP_GATE_IDLE_MINUTES`（环境变量优先）。开关修改立即生效，通常无需重启；首次部署本功能仍需重启服务。

> 注意：这个开关只决定“什么时候把高德 Key 发给访客”，**不会减少真正有人使用地图时产生的调用量**，也不能让已经加载到浏览器里的高德 SDK 立刻失效。如果高德提示 Key 的“K 值/调用量”偏高：
> 1. 到高德控制台 → 应用管理 / 流量分析，确认是哪个 Key、哪个接口，偏高的到底是月调用量还是每秒并发（QPS）；
> 2. 若怀疑 Key 被他人盗用：在高德控制台删除/重新生成 Key，用 `set-map.js` 更新，并把域名白名单只保留本站域名；
> 3. 若确实是真实用户用量过大：适当收敛地图调用（例如取消进入工作台自动生成地图、减少搜索回退次数、做服务端缓存/代理），或在高德控制台购买流量包/申请提额；
> 4. 高德没有“暂停某个接口”的按钮；若对方要求立即停用，可用 `--gate off` 停止下发 Key，并到高德控制台删除该 Key（24 小时内有调用量的 Key 需等调用结束或联系客服）。

建议在高德控制台将 Key 限制到实际使用的域名。

## 安全与可靠性

- API Key 优先从服务端环境变量或 `config.local.json` 读取。
- 服务端已有 Key 时，不使用浏览器传入的 Key。
- 浏览器自定义模型地址只允许 HTTPS 公网域名，降低 SSRF 风险。
- AI 接口按 IP 限流，并设置请求超时。
- 服务端 AI 令牌使用 HMAC 签名并绑定账户 ID，服务端 AI 调用按操作扣减账户额度。
- 注册活动邀请码仅保存哈希，一码一用，失败时释放。
- 服务端提供 CSP、安全响应头和静态文件路径保护。
- AI、天气和地图均设计失败提示或降级路径。
- MCP Server 只通过本机 stdio 与 Node 主进程通信，不监听外部端口；工具调用失败回退到纯本地执行器。
- 早班返程由服务端在执行后强制校准，不能只依赖模型遵循提示词。
- `config.local.json`、日志和本地调试文件不应进入 Git。

## 项目结构

```text
jiayouhui/
├── server.js                  # HTTP 服务、静态资源与 REST API
├── config.json                # 默认配置
├── config.local.example.json  # 本地配置模板
├── ecosystem.config.js        # PM2 进程配置
├── data/
│   ├── destinations.json      # 目的地数据
│   ├── cities.json            # 城市名单
│   ├── packing-db.json        # 打包清单规则
│   ├── weather-codes.json     # 天气城市代码
│   └── trending.json          # 平台热度数据
├── lib/
│   ├── ai.js                  # OpenAI 兼容客户端
│   ├── planner.js             # 行程规划与规则引擎
│   ├── rag.js                 # 本地知识分块、BM25 检索与引用
│   ├── agent.js               # 白名单工具调用循环
│   ├── recommend.js           # 清单与攻略
│   ├── return-guard.js        # 返程日服务端强制校准
│   ├── mcp-server.js          # stdio JSON-RPC MCP Server（本地检索/车次/天气）
│   ├── mcp-client.js          # MCP stdio Client（工具调用与失败回退）
│   ├── train.js               # 12306 车次查询
│   ├── weather.js             # 天气查询
│   └── collector.js           # 热度聚合
├── public/
│   ├── *.html                 # 正式页面（含 today.html / elder.html）
│   ├── sw.js                  # Service Worker：页面与脚本离线缓存
│   ├── css/style.css          # 全站样式
│   ├── css/companion.css      # 今天 / 长辈极简样式
│   ├── js/                    # 页面脚本与地图逻辑
│   └── images/                # 目的地实景图片
├── docs/
│   ├── 快速上手.md             # 3 分钟主链路、AI 体验方式、常见问题
│   └── screenshots/           # README 与文档配图（截图 / 架构图）
├── test/                      # node:test 单元测试与接口冒烟测试
├── scripts/check-syntax.js    # 全仓 JS 语法自检（npm run check）
├── tools/                     # 配置与数据维护脚本
├── deploy/                    # 部署配置（Nginx / 服务器初始化 / 测试环境说明）
├── 启动.bat / 启动.sh          # 本地一键启动（Windows / macOS·Linux）
└── logs/                      # pm2 运行日志（不入 git）
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/destinations` | 目的地列表 |
| `GET` | `/api/destinations/:id` | 目的地详情 |
| `GET` | `/api/images` | 实景图片列表 |
| `GET` | `/api/cities` | 城市名称与拼音 |
| `GET` | `/api/weather?id=` | 目的地天气预报 |
| `GET` | `/api/hot-data` | 平台热度数据 |
| `GET` | `/api/job?id=` | 查询后台任务 |
| `POST` | `/api/plan` | 生成家庭行程 |
| `POST` | `/api/plan/revise` | 按指定天局部修改行程 |
| `GET` | `/api/auth/credits` | 当前账户的额度余额与收支流水（需登录） |
| `POST` | `/api/recommend` | 生成出行清单 |
| `POST` | `/api/ai-guide` | 生成目的地攻略 |
| `POST` | `/api/chat/stream` | SSE 流式问答、阶段状态与引用 |
| `POST` | `/api/vision` | 攻略截图结构化预填 |
| `POST` | `/api/map/activity` | 地图访问心跳（领取/续期按需开关凭证） |
| `GET` | `/api/map/config` | 地图前端配置（按需开启；关闭时不下发 Key） |
| `GET` | `/api/health` | 健康检查 |

## 测试

项目零依赖，测试直接用 Node 自带的 test runner，不需要安装任何框架。**2026-12-18 基线：99/99 项测试通过，63 个 JS 文件语法检查通过，安全扫描 519 个文件、20 个前端脚本无告警。**

```bash
npm test        # 单元测试 + AI 客户端 + Agent 闭环 + 接口冒烟
npm run check   # 全部 JS 文件语法检查（含 public/js）
npm run security # 敏感文件、硬编码密钥、字体、前端引用与退役接口检查
```

字体与第三方组件许可与国赛复验见 [`docs/字体与第三方组件许可.md`](docs/字体与第三方组件许可.md)、[`docs/国赛复验记录-20261217.md`](docs/国赛复验记录-20261217.md) 与 [`docs/国赛改进验证记录-20261218.md`](docs/国赛改进验证记录-20261218.md)。

覆盖内容：

| 层次 | 覆盖点 |
| --- | --- |
| 安全函数 | 内网地址判定（含 `::ffff:127.0.0.1`、解析到内网的域名）、AI 返回 JSON 清洗 |
| 规则引擎 | 天数钳制 1–14 天、中英文输出结构、自定义目的地骨架 |
| 数据完整性 | 目的地字段与坐标、城市库规模、图片路径都指向真实文件 |
| 接口冒烟 | 真实启动服务后检查健康接口、只读接口、404 与路径穿越、参数校验、后台任务全流程；并回归「畸形路径不能打挂进程」 |
| RAG / Agent | 中文双字检索、来源字段、工具循环、白名单拒绝、工具结果回填和真实后台任务闭环 |
| 返程 / 额度 / MCP | 早班返程清理、真实车次一致性、额度流水反推、MCP 握手与上下文传递、失败降级 |
| AI 交互 | DeepSeek 当前模型参数、工具调用解析、SSE 思考与逐字内容解析、无 Key 流式降级 |
| 多模态安全 | 图片格式与大小校验、无 Key 错误边界、截图结果只预填不自动提交 |

CI（`.github/workflows/deploy.yml`）会先跑语法检查 + 测试 + 冒烟，全部通过才部署到服务器；部署后健康检查失败会自动回滚到上一个提交。

## 部署

推荐生产环境：

```text
用户浏览器
    ↓ HTTPS
Nginx
    ↓
PM2 托管的 Node.js 服务
    ↓
data / lib / 外部数据服务
```

部署后可检查：

```bash
curl -s https://familytravelhublz.top/api/health
```

项目还提供阿里云部署脚本、Nginx 配置与运维文档。

## 后续计划

- 扩充更多适合家庭出行的国内目的地。
- 改进景点顺序与每日路线的时间、距离约束。
- 增强中英文生成内容的一致性。
- 持续补充真实 Key 下的线上视觉识别、SSE 与工具选择回归。
- 增加更多合规的交通、天气和城市数据源。
- 完善无障碍与长辈模式。
- 增加自动化回归测试和部署检查。

## 免责声明

本项目用于学习、研究与技术交流。AI 生成内容、天气、地图、车次和票价仅供参考，请以 12306、航司、气象部门和地图服务商的官方信息为准。

请遵守第三方平台服务条款、图片版权和相关法律法规。

## License

[MIT](LICENSE)
