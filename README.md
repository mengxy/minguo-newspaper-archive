# 百年前的今天 · 民国历史报纸采集、OCR 编目与发布系统

[![Live Site](https://img.shields.io/badge/Live-bainian.today-1b52a4)](https://bainian.today/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933)](https://nodejs.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Deploy-Cloudflare%20Workers-f38020)](https://workers.cloudflare.com/)

基于 **Node.js (ES Modules + 内置 `node:sqlite`)**、**Playwright**、**本地 PaddleOCR-VL 1.8（`PP-DocLayoutV4` + MLX）** 与 **Cloudflare Workers Static Assets** 构建的民国历史报纸（1911–1949）全链路采集、全版原文编目、精准剪报切片与公网发布系统。

- 在线站点：[https://bainian.today/](https://bainian.today/)（含历史互动舆图 `/map/` 与公网只读接口 `/today.json`）
- 延伸文档：[项目知识索引](memory/MEMORY.md) · [协作规则](docs/AGENTS.md) · [双数据源防坑说明](memory/reference_sources.md)

---

## 核心架构与近期重要演进

系统已完成从「缩略图 VLM 摘要 + 全视觉切片」向「**本地高精度版面 OCR → 坐标复用零视觉切片 → 全量结构化 SQLite 史料库 → 跨日事件发生日归档**」的四层解耦架构升级：

```text
双源高清原报扫描图（12–50 MP 竖排繁体）
        │
        ▼
[阶段一] 本地 PaddleOCR-VL 1.8（PP-DocLayoutV4 版面检测 + MLX 8bit 识别，支持自动回退云端 VLM）
        ├──► output/<date>_版面文字.json（全版繁体原文，单版均值 ~6,000 字）
        └──► public-cache/ocr-layout/<date>/*.json（四点多边形 + bbox_1000 + 阅读顺序）
                      │
          ┌───────────┴───────────────────────────────┐
          ▼                                           ▼
[阶段三] 全版结构化文章编目 + SQLite 索引       [阶段 2.5] v3 原报精准切片定位
  • 按 block_ids 归并 7 类文章（不改写原文）      • 纯文本块匹配优先，干净命中 0 视觉调用
  • OpenCC 繁转简归一实体 + CJK bigram FTS5      • 仅粘连/超大/高重叠块走局部视觉精修
  • 落盘每版 JSON 真源 + archive.sqlite          • 无 layout 缓存时回退 2200px + 2×2 瓦片
          │                                           │
          ▼                                           │
[阶段二] 按事件发生日（event_date）跨日汇稿 ◄──────────┘
  • T~T+2 前瞻抓取 + 跨日查库召回滞后电讯
  • 历史年表防漏核验 + 14 天语义去重
          │
          ▼
[发布层] 内网工作台 (:3000) / 外网纯静态站 (bainian.today, Cloudflare Workers)
```

### 重要架构变化清单

1. **阶段一 OCR 引擎升级：接入本地 PaddleOCR-VL 1.8（`PP-DocLayoutV4` + MLX 8bit）**
   - 新增 `scripts/paddleocr-vl-ocr.py` 与 `src/paddleocr-vl.js`，替代原先“1280px 缩略图喂云端 VLM 做摘要式转录”的方案。
   - 采用双 venv 隔离与单批次临时拉起 `mlx_vlm.server`（批处理完成后按进程组自动回收，平时零常驻内存），内置 `repetition_penalty=1.05`、尾部退化复读与伪 LaTeX 公式清洗。
   - 支持 `OCR_ENGINE=auto|paddleocr-vl|vlm`：缺失本地环境或单页失败时自动平滑回退原有云端 VLM。
   - **实测效果**：同版面转录字符量从旧版均 ~600 字提升至 ~6,000 字（约 10–11 倍），完整保留小栏电讯、商业物价与启事原文，同时零成本落盘全版区块坐标缓存 `ocr-layout`。
2. **阶段 2.5 切片定位升级（v3：OCR-layout 坐标优先）**
   - 改造 `src/summarizer.js` 切片定位主链路，优先复用阶段一 `ocr-layout/*.json` 坐标，通过纯文本轻量模型一页一次将新闻条目映射到 `block_ids`。
   - **干净命中**（面积占比 ≤ 35%、非零散多块、同版不同条目 IoU ≤ 0.65）直接计算块并集进入居中安全裁切（`v3_ocr_layout`），**完全跳过整版视觉定位、2×2 瓦片重搜、上下文精修与双框终审（0 视觉模型调用）**。
   - **疑难块**（多条粘连、跨栏大块、同版高重叠）以块并集为初框进入局部上下文视觉精修（`v3_layout_refined`）；仅老版面或极少数未命中条目回退 `v2_context_centered` 完整视觉链路。
   - **实测效果**：199 条切片实跑中 OCR-layout 总命中率 96.5%，其中 **67.3% 实现零视觉调用直出**。
3. **阶段三新增：全版文章结构化编目 + SQLite CJK FTS5 史料库**
   - 新增 `src/article-catalog.js`、`src/archive-db.js`、`src/zh-normalize.js`（引入 `opencc-js` 与 Node.js 内置 `node:sqlite`）。
   - 基于 `ocr-layout` 的 `block_ids` 将单版全部内容归并为 `news` / `telegram` / `editorial` / `notice` / `ad` / `market_quote` / `serial` 7 类结构化文章，**严格保留原始繁体正文（不改写）**，附带精确 `bbox_1000`、版面物理权重、事件发生日与电讯滞后天数。
   - 落盘每版 JSON 源真相，并构建可一键全量重建的 `archive.sqlite`（含 OpenCC 繁转简归一化实体表与自定义 CJK bigram FTS5 分词索引，单日事件检索与中文关键词检索均为毫秒级）。
4. **阶段二新增：按事件发生日（`event_date`）跨日查库与滞后电讯召回**
   - 升级 `src/knowledge.js` 与 `src/daily-job.js`：民国电讯普遍存在 1–7 天见报滞后，新增 `T~T+2` 前瞻窗口抓取、`knowledge-v4-archive` 按 `event_date` 跨日查库（最大滞后窗口可配）、历史年表锚定防漏与 14 天跨日语义去重。
5. **统一模型路由与公站 SEO / 观测能力增强**
   - 全链路支持原生 Google Gemini、OpenAI 兼容接口及本地网关（如 Magpie `MAGPIE_BASE_URL`），并支持文本、推理校对、切片定位、局部精修与终审按阶段独立配置模型。
   - 公站 `src/public-site/` 补齐民国历史交互舆图 `/map/`、GSC 索引治理、GitHub 仓库入口与 Cloudflare Web Analytics 可选接入。

---

## 目录结构

```text
├── package.json
├── wrangler.jsonc                # Cloudflare Workers Static Assets & 自定义域名配置
├── .env.example                  # 环境变量配置示例（复制为 .env 后使用）
├── config/
│   └── selectors.js              # 双数据源 API、页面选择器与高清图拦截配置
├── data/
│   ├── timeline.json             # 1911–1949 历史节点队列与抓取状态
│   └── digest_prompts.json       # （可选）内网实验室保存的自定义 Prompt 模板
├── scripts/
│   ├── paddleocr-vl-ocr.py       # 本地 PaddleOCR-VL 1.8 批量 OCR Worker（PP-DocLayoutV4 + MLX）
│   ├── clip-image.py             # 高清原报切片与居中安全裁切脚本
│   ├── enhance-scan.py           # 扫描件清晰度/对比度预处理脚本
│   ├── generate-month.js         # 按月批量预生成脚本
│   ├── build-china-map-geo.js    # 民国省域/军阀势力底图 GeoJSON 构建
│   └── build-base-areas-geo.js   # 历史根据地精细县域轮廓构建
├── src/
│   ├── auth.js                   # 国图 SSO / 近代史平台手动登录并保存 ./auth/state.json
│   ├── index.js                  # CLI 抓取调度入口（--date / --from / --to / --today-100）
│   ├── scraper.js                # 双源高清版面抓取、IIIF Manifest 解析与断点续传
│   ├── paddleocr-vl.js           # Node 侧 PaddleOCR-VL 1.8 批量调度与 layout 缓存管理
│   ├── summarizer.js             # 阶段一转录调度、v3 OCR-layout 优先切片定位、跨报汇稿与 Prompt 管理
│   ├── article-catalog.js        # 单版全量文章结构化编目 CLI 与管道（npm run catalog）
│   ├── archive-db.js             # SQLite（node:sqlite）史料索引、CJK bigram FTS5 与跨日查询
│   ├── zh-normalize.js           # OpenCC 繁转简实体与检索词归一化
│   ├── knowledge.js              # 历史年表锚定、跨日 event_date 查库与 14 天语义去重
│   ├── proofreader.js            # 历史事实与文风校对模块
│   ├── clipper.js                # 切片几何计算与 Python 裁切桥接
│   ├── image-enhance.js          # 原报扫描件增强缓存管理
│   ├── cover-prompt.js           # 3:4 复古封面生图 Prompt 与关键词提取
│   ├── daily-job.js              # 每日自动生产流水线（前瞻抓报 -> 编目/汇稿 -> 切片 -> 构建部署）
│   ├── server.js                 # 内网 Web 工作台与管理 API（默认 3000 端口）
│   ├── utils.js                  # 公元/民国纪年换算、延迟重试、文件魔数识别等工具
│   ├── public-site/
│   │   ├── build.js              # 纯静态站点打包器（输出至 dist-public/）
│   │   ├── media.js              # cwebp / sips 增量生成缩略图与高清阅览图
│   │   ├── map.js / map-geo.js   # 民国历史动态舆图（/map/）与首页「左图右史」数据引擎
│   │   └── render.js             # 外网 SSR HTML / JSON-LD / Sitemap / RSS / today.json 渲染
│   └── cloudflare/
│       └── worker.js             # Cloudflare 边缘 Worker（www 301 跳转、/api 拦截、安全头）
├── web/
│   ├── index.html                # 内网工作台页面（抓取控制台、拆条校审与 Prompt 实验室）
│   ├── app.js                    # 内网工作台前端逻辑
│   └── styles.css                # 民国报刊风格样式
└── README.md
```

---

## 快速开始

### 1. 环境要求与安装

- **Node.js >= 22.5**（`src/archive-db.js` 使用内置 `node:sqlite`；若关闭 SQLite 索引可兼容更低版本）
- 推荐安装 `cwebp`（macOS：`brew install webp`）以获得最佳静态站 WebP 压缩率
- 如需启用本地 **PaddleOCR-VL 1.8**（Apple Silicon Mac），准备独立的 Paddle Python 环境与 MLX Python 环境并在 `.env` 中指定路径；未配置时自动回退云端 VLM

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

### 2. 配置环境变量 (`.env`)

核心配置项均已在 `.env.example` 中提供完整注释，常用组合如下：

```env
# 方式 A：统一经本地 OpenAI 兼容网关（如 Magpie）路由多厂商模型
LLM_PROVIDER=openai
MAGPIE_BASE_URL=http://127.0.0.1:3425
LLM_BASE_URL=http://127.0.0.1:3425/v1
LLM_API_KEY=magpie
LLM_MODEL=auto/deepseek-flash
KNOWLEDGE_MODEL=auto/deepseek-v4-pro

# 方式 B：直连 Google Gemini 或 OpenAI 兼容 API
# LLM_PROVIDER=auto
# GEMINI_API_KEY=your_gemini_api_key_here
# GEMINI_MODEL=gemini-2.5-flash

# 阶段一本地 OCR（可选：PaddleOCR-VL 1.8 = PP-DocLayoutV4 + MLX 8bit）
OCR_ENGINE=auto
# OCR_PADDLE_PYTHON=/path/to/paddle-venv/bin/python
# OCR_MLX_PYTHON=/path/to/mlx-venv/bin/python
# OCR_PADDLE_MODEL=mlx-community/PaddleOCR-VL-1.8-8bit

# 阶段 2.5 切片定位（默认优先复用本地 ocr-layout，干净命中零视觉调用）
NEWS_CLIP_LAYOUT_FIRST=1
NEWS_CLIP_LAYOUT_SKIP_SANITY=1

# 阶段三 SQLite 史料库与跨日 event_date 查库
KNOWLEDGE_USE_ARCHIVE_DB=1
ARCHIVE_EVENT_MAX_LAG_DAYS=10

# 公网发布规则（1926-11-29 起逐日公开至今日对应的“百年前的今天”）
PUBLIC_SITE_URL=https://bainian.today
PUBLIC_SINCE_DATE=1926-11-29
PUBLIC_UNTIL_TODAY_100=true
```

### 3. 登录史料平台（可选）

两个数据源的公开民国报刊通常可免登录直采（`REQUIRE_AUTH=false`）。如需保存登录态：

```bash
npm run auth                            # 登录中国国家图书馆 (sso1.nlc.cn)
npm run auth -- --source modernhistory  # 或登录抗日战争与近代中日关系文献数据平台
```

---

## 常用 CLI 命令

### 抓取、OCR、编目与切片

```bash
# 「百年前的今天」一键抓报（默认取当天减 100 年）
node src/index.js --today-100
node src/index.js --today-100 --days 7   # 提前备稿未来 7 天

# 手动指定日期、报纸、版次与数据源
node src/index.js --date 1926-12-15 --paper 申报,大公报,益世报 --editions 1-4
node src/index.js --date 1919-05-05 --paper 益世报 --source nlc

# 阶段一：执行单日版面 OCR 转录（自动优先本地 PaddleOCR-VL 1.8，落盘 ocr-layout 坐标）
node src/summarizer.js --ocr 1926-12-15

# 阶段三：全版文章结构化编目并写入 SQLite + CJK FTS5 索引
npm run catalog -- --date 1926-12-15
npm run catalog -- --from 1926-12-15 --to 1926-12-31
npm run catalog -- --rebuild-db          # 从每版 JSON 真源一键重建 archive.sqlite
npm run catalog -- --search "孙传芳"      # CJK bigram FTS5 全文检索

# 阶段二 & 2.5：拆条、v3 OCR-layout 切片定位与每日汇稿
node src/summarizer.js --parse-items 1926-12-15
node src/summarizer.js --clip-items 1926-12-15 --only-selected
node src/summarizer.js --digest 1926-12-15 --style x

# 每日全链路流水线（不部署，仅本地跑完抓报/编目/汇稿/切片/静态站构建）
npm run daily -- --no-deploy
```

### 内网工作台（`npm run web`）

```bash
npm run web
# 或指定端口：node src/server.js --port 3000
```

详见[内网工作台功能与试跑行为](memory/project_archive.md)。

### 公网站点构建与 Cloudflare 部署（`bainian.today`）

```bash
npm run build:public   # 仅构建纯静态站点产物至 dist-public/
npm run cf:dev         # 本地模拟 Cloudflare Workers 运行时预览（wrangler dev）
npm run cf:login       # 首次登录授权 Cloudflare（也可配置 CLOUDFLARE_API_TOKEN）
npm run cf:deploy      # 一键构建并部署上线
```

### 公网只读 JSON 接口

- 当日最新汇总：`https://bainian.today/today.json`
- 单日归档汇总：`https://bainian.today/day/1926-12-15/digest.json`

---

## 内外隔离与开源边界说明

- **内网工作台（`src/server.js`）** 与 **外网纯静态站（`dist-public/`）** 物理隔离，外网仅输出静态 HTML / WebP / JSON，不暴露任何管理 API 或密钥。
- 本公开仓专注**民国历史报纸采集、本地 OCR、结构化史料编目、原报切片与公网静态建站核心代码**，不含私有社媒运营自动化脚本与个人运维配置。
