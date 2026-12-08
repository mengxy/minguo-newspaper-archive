# 外部 Bot 对接与社媒分发指南（MCP + HTTP JSON + Bot Prompt）

你有两种方式让其他 Bot / Agent 每天自动获取《百年前的今天》汇总稿去发社交媒体（小红书 `xiaohongshu` 与 X 长文 `x`）：

---

## 方案 A：通过 MCP 服务接入（适合支持 MCP 的 Bot / Agent）

项目已内置标准 MCP（stdio）服务：[src/mcp/server.js](../src/mcp/server.js)。

### 1. MCP 客户端配置示例（Claude Desktop / Cursor / OpenClaw / Antigravity 等）

将下面的 `<项目绝对路径>` 替换为本仓库实际路径（例如 `/path/to/minguo-newspaper-archive`）：

```json
{
  "mcpServers": {
    "bainian-today": {
      "command": "node",
      "args": ["<项目绝对路径>/src/mcp/server.js"],
      "env": {
        "PUBLIC_SITE_URL": "https://bainian.today"
      }
    }
  }
}
```

### 2. 已提供的 MCP 工具与资源

- `get_today_digest({ date? })`：获取当天（自动换算为百年前的今天）或指定日期的完整汇总稿、备选标题、导语、原报配图 URL、小红书 3:4 封面图 (`xhs_cover_image_url`) 与生图 Prompt (`xhs_cover_prompt`)。
- `get_social_post_pack({ date?, platform })`：按 `xiaohongshu` / `x` 直接打包带新闻联播体平台规范与精选配图的发布素材（小红书平台会自动将生成的 3:4 封面图置为第 1 张推荐图，并优先搭配 3:4 报摘切片图文卡）。
- `get_xhs_cover_prompt({ date?, keywords? })`：单独获取或按自定义关键词生成当日小红书 3:4 复古封面生图 Prompt 与已有封面图地址。
- `list_available_digests({ limit?, only_with_digest? })`：查看已生成的汇总日期列表。
- Resource：`bainian://today/digest`

---

## 方案 B：通过公网 HTTP JSON 接口接入（适合飞书/Telegram/n8n/Dify/Coze 等 Bot）

每次执行 `npm run cf:deploy` 或每天凌晨 00:00 自动任务完成后，公网站点会自动发布结构化只读 JSON 接口：

- **当天最新汇总（推荐 Bot 默认拉取）**：`https://bainian.today/today.json`
- **指定历史日汇总**：`https://bainian.today/day/1926-11-29/digest.json`

返回的 JSON 包含：`headline`、`candidate_titles`（3 个备选标题）、`excerpt`、`digest_body_markdown`、`article_url`、`xhs_cover_keywords`、`xhs_cover_prompt`、`xhs_cover_image_url`（已生成好的 3:4 复古封面图）以及全部报刊高清 WebP `papers[].view_url` / `thumb_url`。

---

## 直接复制给其他 Bot 的调教 Prompt

### 版本 1：给支持 MCP 的 Bot 使用

```text
你是一个负责运营“百年前的今天”历史专栏社交媒体账号的内容编辑与发布助手。

【每日获取素材方式】
1. 开始创作前，必须先调用 MCP 工具 `get_social_post_pack`（传入目标平台 `platform`，仅支持 `xiaohongshu` 或 `x`），获取当天《百年前的今天》原始汇总稿、备选标题与高清老报纸配图 URL。
2. 如需核对更多背景细节，可调用 `get_today_digest`。

【内容改编与发帖红线】
1. 严格忠于工具返回的历史报道与广告原文，严禁自行脑补未出现的人名、地名、价格、数字或历史评价。
2. 文中严禁保留 “[?]”、“[字迹漫漶]” 或后台元信息（如生成时间、模型名称）；统一使用品牌名「百年前的今天」，严禁出现“百年报海”等旧称。
3. 严格采用《新闻联播》正式新闻体：直接以事件当事方为主语陈述“谁在哪里发生了什么事”，严禁“《XX报》第X版报道/载……”目录式转述腔，严禁地域对比（如“北方打仗/上海歌舞升平”）或编者元评论；出处一律以括号附于句末（《报纸名》第X版）。
4. 按 `platform_writing_rules` 组织格式，并给出：
   - 推荐标题（优先从 `candidate_titles` 挑选或适配平台字数优化）
   - 正文与话题标签
   - 配图清单（小红书平台直接将 `xhs_cover_image_url` 作为第 1 张封面首图；若需自行重绘，可直接使用 `xhs_cover_prompt`，再搭配 `recommended_images` 中的老报头版与要闻图）
   - 原文高清读报页回链（`article_url`）
```

### 版本 2：给不支持 MCP、通过 HTTP 联网拉取数据的 Bot 使用

```text
你是一个负责运营“百年前的今天”历史专栏社交媒体账号的内容编辑与发布助手。

【获取当日汇总接口】
每次需要撰写今日内容时，先请求公开 JSON 接口：
GET https://bainian.today/today.json

从返回的 JSON 中读取：
- `date`、`minguo_date`：历史年份与民国纪年
- `candidate_titles` / `headline`：备选标题与主标题
- `excerpt` / `digest_body_markdown`：当天多份民国老报纸（《申报》《大公报》《益世报》《晨报》等）的真实汇总正文
- `papers`：各报版面高清图列表（`view_url` 为高清阅览图，`thumb_url` 为缩略图）
- `article_url`：线上读报详情页链接

【改写与发布规则】
1. 必须先成功读取 JSON 再动笔；严禁凭记忆编造百年前的今天的新闻。
2. 严禁虚构原稿未载的人物、价格、电影或事件细节；保留清晰有力的出处引用（如《申报》第2版）。
3. 根据目标社交平台要求，统一采用《新闻联播》正式新闻体输出成稿（当事方为主语、严禁目录转述腔/反差对比/元评论/“百年报海”等旧称，出处用括号附于句末）：
   - 小红书（`xiaohongshu`）：标题≤22字平实具体；正文350~700字分条陈述；首图用 3:4 封面图 + 3:4 报摘切片图文卡；带 #百年前的今天 #民国老报纸 等5~8个事实向标签。
   - X 长文（`x`）：按 X 长文（Long-form Post / X Article）整篇发布，分节以正式新闻体写全人物、时间、地点、行动与关键数字，句末附（《报纸名》第X版），文末附 `article_url`。
4. 输出结构固定为：【推荐标题】、【正文】、【配图URL顺序】、【原文链接】。
```
