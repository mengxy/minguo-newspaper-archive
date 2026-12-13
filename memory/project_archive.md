---
name: 从报纸采集到公网发布
description: 追踪原图、内网备稿和公开静态文件的流向。
type: project
---

# 从报纸采集到公网发布

## 采集与分发路径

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

## 内网工作台

工作台核心能力：
- **「百年前的今天」日更工作台**：自动计算百年前当日，一键抓取今日 1–4 版、备稿未来 7 天、生成/查看/复制当日汇总 Markdown。
- **每日汇总 Prompt 微调 & 试跑实验室**：
  - 支持对 `System Prompt`、`User Prompt` 模板（`xiaohongshu` / `x`）、送图上限与 `Temperature` 进行人肉微调；
  - 实时预览当前选版清单（优先第 2、3 版时政要闻，兼顾第 1 版报头广告）；
  - **试跑测试默认仅预览、不覆盖已发布汇总稿**，对比渲染效果与 Markdown 原文满意后可一键「保存为默认 Prompt」或「采纳覆盖正式汇总稿」。
- **在线抓取控制台 & 实时监控**：自定义时间段（最多 62 天）、多选报刊与版次，实时进度条与彩色日志流。
- **全量馆藏阅览**：涵盖 `1911–1949` 全部已抓历史节点，支持编年时间轴 / 画廊视图切换与无损缩放灯箱。

## 静态资源与访问边界

外网站点已完全迁移至 **Cloudflare Workers Static Assets**，无需保留本地外网 Node 服务。

### 核心发布策略与特性
- **逐日发布隔离**：通过 `PUBLIC_SINCE_DATE=1926-11-29` 和 `PUBLIC_UNTIL_TODAY_100=true`，公网仅从 `1926-11-29` 开始记录并公开到“今日对应的百年前的今天”为止，此前历史资料及未来 7 天预抓备稿自动留在内网。
- **极限加载与缓存**：原图转码为 `480px` 缩略图与 `1280px` 高清阅览 WebP（体积缩减约 90%+）；[`src/public-site/build.js`](../src/public-site/build.js) 自动生成 `_headers` 对 `/media/*` 设置一年不可变缓存，并通过 `run_worker_first: ["/*", "!/media/*"]` 让全部图片流量走免费边缘直出。
- **SEO 与安全防护**：内联关键 CSS、OpenGraph / Twitter Meta、JSON-LD (`WebSite` / `NewsArticle` / `BreadcrumbList`)、`sitemap.xml`、`feed.xml`；[`src/cloudflare/worker.js`](../src/cloudflare/worker.js) 强制将 `www.bainian.today` 301 重定向至 `https://bainian.today`，并拦截 `/api/*` 返回 `404`。
- **图文对照阅读**：正文提及 `《大公报》第2版` 等出处时自动转为可点击按钮，直接弹出对应原报高清缩放灯箱（支持 PC 滚轮/拖拽、手机双指捏合/双击放大）。

## 日更入口

[定时脚本](../scripts/daily-cron.sh) 加锁后运行 [daily-job.js](../src/daily-job.js)。具体调度时间由运行环境决定。

早期 AGY 方案由外部任务在每天 00:00 串联以下步骤，和脚本入口分开记录。

1. 运行 `node src/daily-job.js --no-cover --no-deploy` 自动抓取当日“百年前的今天”1–4 版并生成汇总稿与当日 `xhs_cover_prompt`（若已有则自动跳过重复抓/写）；
2. 调用 AGY `image-generator` 按当日 `xhs_cover_prompt` 生成 3:4 小红书封面图存为 `output/<date>_小红书头图.png`（异常时自动回退 `node src/cover-generator.js`）；
3. 运行 `npm run cf:deploy` 将当日日报、原报影印、封面头图与 `/today.json` 发布上线至 `https://bainian.today`；
4. 社媒 Bot 通过 MCP 或 `https://bainian.today/today.json` 拉取当日图文包（含 `xhs_cover_image_url`）并分发到各平台。
