# 百年前的今天 · 民国历史报纸采集与发布系统

基于 **Node.js (ES Modules)**、**Playwright** 与 **Cloudflare Workers Static Assets** 构建的全链路史料工作台与内容发布系统，包含四大核心模块：

1. **双源高清史料采集引擎**：自动路由 **抗日战争与近代中日关系文献数据平台 (`modernhistory.org.cn`)** 与 **中国国家图书馆 (`read.nlc.cn`, `searchType=60`)**，精准定位真头版与内页（1–6 版），支持区间抓取与断点续传。
2. **内网采编与归档工作台 (`npm run web`，3000 端口)**：保存 `1911–1949` 全量历史节点与提前备稿资料；集成在线区间抓取监控、「百年前的今天」运营台以及 **每日汇总 Prompt 微调 & 试跑实验室**。
3. **外网公众阅读站 (`https://bainian.today`，Cloudflare Workers Static Assets)**：与内网完全隔离的纯静态只读站点。默认仅公开 **`1926-11-29` 起至今日对应“百年前的今天”** 的日报（此前节点与未来预抓稿仅作内网资料留存），内置 WebP 双档极速压缩、SSR SEO、原文引用点击直达原报灯箱与边缘缓存。
4. **Bot 与社媒分发接口 (`npm run mcp` + `/today.json`)**：内置标准 MCP Server 与公网只读 JSON 接口，方便其他 AI Bot 每日拉取图文素材并改编发往小红书、微博、公众号、X、即刻等平台。

---

[项目知识索引](memory/MEMORY.md) · [协作规则](docs/AGENTS.md)

## 系统架构与内外隔离设计

见[数据流与公开范围](memory/project_archive.md)。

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

见[内网工作台功能与试跑行为](memory/project_archive.md)。

---

## 公网站点构建与 Cloudflare 部署（`bainian.today`）

见[发布策略、缓存与访问边界](memory/project_archive.md)。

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

### 每日运营

见[日更入口和早期 AGY 流程](memory/project_archive.md)。

手动单步命令参考：
```bash
npm run cover-prompt -- --date 1926-11-29   # 查看/生成当日小红书生图 Prompt
npm run cover -- --date 1926-11-29          # 生成当日 3:4 小红书封面图
npm run daily -- --no-deploy                # 手动执行抓报+汇稿+生图流水线（不部署）
```

---

## 双数据源覆盖与防坑机制

见[双源路由与抓取注意事项](memory/reference_sources.md)。
