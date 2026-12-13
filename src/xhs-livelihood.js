/**
 * 小红书双轨内容重构生成器（民生为主、政治单帖、场景视觉）：
 * 1. 民生趣味主线（output/<date>_小红书_民生帖.{json,md}）：
 *    - 仅从金融商业、社会民生、广告物价中挖掘贴近普通人生活的趣味切片（物价、彩票、电影、奇闻、启事）
 *    - 生成钩子标题、白话趣味解读、互动提问与 AI 场景插画提示词
 *    - 结合 AI 场景底图（如 output/<date>_小红书民生封面_底图.{jpg,png}）与原报切片渲染 3:4 封面和图文卡
 * 2. 重大历史单帖（output/<date>_小红书_历史单帖.{json,md}）：
 *    - 仅当命中主流史观知识库（knowledge_id 非空且 importance >= 5）时独立生成，与民生帖物理隔离、分日发布
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { launchHeadlessBrowser } from './browser-launch.js';
import { ensureEnhancedScan } from './image-enhance.js';
import {
  callTextLlm,
  getOutputDir,
  loadDateNewsItems,
  normalizeNewsCategory,
} from './summarizer.js';
import {
  ensureDir,
  fileExists,
  getHundredYearsAgoDate,
  isDirectRun,
  logger,
  readJson,
  toMinguoDate,
  writeJsonAtomic,
} from './utils.js';

export const LIVELIHOOD_CATEGORIES = new Set(['社会民生', '广告物价', '金融商业']);

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseJsonObjectFromLlm(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (!objMatch) {
      throw new Error(`LLM 未返回合法 JSON 对象（原始返回前200字：${cleaned.slice(0, 200)}）`);
    }
    try {
      return JSON.parse(objMatch[0]);
    } catch (e) {
      throw new Error(`LLM JSON 解析失败：${e.message}（前200字：${objMatch[0].slice(0, 200)}）`);
    }
  }
}

export function classifyXhsItems(items = []) {
  const list = Array.isArray(items) ? items : [];
  const livelihoodItems = list.filter((it) =>
    LIVELIHOOD_CATEGORIES.has(normalizeNewsCategory(it?.category))
  );
  const majorHistoryItems = list.filter(
    (it) => Boolean(it?.knowledge_id) && Number(it?.importance || 0) >= 5
  );
  return { livelihoodItems, majorHistoryItems };
}

function formatItemsForPrompt(items) {
  return items
    .map((it) => {
      const srcs = (it.sources || [])
        .map((s) => `${s.paper_name}${s.edition || ''}`)
        .join('、');
      return `[${it.id}] (${normalizeNewsCategory(it.category)} | 重要度${it.importance || 3}) ${it.title}\n事实：${it.summary}\n出处：${srcs || '当日报纸'}`;
    })
    .join('\n\n');
}

function buildLivelihoodPrompt(date, minguoDate, livelihoodItems) {
  const systemPrompt = [
    '你是小红书头部历史生活专栏「百年前的今天」的内容主编，擅长从民国老报纸的商业广告、物价行情、娱乐影戏与社会民生里，挖掘让当代年轻人觉得“原来一百年前的人也这样”的有趣故事。',
    '核心原则：',
    '1. **完全聚焦民生与趣味，绝不夹带军阀政治/战事**：不要提北洋军阀调兵、政争、电报往来；只讲普通人的吃穿住行、娱乐消费、赚钱发财、奇闻趣事。',
    '2. **事实严密，禁止编造**：只能基于提供的报纸条目事实展开，不得虚构人名、店名、价格或报纸出处；若做现代购买力粗略换算（如民国一块大洋的参考购买力），必须标明“按当时物价粗略参考/约合”等字样。',
    '3. **高点击钩子 + 强互动结尾**：标题不超过 20 字，用反差感、具体数字或悬念提问吸引点击；正文 260~420 字，分段清爽好读，结尾抛 1 个轻巧的互动问题引导评论。',
    '4. **严格合规**：标题、正文、标签中绝对不能出现任何网址、域名（如 bainian.today）、二维码或“见官网”等引流词。',
  ].join('\n');

  const userPrompt = [
    `日期：${date}（${minguoDate || '民国时期'}）`,
    '',
    '以下是当日报纸中的【民生 / 商业 / 广告】原始条目，请从中挑选 1 个最有画面感、最能引起现代人共鸣的核心主题（可串联 2~3 条相关条目形成一个完整有趣的小故事），严格输出纯 JSON（不要额外解释）：',
    '',
    formatItemsForPrompt(livelihoodItems),
    '',
    '输出 JSON 结构：',
    '{',
    '  "selected_item_ids": ["item_09", "item_12"],',
    '  "hook_title": "不超过20字的小红书高点击标题（如：1926年的今天：1块大洋能抽金表？）",',
    '  "cover_headline_line1": "封面大字第1行（5~7字，如：一块大洋抽金表）",',
    '  "cover_headline_line2": "封面大字第2行（5~8字，如：两万头奖怎么花？）",',
    '  "cover_subtitle": "封面副标题（8~14字，如：百年前冬夜的发财梦与电影院）",',
    '  "cover_scene_prompt": "3:4 vertical vintage gouache-and-ink editorial illustration prompt in English depicting this exact 1926 livelihood scene, warm lighting, rich storytelling details, leaving the upper 35% dark/clean sky or quiet background for Chinese headline overlay, NO text/letters/watermarks/URLs",',
    '  "body": "260~420字小红书正文（分段空行，口语化但有质感，写清具体价格/地点/细节，末尾附1个引导评论的互动问题，严禁出现任何网址或域名）",',
    '  "tags": ["民国生活", "历史冷知识", "百年前的今天", "老报纸"],',
    '  "story_cards": [',
    '    {',
    '      "tag": "卡片角标（4~6字，如：1926消费观）",',
    '      "title": "卡片小标题（10~16字）",',
    '      "highlight": "1个最吸睛的数字或短句（4~10字，如：头奖 20,000 元）",',
    '      "body": "60~110字白话解读，通俗有趣、有生活代入感",',
    '      "source_item_id": "对应的item_id（如 item_09，若为综合总结可为空字符串）",',
    '      "layout": "top-text 或 bottom-text（建议卡片1用top-text、卡片2用bottom-text、卡片3用top-text交替排版）",',
    '      "scene_prompt": "3:4 vertical vintage Chinese gouache-and-ink editorial illustration in English depicting THIS card\'s exact 1926 scene, warm nostalgic palette on aged cream paper, leaving the upper 52% (for top-text) or lower 52% (for bottom-text) as clean soft warm parchment negative space fading smoothly into the detailed illustration in the other half, NO text, NO letters, NO numbers, NO watermarks, NO URLs"',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function buildPoliticsPrompt(date, minguoDate, majorItems) {
  const systemPrompt = [
    '你是历史文献编辑，负责将百年前的重大历史节点整理为客观、平实、符合中国主流史观与历史教材表述的小红书单帖。',
    '铁律：',
    '1. 只陈述已核定条目的客观史实与历史教材共识背景，不作主观煽情、不作现代政治隐喻、不夹带普通民生广告。',
    '2. 正文与标题严禁出现任何网址、域名或引流字样。',
  ].join('\n');

  const userPrompt = [
    `日期：${date}（${minguoDate || '民国时期'}）`,
    '',
    '以下条目命中了主流历史大事节点，请撰写一篇独立的历史单帖（纯 JSON 输出）：',
    '',
    formatItemsForPrompt(majorItems),
    '',
    '输出 JSON 结构：',
    '{',
    '  "selected_item_ids": ["item_01"],',
    '  "hook_title": "不超过20字的庄重历史标题",',
    '  "body": "200~350字客观历史叙事，写清时间、人物、事件与历史脉络，末尾标明报刊出处",',
    '  "tags": ["中国近代史", "历史上的今天", "人文历史"]',
    '}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function findExistingImage(dir, baseName) {
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  for (const ext of exts) {
    const p = path.join(dir, `${baseName}${ext}`);
    if (await fileExists(p)) return p;
  }
  return null;
}

async function findExistingSceneBg(outputDir, date) {
  return findExistingImage(outputDir, `${date}_小红书民生封面_底图`);
}

async function imageFileToDataUrl(filePath) {
  if (!filePath) return '';
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const buf = await fs.readFile(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function buildSceneCoverHtml({ dateBadge, line1, line2, subtitle, bgDataUrl }) {
  const bgStyle = bgDataUrl
    ? `background-image: url("${bgDataUrl}"); background-size: cover; background-position: center;`
    : 'background: radial-gradient(circle at 25% 20%, #24344d 0%, #141d2b 60%, #0d131d 100%);';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px;
    height: 1600px;
    overflow: hidden;
    background: #101722;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
  }
  .canvas {
    position: relative;
    width: 1200px;
    height: 1600px;
    ${bgStyle}
  }
  .top-scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      180deg,
      rgba(10, 15, 24, 0.84) 0%,
      rgba(10, 15, 24, 0.56) 28%,
      rgba(10, 15, 24, 0.10) 48%,
      rgba(10, 15, 24, 0.00) 65%,
      rgba(10, 15, 24, 0.45) 100%
    );
  }
  .header {
    position: relative;
    z-index: 2;
    padding: 64px 72px 0;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 10px 24px;
    border-radius: 999px;
    background: rgba(244, 211, 138, 0.16);
    border: 1.5px solid rgba(244, 211, 138, 0.55);
    color: #f6dfaa;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 28px;
    font-weight: 400;
    letter-spacing: 0.06em;
    margin-bottom: 32px;
  }
  .headline {
    font-family: "Huiwen-mincho", "汇文明朝体", "Songti SC", serif;
    font-size: 98px;
    font-weight: 400;
    line-height: 1.22;
    color: #fff6e2;
    text-shadow: 0 6px 28px rgba(0, 0, 0, 0.65);
    letter-spacing: 0.02em;
  }
  .headline .accent {
    color: #f7c96e;
  }
  .subtitle {
    margin-top: 24px;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 40px;
    font-weight: 400;
    color: rgba(245, 236, 218, 0.94);
    text-shadow: 0 3px 16px rgba(0, 0, 0, 0.65);
    letter-spacing: 0.04em;
  }
  .footer-pill {
    position: absolute;
    left: 72px;
    bottom: 52px;
    z-index: 2;
    padding: 10px 22px;
    border-radius: 10px;
    background: rgba(15, 22, 34, 0.72);
    border: 1px solid rgba(255, 238, 200, 0.28);
    color: #eedcb8;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 26px;
    letter-spacing: 0.08em;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="top-scrim"></div>
    <div class="header">
      <div class="badge">${escapeHtml(dateBadge)}</div>
      <div class="headline">
        <div>${escapeHtml(line1)}</div>
        <div class="accent">${escapeHtml(line2)}</div>
      </div>
      ${subtitle ? `<div class="subtitle">${escapeHtml(subtitle)}</div>` : ''}
    </div>
    <div class="footer-pill">百年前的今天 · 民国生活志</div>
  </div>
</body>
</html>`;
}

function buildStoryCardHtml({
  dateBadge,
  index,
  total,
  tag,
  title,
  highlight,
  body,
  sourceLabel,
  clipDataUrl,
  bgDataUrl,
  layout = 'top-text',
}) {
  const idxBadge = `${String(index + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  const isBottomText = layout === 'bottom-text';

  if (bgDataUrl) {
    const scrimGradient = isBottomText
      ? `linear-gradient(
          180deg,
          rgba(22, 17, 12, 0.24) 0%,
          rgba(22, 17, 12, 0.00) 14%,
          rgba(245, 238, 222, 0.00) 36%,
          rgba(245, 238, 222, 0.68) 49%,
          rgba(245, 238, 222, 0.94) 60%,
          rgba(245, 238, 222, 0.98) 100%
        )`
      : `linear-gradient(
          180deg,
          rgba(245, 238, 222, 0.98) 0%,
          rgba(245, 238, 222, 0.94) 37%,
          rgba(245, 238, 222, 0.68) 50%,
          rgba(245, 238, 222, 0.00) 64%,
          rgba(22, 17, 12, 0.00) 86%,
          rgba(22, 17, 12, 0.48) 100%
        )`;

    const clipPinHtml = clipDataUrl
      ? `<div class="clip-pin ${isBottomText ? 'clip-pin-top' : 'clip-pin-bottom'}">
          <img src="${clipDataUrl}" alt="原报切片" />
          <div class="clip-pin-cap">原报实证 · ${escapeHtml(sourceLabel || '百年前原报')}</div>
        </div>`
      : '';

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px;
    height: 1600px;
    overflow: hidden;
    background: #f5eede;
    color: #1f1710;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
  }
  .canvas {
    position: relative;
    width: 1200px;
    height: 1600px;
    background-image: url("${bgDataUrl}");
    background-size: cover;
    background-position: center;
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: ${scrimGradient};
    z-index: 1;
  }
  .editorial-frame {
    position: absolute;
    inset: 28px;
    border: 1.5px solid rgba(107, 78, 43, 0.30);
    pointer-events: none;
    z-index: 4;
  }
  .top-bar {
    position: absolute;
    top: 56px;
    left: 68px;
    right: 68px;
    z-index: 3;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: ${isBottomText ? '0' : '22px'};
    border-bottom: ${isBottomText ? 'none' : '2px solid rgba(107, 78, 43, 0.24)'};
  }
  .tag {
    padding: 9px 22px;
    background: #922b18;
    color: #fff7ea;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 28px;
    font-weight: 400;
    border-radius: 6px;
    letter-spacing: 0.08em;
    box-shadow: 0 4px 14px rgba(146, 43, 24, 0.28);
  }
  .idx {
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 28px;
    letter-spacing: 0.08em;
    ${
      isBottomText
        ? 'padding: 7px 18px; border-radius: 999px; background: rgba(24, 18, 12, 0.62); color: #f7ebd2; border: 1px solid rgba(255, 240, 210, 0.28);'
        : 'color: #6b5438;'
    }
  }
  .text-zone {
    position: absolute;
    left: 68px;
    right: 68px;
    z-index: 3;
    ${isBottomText ? 'bottom: 112px;' : 'top: 162px;'}
  }
  .title {
    font-family: "Huiwen-mincho", "汇文明朝体", "Songti SC", serif;
    font-size: 66px;
    font-weight: 400;
    line-height: 1.24;
    color: #19120c;
    margin-bottom: 24px;
    letter-spacing: 0.01em;
    text-wrap: pretty;
  }
  .highlight-box {
    display: inline-flex;
    align-items: center;
    padding: 15px 28px;
    background: linear-gradient(90deg, rgba(146, 43, 24, 0.13), rgba(196, 145, 62, 0.10));
    border-left: 8px solid #922b18;
    font-family: "Huiwen-mincho", "汇文明朝体", "Songti SC", serif;
    font-size: 50px;
    font-weight: 400;
    color: #8f2614;
    margin-bottom: 26px;
    letter-spacing: 0.02em;
  }
  .body {
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 44px;
    line-height: 1.66;
    color: #241c14;
    letter-spacing: 0.02em;
    text-wrap: pretty;
  }
  .clip-pin {
    position: absolute;
    right: 64px;
    z-index: 3;
    background: #f7f1e3;
    padding: 10px 10px 8px;
    border: 1.5px solid rgba(107, 78, 43, 0.45);
    box-shadow: 0 16px 38px rgba(18, 12, 6, 0.36);
    transform: rotate(-1.6deg);
    display: flex;
    flex-direction: column;
    align-items: center;
    max-width: 340px;
  }
  .clip-pin-bottom {
    bottom: 126px;
  }
  .clip-pin-top {
    top: 132px;
  }
  .clip-pin img {
    max-width: 312px;
    max-height: 460px;
    object-fit: contain;
    display: block;
  }
  .clip-pin-cap {
    margin-top: 8px;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 20px;
    color: #5a4630;
    text-align: center;
    letter-spacing: 0.03em;
  }
  .footer-bar {
    position: absolute;
    left: 68px;
    right: 68px;
    bottom: 46px;
    z-index: 3;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 26px;
    letter-spacing: 0.06em;
    ${
      isBottomText
        ? 'padding-top: 18px; border-top: 1.5px solid rgba(107, 78, 43, 0.24); color: #66523a;'
        : 'padding: 10px 22px; border-radius: 10px; background: rgba(20, 15, 10, 0.68); border: 1px solid rgba(255, 240, 210, 0.24); color: #f4e6c8;'
    }
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="scrim"></div>
    <div class="editorial-frame"></div>
    <div class="top-bar">
      <div class="tag">${escapeHtml(tag)}</div>
      <div class="idx">${escapeHtml(idxBadge)}</div>
    </div>
    <div class="text-zone">
      <div class="title">${escapeHtml(title)}</div>
      ${highlight ? `<div class="highlight-box">${escapeHtml(highlight)}</div>` : ''}
      <div class="body">${escapeHtml(body)}</div>
    </div>
    ${clipPinHtml}
    <div class="footer-bar">
      <span>${escapeHtml(dateBadge)}</span>
      <span>${escapeHtml(sourceLabel || '百年前的今天')}</span>
    </div>
  </div>
</body>
</html>`;
  }

  // Fallback parchment layout (when no AI background image is available)
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px;
    height: 1600px;
    overflow: hidden;
    background: #f5eedf;
    color: #231d16;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
  }
  .page {
    width: 1200px;
    height: 1600px;
    padding: 58px 64px;
    display: flex;
    flex-direction: column;
    background: radial-gradient(circle at 80% 10%, #faf5ea 0%, #f1e6d0 100%);
  }
  .frame {
    flex: 1;
    border: 3px solid #6b4e2b;
    padding: 50px 56px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: rgba(255, 252, 244, 0.82);
    position: relative;
  }
  .top-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 24px;
    border-bottom: 2px solid rgba(107, 78, 43, 0.25);
  }
  .tag {
    padding: 9px 22px;
    background: #922b18;
    color: #fff6e8;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 28px;
    border-radius: 6px;
    letter-spacing: 0.06em;
  }
  .idx {
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 28px;
    color: #6b563c;
  }
  .main-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 36px 0;
  }
  .title {
    font-family: "Huiwen-mincho", "汇文明朝体", "Songti SC", serif;
    font-size: 66px;
    font-weight: 400;
    line-height: 1.24;
    color: #1f1710;
    margin-bottom: 30px;
  }
  .highlight-box {
    align-self: flex-start;
    padding: 18px 30px;
    background: linear-gradient(90deg, rgba(146, 43, 24, 0.12), rgba(196, 145, 62, 0.09));
    border-left: 8px solid #922b18;
    font-family: "Huiwen-mincho", "汇文明朝体", "Songti SC", serif;
    font-size: 50px;
    font-weight: 400;
    color: #8f2614;
    margin-bottom: 34px;
  }
  .body {
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 44px;
    line-height: 1.7;
    color: #2f261d;
    margin-bottom: 34px;
  }
  .clip-wrap {
    flex: 1;
    min-height: 360px;
    border: 2px solid rgba(107, 78, 43, 0.3);
    background: #e9dec8;
    padding: 18px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    overflow: hidden;
  }
  .clip-wrap img {
    max-width: 100%;
    max-height: 460px;
    object-fit: contain;
    box-shadow: 0 6px 20px rgba(0,0,0,0.12);
  }
  .clip-cap {
    margin-top: 12px;
    font-size: 24px;
    color: #5c4932;
    font-weight: 600;
  }
  .footer {
    padding-top: 22px;
    border-top: 1.5px solid rgba(107, 78, 43, 0.22);
    display: flex;
    justify-content: space-between;
    font-family: "KingHwa_OldSong", "京华老宋体", "Songti SC", serif;
    font-size: 26px;
    color: #705c43;
  }
</style>
</head>
<body>
  <div class="page">
    <div class="frame">
      <div class="top-row">
        <div class="tag">${escapeHtml(tag)}</div>
        <div class="idx">${escapeHtml(idxBadge)}</div>
      </div>
      <div class="main-content">
        <div class="title">${escapeHtml(title)}</div>
        ${highlight ? `<div class="highlight-box">${escapeHtml(highlight)}</div>` : ''}
        <div class="body">${escapeHtml(body)}</div>
        ${
          clipDataUrl
            ? `<div class="clip-wrap"><img src="${clipDataUrl}" alt="原报切片" /><div class="clip-cap">原报实证 · ${escapeHtml(sourceLabel || '百年前原报')}</div></div>`
            : ''
        }
      </div>
      <div class="footer">
        <span>${escapeHtml(dateBadge)}</span>
        <span>${escapeHtml(sourceLabel || '百年前的今天')}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function generateNanoBananaImage({ prompt, outputDir, baseName, label }) {
  const keys = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_BACKUP,
    process.env.GOOGLE_API_KEY,
  ]
    .map((k) => String(k || '').trim())
    .filter((k, i, arr) => k && !/^your_.*_here$/i.test(k) && arr.indexOf(k) === i);

  if (keys.length === 0 || !prompt) return null;

  const model = (process.env.NANO_BANANA_MODEL || 'gemini-nano-banana-3').trim();
  let lastErr = null;

  for (let idx = 0; idx < keys.length; idx++) {
    const apiKey = keys[idx];
    const keyLabel = idx === 0 ? '主 Key' : `备用 Key #${idx}`;
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: 'v1beta', timeout: 180_000 },
    });

    try {
      logger.info(`正在调用 ${model}（${keyLabel}）生成${label}...`);
      const resp = await ai.interactions.create({
        model,
        input: prompt,
        response_modalities: ['image'],
        generation_config: { thinking_level: 'medium' },
        response_format: {
          type: 'image',
          aspect_ratio: '3:4',
          image_size: '1K',
        },
      });

      let b64 = resp?.output_image?.data || '';
      let mime = resp?.output_image?.mime_type || 'image/jpeg';

      if (!b64 && Array.isArray(resp?.steps)) {
        for (const step of resp.steps) {
          for (const item of step?.content || []) {
            if (item?.type === 'image' && item?.data) {
              b64 = item.data;
              mime = item.mime_type || mime;
              break;
            }
          }
          if (b64) break;
        }
      }
      if (!b64 && Array.isArray(resp?.outputs)) {
        for (const out of resp.outputs) {
          if (out?.type === 'image' && out?.data) {
            b64 = out.data;
            mime = out.mime_type || mime;
            break;
          }
        }
      }

      if (!b64) {
        throw new Error(`${model} 未返回图片数据`);
      }

      const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
      const destPath = path.join(outputDir, `${baseName}.${ext}`);
      await ensureDir(outputDir);
      await fs.writeFile(destPath, Buffer.from(b64, 'base64'));
      logger.success(`Nano Banana ${label}已保存（${keyLabel}）：${destPath}`);
      return destPath;
    } catch (err) {
      lastErr = err;
      logger.warn(`${model}（${keyLabel}）调用失败：${err.message}`);
    }
  }

  throw lastErr || new Error(`${model} 生图失败`);
}

async function generateNanoBananaSceneBg(date, prompt, outputDir) {
  return generateNanoBananaImage({
    prompt,
    outputDir,
    baseName: `${date}_小红书民生封面_底图`,
    label: '小红书 3:4 民生场景底图',
  });
}

async function synthesizeCardScenePrompt({ date, card, layout, hasClip }) {
  const cleanZone =
    layout === 'bottom-text'
      ? 'the lower 52% smoothly fades into clean, uncluttered warm aged cream parchment paper (#f5eede) with subtle paper grain for Chinese text overlay, while the upper 48% holds the rich detailed vintage illustration'
      : hasClip
        ? 'the upper 52% is clean, uncluttered warm aged cream parchment paper (#f5eede) with subtle paper grain for Chinese text overlay, while the lower 48% holds the rich detailed vintage illustration with its main focal subject composed slightly left-of-center'
        : 'the upper 52% is clean, uncluttered warm aged cream parchment paper (#f5eede) with subtle paper grain for Chinese text overlay, while the lower 48% holds the rich detailed vintage illustration';

  if (card?.scene_prompt && String(card.scene_prompt).trim().length > 30) {
    return `${String(card.scene_prompt).trim()}. Composition rule: ${cleanZone}. Strictly NO text, NO Chinese characters, NO letters, NO digits, NO watermarks, NO URLs.`;
  }

  try {
    const llmRes = await callTextLlm({
      systemPrompt:
        'You are an editorial art director writing concise English image-generation prompts for 1920s Republic of China vintage gouache-and-ink magazine illustrations. Output ONLY the English prompt sentence(s), no markdown or explanation.',
      userPrompt: [
        `Date: ${date}`,
        `Card Title: ${card?.title || ''}`,
        `Highlight: ${card?.highlight || ''}`,
        `Story: ${card?.body || ''}`,
        '',
        `Write a vivid 3:4 vertical vintage Chinese gouache-and-ink editorial illustration prompt in English depicting this exact 1920s everyday life scene with warm nostalgic colors and rich period props. Ensure ${cleanZone}. Strictly NO text, NO letters, NO numbers, NO watermarks, NO URLs.`,
      ].join('\n'),
      temperature: 0.4,
      label: `小红书卡片配图提示词(${date})`,
    });
    const text = String(llmRes?.text || '').trim().replace(/^["']|["']$/g, '');
    if (text.length > 30) return text;
  } catch (err) {
    logger.warn(`卡片场景提示词生成失败，使用通用复古画报提示词：${err.message}`);
  }

  return `3:4 vertical vintage 1920s Chinese gouache-and-ink editorial illustration inspired by everyday Republic of China city life, warm amber lamplight, nostalgic period details, gentle aged newsprint texture, ${cleanZone}, strictly NO text, NO letters, NO numbers, NO watermarks, NO URLs`;
}

async function renderLivelihoodVisuals(date, minguoDate, postData, items, options = {}) {
  const outputDir = getOutputDir();
  const dateBadge = `${date.replace(/-/g, '.')} · ${minguoDate || '民国时期'}`;
  let bgPath = await findExistingSceneBg(outputDir, date);
  if (!bgPath && postData?.cover_scene_prompt) {
    try {
      bgPath = await generateNanoBananaSceneBg(date, postData.cover_scene_prompt, outputDir);
    } catch (err) {
      logger.warn(`Nano Banana 场景底图生成失败，回退渐变版式封面：${err.message}`);
    }
  }
  const bgDataUrl = await imageFileToDataUrl(bgPath);

  const coverPath = path.join(outputDir, `${date}_小红书民生头图.png`);
  const cardsDir = path.join(outputDir, 'xhs-cards', `${date}-livelihood`);
  await ensureDir(cardsDir);

  const itemMap = new Map((items || []).map((it) => [it.id, it]));
  const clipsDir = path.join(outputDir, 'clips', date);
  const cards = Array.isArray(postData.story_cards) ? postData.story_cards : [];

  // Prepare per-card clip & AI scene background before opening browser
  const preparedCards = [];
  const cardBgFiles = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const linkedItem = card.source_item_id ? itemMap.get(card.source_item_id) : null;
    let clipDataUrl = '';
    let sourceLabel = '';

    if (linkedItem) {
      sourceLabel = (linkedItem.sources || [])
        .map((s) => `《${s.paper_name}》${s.edition || ''}`)
        .join(' / ');
      for (const src of linkedItem.sources || []) {
        if (!src.clip_file) continue;
        const cp = path.join(clipsDir, src.clip_file);
        if (!(await fileExists(cp))) continue;
        let targetPath = cp;
        try {
          const enh = await ensureEnhancedScan(cp);
          if (enh.enhanced && enh.path) targetPath = enh.path;
        } catch {
          // fallback to original clip
        }
        clipDataUrl = await imageFileToDataUrl(targetPath);
        break;
      }
    }

    const layout =
      card.layout === 'bottom-text' || card.layout === 'top-text'
        ? card.layout
        : i % 2 === 1
          ? 'bottom-text'
          : 'top-text';
    card.layout = layout;

    const cardBgBase = `card_${String(i + 1).padStart(2, '0')}_bg`;
    let cardBgPath = options.forceCardBg ? null : await findExistingImage(cardsDir, cardBgBase);
    if (!cardBgPath && !options.noCardBg) {
      const cardPrompt = await synthesizeCardScenePrompt({
        date,
        card,
        layout,
        hasClip: Boolean(clipDataUrl),
      });
      card.scene_prompt = cardPrompt;
      try {
        cardBgPath = await generateNanoBananaImage({
          prompt: cardPrompt,
          outputDir: cardsDir,
          baseName: cardBgBase,
          label: `小红书卡片 ${i + 1}/${cards.length} 场景底图`,
        });
      } catch (err) {
        logger.warn(`卡片 ${i + 1} 场景底图生成失败，回退复古纸面版式：${err.message}`);
      }
    }
    const cardBgDataUrl = await imageFileToDataUrl(cardBgPath);
    if (cardBgPath) cardBgFiles.push(cardBgPath);

    preparedCards.push({
      card,
      clipDataUrl,
      sourceLabel,
      layout,
      cardBgDataUrl,
    });
  }

  const browser = await launchHeadlessBrowser();
  const cardFiles = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1600 },
      deviceScaleFactor: 1,
    });

    // 1. Render cover
    const coverHtml = buildSceneCoverHtml({
      dateBadge,
      line1: postData.cover_headline_line1 || postData.hook_title?.slice(0, 8) || '百年前的生活',
      line2: postData.cover_headline_line2 || postData.hook_title?.slice(8, 18) || '老报纸里藏着啥',
      subtitle: postData.cover_subtitle || '',
      bgDataUrl,
    });
    await page.setContent(coverHtml, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);
    await page.screenshot({ path: coverPath, type: 'png' });

    // 2. Render illustrated story + clip verification cards
    for (let i = 0; i < preparedCards.length; i++) {
      const { card, clipDataUrl, sourceLabel, layout, cardBgDataUrl } = preparedCards[i];
      const cardHtml = buildStoryCardHtml({
        dateBadge,
        index: i,
        total: preparedCards.length,
        tag: card.tag || '民国生活',
        title: card.title || '',
        highlight: card.highlight || '',
        body: card.body || '',
        sourceLabel,
        clipDataUrl,
        bgDataUrl: cardBgDataUrl,
        layout,
      });
      const cardFile = `card_${String(i + 1).padStart(2, '0')}.png`;
      const cardOut = path.join(cardsDir, cardFile);
      await page.setContent(cardHtml, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts?.ready);
      await page.screenshot({ path: cardOut, type: 'png' });
      cardFiles.push(cardOut);
    }
  } finally {
    await browser.close();
  }

  return { coverPath, coverBgPath: bgPath, cardsDir, cardFiles, cardBgFiles };
}

export async function generateXhsLivelihoodPost(date, options = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    ? String(date)
    : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;

  const outputDir = getOutputDir();
  const jsonPath = path.join(outputDir, `${safeDate}_小红书_民生帖.json`);
  const mdPath = path.join(outputDir, `${safeDate}_小红书_民生帖.md`);

  if (!options.force && (await fileExists(jsonPath)) && (await fileExists(mdPath))) {
    const cached = await readJson(jsonPath).catch(() => null);
    if (cached && !options.rerenderOnly) {
      return { ...cached, jsonPath, mdPath, cached: true };
    }
  }

  const itemsData = await loadDateNewsItems(safeDate);
  if (!itemsData || !Array.isArray(itemsData.items) || itemsData.items.length === 0) {
    return { date: safeDate, skipped: true, reason: '缺少新闻条目文件，无法生成民生帖' };
  }

  const minguoInfo = toMinguoDate(safeDate);
  const minguoDate = itemsData.minguo_date || minguoInfo.eraLabel || '';
  const { livelihoodItems } = classifyXhsItems(itemsData.items);

  if (livelihoodItems.length === 0) {
    return { date: safeDate, skipped: true, reason: '当日无金融商业/社会民生/广告物价条目' };
  }

  let postData;
  if (options.rerenderOnly && (await fileExists(jsonPath))) {
    postData = await readJson(jsonPath);
  } else {
    const { systemPrompt, userPrompt } = buildLivelihoodPrompt(safeDate, minguoDate, livelihoodItems);
    const llmRes = await callTextLlm({
      systemPrompt,
      userPrompt,
      temperature: 0.45,
      label: `小红书民生帖(${safeDate})`,
    });
    postData = parseJsonObjectFromLlm(llmRes.text);
  }

  const visuals = await renderLivelihoodVisuals(safeDate, minguoDate, postData, itemsData.items, {
    forceCardBg: Boolean(options.forceCardBg),
    noCardBg: Boolean(options.noCardBg),
  });

  const mdLines = [
    `# ${postData.hook_title}`,
    '',
    `> 日期：${safeDate}（${minguoDate}） | 轨道：民生趣味主线`,
    `> 封面底图：${visuals.coverBgPath ? path.basename(visuals.coverBgPath) : '纯色渐变底（建议用下方 AI 提示词生成场景底图）'}`,
    '',
    '## 正文（可直接复制发布）',
    '',
    postData.body,
    '',
    (postData.tags || []).map((t) => `#${String(t).replace(/^#/, '')}`).join(' '),
    '',
    '## AI 场景封面提示词（Nano Banana / 生图模型）',
    '',
    '```text',
    postData.cover_scene_prompt || '',
    '```',
    '',
    '## 配图清单',
    `1. 封面：${visuals.coverPath}`,
    ...visuals.cardFiles.map((f, idx) => `${idx + 2}. 卡片 ${idx + 1}：${f}`),
  ];

  await fs.writeFile(mdPath, mdLines.join('\n'), 'utf-8');
  const fullResult = {
    date: safeDate,
    minguo_date: minguoDate,
    track: 'livelihood',
    skipped: false,
    ...postData,
    visuals,
    jsonPath,
    mdPath,
  };
  await writeJsonAtomic(jsonPath, fullResult);
  logger.success(`小红书民生趣味帖已生成：${mdPath}（配图 ${1 + visuals.cardFiles.length} 张）`);
  return fullResult;
}

export async function generateXhsPoliticsPost(date, options = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    ? String(date)
    : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;

  const outputDir = getOutputDir();
  const jsonPath = path.join(outputDir, `${safeDate}_小红书_历史单帖.json`);
  const mdPath = path.join(outputDir, `${safeDate}_小红书_历史单帖.md`);

  const itemsData = await loadDateNewsItems(safeDate);
  if (!itemsData || !Array.isArray(itemsData.items)) {
    return { date: safeDate, skipped: true, reason: '缺少新闻条目文件' };
  }

  const { majorHistoryItems } = classifyXhsItems(itemsData.items);
  if (majorHistoryItems.length === 0) {
    return {
      date: safeDate,
      track: 'politics',
      skipped: true,
      reason: '当日无主流历史教材级重大事件（knowledge_id + importance>=5），跳过政治单帖',
    };
  }

  if (!options.force && (await fileExists(jsonPath)) && (await fileExists(mdPath))) {
    const cached = await readJson(jsonPath).catch(() => null);
    if (cached) return { ...cached, jsonPath, mdPath, cached: true };
  }

  const minguoDate = itemsData.minguo_date || toMinguoDate(safeDate).eraLabel || '';
  const { systemPrompt, userPrompt } = buildPoliticsPrompt(safeDate, minguoDate, majorHistoryItems);
  const llmRes = await callTextLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.25,
    label: `小红书重大历史单帖(${safeDate})`,
  });
  const postData = parseJsonObjectFromLlm(llmRes.text);

  const mdLines = [
    `# ${postData.hook_title}`,
    '',
    `> 日期：${safeDate}（${minguoDate}） | 轨道：重大历史单帖（**独立发布，切勿与民生帖同日混发**）`,
    '',
    postData.body,
    '',
    (postData.tags || []).map((t) => `#${String(t).replace(/^#/, '')}`).join(' '),
  ];

  await fs.writeFile(mdPath, mdLines.join('\n'), 'utf-8');
  const fullResult = {
    date: safeDate,
    minguo_date: minguoDate,
    track: 'politics',
    skipped: false,
    ...postData,
    jsonPath,
    mdPath,
  };
  await writeJsonAtomic(jsonPath, fullResult);
  logger.success(`小红书重大历史单帖已生成：${mdPath}`);
  return fullResult;
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      force: { type: 'boolean', default: false },
      'rerender-only': { type: 'boolean', default: false },
      'force-card-bg': { type: 'boolean', default: false },
      'no-card-bg': { type: 'boolean', default: false },
      'no-politics': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  node src/xhs-livelihood.js [--date YYYY-MM-DD] [--force] [--rerender-only] [--no-politics]
`);
    return;
  }

  const targetDate =
    values.date || getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;

  const livelihoodRes = await generateXhsLivelihoodPost(targetDate, {
    force: values.force,
    rerenderOnly: values['rerender-only'],
    forceCardBg: values['force-card-bg'],
    noCardBg: values['no-card-bg'],
  });
  let politicsRes = { skipped: true, reason: '--no-politics' };
  if (!values['no-politics']) {
    politicsRes = await generateXhsPoliticsPost(targetDate, {
      force: values.force,
    });
  }

  console.log(
    JSON.stringify(
      {
        date: targetDate,
        livelihood: {
          skipped: Boolean(livelihoodRes.skipped),
          hook_title: livelihoodRes.hook_title || null,
          mdPath: livelihoodRes.mdPath || null,
          coverPath: livelihoodRes.visuals?.coverPath || null,
          cardCount: livelihoodRes.visuals?.cardFiles?.length || 0,
        },
        politics: {
          skipped: Boolean(politicsRes.skipped),
          reason: politicsRes.reason || null,
          hook_title: politicsRes.hook_title || null,
          mdPath: politicsRes.mdPath || null,
        },
      },
      null,
      2
    )
  );
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    logger.error(`小红书双轨生成失败：${err.message}`);
    process.exit(1);
  });
}
