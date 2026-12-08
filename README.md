# 百年前的今天 · 民国历史报纸采集与发布系统

基于 **Node.js (ES Modules)**、**Playwright** 与 **Cloudflare Workers Static Assets** 构建的全链路史料工作台与内容发布系统，包含四大核心模块：

1. **双源高清史料采集引擎**：自动路由 **抗日战争与近代中日关系文献数据平台 (`modernhistory.org.cn`)** 与 **中国国家图书馆 (`read.nlc.cn`, `searchType=60`)**，精准定位真头版与内页（1–6 版），支持区间抓取与断点续传。
2. **内网采编与归档工作台 (`npm run web`，3000 端口)**：保存 `1911–1949` 全量历史节点与提前备稿资料；集成在线区间抓取监控、「百年前的今天」运营台以及 **每日汇总 Prompt 微调 & 试跑实验室**。
3. **外网公众阅读站 (`https://bainian.today`，Cloudflare Workers Static Assets)**：与内网完全隔离的纯静态只读站点。默认仅公开 **`1926-11-29` 起至今日对应“百年前的今天”** 的日报（此前节点与未来预抓稿仅作内网资料留存），内置 WebP 双档极速压缩、SSR SEO、原文引用点击直达原报灯箱与边缘缓存。
4. **Bot 与社媒分发接口 (`npm run mcp` + `/today.json`)**：内置标准 MCP Server 与公网只读 JSON 接口，方便其他 AI Bot 每日拉取图文素材并改编发往小红书、微博、公众号、X、即刻等平台。

---

## 系统架构与内外隔离设计

```text
官方史料库 (modernhistory.org.cn / read.nlc.cn)
   │  Playwright 抓取原图 + 元数据
   ▼
本地 ./output/ (全量 1911-1949 资料 + 未来 7 天备稿)
   ├──▶ 内网工作台 (src/server.js, port 3000)
   │       ├─ 浏览全量历史档案 / 全屏高清缩放
   │       ├─ 在线日期区间抓取与实时日志监控
   │       └─ 多模态 AI 汇稿 & Prompt 微调实验室 (data/digest_prompts.json)
   │
   ├──▶ 外网静态构建 (npm run build:public -> dist-public/)
   │       ├─ 仅导出 PUBLIC_SINCE_DATE (1926-11-29) ~ today100 日期
   │       ├─ cwebp 压缩生成 480w/1280w WebP + SEO + _headers + today.json
   │       └─ npm run cf:deploy ──▶ Cloudflare Workers + bainian.today
   │
   └──▶ 社媒 Bot 对接
           ├─ 本地 MCP 客户端: npm run mcp (src/mcp/server.js)
           └─ 远程 HTTP Bot: GET https://bainian.today/today.json
```

---

## 目录结构

```text
├── package.json
├── wrangler.jsonc                # Cloudflare Workers Static Assets & 自定义域名配置
├── .env.example                  # 环境变量示例（复制为 .env 后使用）
├── .gitignore
├── config/
│   └── selectors.js              # 双数据源 API、页面选择器与高清图拦截配置
├── data/
│   ├── timeline.json             # 1911–1949 历史节点队列与抓取状态
│   └── digest_prompts.json       # （可选）内网实验室保存的自定义 Prompt 模板
├── docs/
│   └── mcp-and-bot-guide.md      # MCP 客户端配置、HTTP JSON 说明与社媒 Bot Prompt 模板
├── src/
│   ├── auth.js                   # 国图 SSO / 近代史平台手动登录并保存 ./auth/state.json
│   ├── index.js                  # CLI 抓取调度入口（--date / --from / --to / --today-100）
│   ├── scraper.js                # 双源高清版面抓取、IIIF Manifest 解析与断点续传
│   ├── summarizer.js             # 多模态大模型读图摘要、跨报汇稿与 Prompt 模板管理
│   ├── cover-prompt.js           # 小红书 3:4 复古封面生图 Prompt 生成器与关键词提取
│   ├── cover-generator.js        # 小红书 3:4 封面图生成（API / 本地报刊底纹渲染双模式）
│   ├── daily-job.js              # 每日自动生产流水线（抓报 -> 汇稿 -> 生图 -> 构建部署）
│   ├── server.js                 # 内网 Web 工作台与管理 API（仅内网使用，默认 3000 端口）
│   ├── utils.js                  # 公元/民国纪年换算、延迟重试、文件魔数识别等工具
│   ├── public-site/
│   │   ├── build.js              # 纯静态站点打包器（输出至 dist-public/）
│   │   ├── media.js              # cwebp / sips 增量生成缩略图与高清阅览图
│   │   └── render.js             # 外网 SSR HTML / JSON-LD / Sitemap / RSS / today.json 渲染
│   ├── cloudflare/
│   │   └── worker.js             # Cloudflare 边缘 Worker（www 301 跳转、/api 拦截、安全头）
│   └── mcp/
│       └── server.js             # 标准 MCP (stdio) 服务（为外部 Bot 提供今日汇总与配图包）
├── web/
│   ├── index.html                # 内网工作台页面（含抓取控制台与 Prompt 实验室）
│   ├── app.js                    # 内网工作台前端逻辑
│   └── styles.css                # 民国报刊风格样式
└── README.md
```

---

## 快速开始

### 1. 环境要求与安装

要求 **Node.js >= 18.0.0**（推荐内置 `cwebp` 以获得最佳 WebP 压缩率，macOS 可通过 `brew install webp` 安装）：

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

### 2. 配置环境变量 (`.env`)

在 `.env` 中按需填写多模态大模型配置（支持 **Google Gemini 原生接口** 或 **OpenAI 兼容 Vision 接口**如 DeepSeek）：

```env
# 方式 A：原生 Google Gemini
LLM_PROVIDER=auto
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# 方式 B：OpenAI 兼容接口（例如 DeepSeek）
# LLM_PROVIDER=openai
# LLM_API_KEY=your_api_key_here
# LLM_BASE_URL=https://api.deepseek.com
# LLM_MODEL=deepseek-flash

# 公网发布规则（1926-11-29 起逐日公开）
PUBLIC_SITE_URL=https://bainian.today
PUBLIC_SINCE_DATE=1926-11-29
PUBLIC_UNTIL_TODAY_100=true
```

### 3. 登录史料平台（可选）

两个数据源的公开民国报刊通常可免登录直采（`REQUIRE_AUTH=false`）。如需保存登录态：

```bash
npm run auth                            # 登录中国国家图书馆 (sso1.nlc.cn)
npm run auth -- --source modernhistory  # 或登录抗战与近代文献平台
```

---

## 抓取与多模态汇稿 CLI

```bash
# 抓取 timeline.json 中待处理的节点
npm start

# 「百年前的今天」一键日更（自动取当天减 100 年，抓《申报,大公报,益世报》第 1-4 版）
node src/index.js --today-100

# 提前备稿未来 7 天（百年前的今天起连续 7 天，每报第 1-4 版）
node src/index.js --today-100 --days 7

# 手动指定日期、报纸、版次与数据源
node src/index.js --date 1926-11-29 --paper 申报,大公报,益世报 --editions 1-4
node src/index.js --date 1919-05-05 --paper 益世报 --source nlc

# 生成跨报《百年前的今天》每日汇总稿（xiaohongshu / x）
node src/summarizer.js --digest 1926-11-29 --style xiaohongshu
node src/summarizer.js --digest 1926-11-29 --style x

# 为当日每张图片单独生成速览
node src/summarizer.js --date 1926-11-29
```

---

## 内网运营工作台（`npm run web`）

启动内网工作台（默认监听 `0.0.0.0:3000`，仅建议在内网环境访问）：

```bash
npm run web
# 或指定端口：node src/server.js --port 3000
```

工作台核心能力：
- **「百年前的今天」日更工作台**：自动计算百年前当日，一键抓取今日 1–4 版、备稿未来 7 天、生成/查看/复制当日汇总 Markdown。
- **每日汇总 Prompt 微调 & 试跑实验室**：
  - 支持对 `System Prompt`、`User Prompt` 模板（`xiaohongshu` / `x`）、送图上限与 `Temperature` 进行人肉微调；
  - 实时预览当前选版清单（优先第 2、3 版时政要闻，兼顾第 1 版报头广告）；
  - **试跑测试默认仅预览、不覆盖已发布汇总稿**，对比渲染效果与 Markdown 原文满意后可一键「保存为默认 Prompt」或「采纳覆盖正式汇总稿」。
- **在线抓取控制台 & 实时监控**：自定义时间段（最多 62 天）、多选报刊与版次，实时进度条与彩色日志流。
- **全量馆藏阅览**：涵盖 `1911–1949` 全部已抓历史节点，支持编年时间轴 / 画廊视图切换与无损缩放灯箱。

---

## 公网站点构建与 Cloudflare 部署（`bainian.today`）

外网站点已完全迁移至 **Cloudflare Workers Static Assets**，无需保留本地外网 Node 服务。

### 核心发布策略与特性
- **逐日发布隔离**：通过 `PUBLIC_SINCE_DATE=1926-11-29` 和 `PUBLIC_UNTIL_TODAY_100=true`，公网仅从 `1926-11-29` 开始记录并公开到“今日对应的百年前的今天”为止，此前历史资料及未来 7 天预抓备稿自动留在内网。
- **极限加载与缓存**：原图转码为 `480px` 缩略图与 `1280px` 高清阅览 WebP（体积缩减约 90%+）；[`src/public-site/build.js`](src/public-site/build.js) 自动生成 `_headers` 对 `/media/*` 设置一年不可变缓存，并通过 `run_worker_first: ["/*", "!/media/*"]` 让全部图片流量走免费边缘直出。
- **SEO 与安全防护**：内联关键 CSS、OpenGraph / Twitter Meta、JSON-LD (`WebSite` / `NewsArticle` / `BreadcrumbList`)、`sitemap.xml`、`feed.xml`；[`src/cloudflare/worker.js`](src/cloudflare/worker.js) 强制将 `www.bainian.today` 301 重定向至 `https://bainian.today`，并拦截 `/api/*` 返回 `404`。
- **图文对照阅读**：正文提及 `《大公报》第2版` 等出处时自动转为可点击按钮，直接弹出对应原报高清缩放灯箱（支持 PC 滚轮/拖拽、手机双指捏合/双击放大）。

### 构建与部署命令

```bash
# 1. 仅构建纯静态站点产物至 dist-public/
npm run build:public

# 2. 本地模拟 Cloudflare Workers 运行时预览（wrangler dev）
npm run cf:dev

# 3. 首次登录授权 Cloudflare（也可在 .env 中设置 CLOUDFLARE_API_TOKEN）
npm run cf:login

# 4. 一键构建并部署上线到 https://bainian.today
npm run cf:deploy
```

---

## MCP 服务与外部社媒 Bot 对接

详见完整指南：[docs/mcp-and-bot-guide.md](docs/mcp-and-bot-guide.md)。

- **本地 MCP Server (`npm run mcp`)**：基于 `@modelcontextprotocol/sdk` 实现标准 stdio MCP 服务，提供：
  - `get_today_digest`：获取当天（或指定日期）的完整汇总、备选标题、导语、原报高清图 URL 与详情页链接；
  - `get_social_post_pack`：按 `xiaohongshu` / `weibo` / `wechat` / `x` / `jike` 打包含平台写作规则与精选配图的素材包；
  - `list_available_digests`：列出已有汇总日期；
  - Resource：`bainian://today/digest`。
- **公网只读 JSON 接口（免 MCP 直连）**：
  - 当日最新汇总：`https://bainian.today/today.json`
  - 单日归档汇总：`https://bainian.today/day/1926-11-29/digest.json`

### 每日运营 SOP（含 AGY 每日 00:00 自动任务）

已通过 AGY Automations 配置**每天凌晨 00:00 定时自动执行**：
1. 运行 `node src/daily-job.js --no-cover --no-deploy` 自动抓取当日“百年前的今天”1–4 版并生成汇总稿与当日 `xhs_cover_prompt`（若已有则自动跳过重复抓/写）；
2. 调用 AGY `image-generator` 按当日 `xhs_cover_prompt` 生成 3:4 小红书封面图存为 `output/<date>_小红书头图.png`（异常时自动回退 `node src/cover-generator.js`）；
3. 运行 `npm run cf:deploy` 将当日日报、原报影印、封面头图与 `/today.json` 发布上线至 `https://bainian.today`；
4. 社媒 Bot 通过 MCP 或 `https://bainian.today/today.json` 拉取当日图文包（含 `xhs_cover_image_url`）并分发到各平台。

手动单步命令参考：
```bash
npm run cover-prompt -- --date 1926-11-29   # 查看/生成当日小红书生图 Prompt
npm run cover -- --date 1926-11-29          # 生成当日 3:4 小红书封面图
npm run daily -- --no-deploy                # 手动执行抓报+汇稿+生图流水线（不部署）
```

---

## 双数据源覆盖与防坑机制

默认 `LIBRARY_SOURCE=auto` 路由策略：
- **《益世报》《华北日报》《新华日报》《大刚报》**：优先尝试国家图书馆 `read.nlc.cn` 获取超高清扫描原图；若该日期国图未收录，自动无缝回退至 `modernhistory.org.cn`。
- **《申报》《大公报》《中央日报》《晨报》等 1,200 余种报刊**：通过 `modernhistory.org.cn` 解析 `fileCode`、日期目录与 IIIF 2.0 Manifest。

关键实测保障：
1. **精准锁定页次**：`modernhistory.org.cn` 优先读取 IIIF Manifest `sequences[0].canvases`；`read.nlc.cn` 自动过滤横版副刊（`Z01.jpg`）并按纯数字编号排序锁定 `001.jpg`、`002.jpg` 等。
2. **IIIF 限额自适应**：自动读取目标页 `info.json` 的 `width`、`height` 与 `maxArea`，按最大不触发 HTTP 403 的合法宽度下载原图。
3. **馆藏缺失快速跳过 (`ArchiveNotFoundError`)**：未创刊、休刊或平台未收录时立即记录 `unavailable_papers` 并继续同日其他报纸。
4. **扩展配置**：可在 [config/selectors.js](config/selectors.js) 的 `modernhistory.paperAliases` 中补充报纸 `fileCode` 或调整 DOM 选择器。
