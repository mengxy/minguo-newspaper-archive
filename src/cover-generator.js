import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { buildXhsCoverPrompt } from './cover-prompt.js';
import {
  ensureDir,
  fileExists,
  getHundredYearsAgoDate,
  isDirectRun,
  logger,
  readJson,
} from './utils.js';

const PAPER_PRIORITY = [
  '申报',
  '大公报',
  '人民日报',
  '益世报',
  '中央日报',
  '新华日报',
  '解放日报',
  '晨报',
];

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function isValidSecret(v) {
  const s = String(v || '').trim();
  return Boolean(s && !/^your_.*_here$/i.test(s));
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pickBackgroundScanPath(meta, outputDir) {
  const papers = Array.isArray(meta?.papers) ? meta.papers : [];
  if (papers.length === 0) return null;

  const sorted = [...papers].sort((a, b) => {
    const edA = Number(a.edition_number) || 1;
    const edB = Number(b.edition_number) || 1;
    if ((edA === 1) !== (edB === 1)) return edA === 1 ? -1 : 1;
    const idxA = PAPER_PRIORITY.indexOf(a.paper_name);
    const idxB = PAPER_PRIORITY.indexOf(b.paper_name);
    const rA = idxA === -1 ? 999 : idxA;
    const rB = idxB === -1 ? 999 : idxB;
    return rA - rB || edA - edB;
  });

  for (const p of sorted) {
    if (!p?.image_path) continue;
    const abs = path.isAbsolute(p.image_path)
      ? p.image_path
      : path.join(outputDir, path.basename(p.image_path));
    return abs;
  }
  return null;
}

function buildLocalCoverHtml({ mainHeadline, subtitle, bgDataUrl }) {
  const bgStyle = bgDataUrl
    ? `background-image: url("${bgDataUrl}");`
    : 'background: radial-gradient(circle at 30% 25%, #e6d5b1 0%, #cfb78a 55%, #b89d6d 100%);';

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
    background: #d8c6a0;
  }
  .canvas {
    position: relative;
    width: 1200px;
    height: 1600px;
    overflow: hidden;
    background: #dccaa4;
  }
  /* 1920s 泛黄老报纸模糊底纹 */
  .bg-paper {
    position: absolute;
    inset: -32px;
    ${bgStyle}
    background-size: cover;
    background-position: top center;
    filter: sepia(0.86) contrast(0.92) brightness(0.96) blur(3.2px);
    opacity: 0.52;
    transform: scale(1.04);
  }
  /* 暖色做旧纸张质感与四周暗角茶渍 */
  .aged-tint {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse at 20% 18%, rgba(154, 114, 58, 0.24) 0%, transparent 45%),
      radial-gradient(ellipse at 82% 78%, rgba(132, 92, 42, 0.28) 0%, transparent 48%),
      radial-gradient(circle at 50% 50%, rgba(243, 232, 206, 0.28) 28%, rgba(168, 134, 82, 0.45) 100%),
      linear-gradient(180deg, rgba(235, 220, 187, 0.35) 0%, rgba(224, 204, 165, 0.42) 100%);
  }
  .paper-grain {
    position: absolute;
    inset: 0;
    opacity: 0.22;
    background-image: radial-gradient(rgba(82, 58, 28, 0.35) 1px, transparent 0);
    background-size: 6px 6px;
    mix-blend-mode: multiply;
  }
  /* 外框细线呼应全出血编辑设计 */
  .outer-hairline {
    position: absolute;
    inset: 38px;
    border: 1.5px solid rgba(72, 52, 32, 0.24);
    pointer-events: none;
  }
  /* 中央焦点：暖黄旧纸卡片 + 经典双线报刊边框 */
  .center-stage {
    position: relative;
    z-index: 3;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 76px;
  }
  .editorial-card {
    width: 100%;
    max-width: 1016px;
    background: rgba(248, 240, 223, 0.93);
    border: 3.5px solid #35271a;
    padding: 12px;
    box-shadow:
      0 22px 58px rgba(48, 32, 16, 0.24),
      inset 0 0 42px rgba(176, 142, 88, 0.14);
  }
  .editorial-inner {
    border: 1.5px solid #59432d;
    padding: 96px 56px 90px;
    text-align: center;
    position: relative;
  }
  .headline {
    font-family: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, serif;
    font-size: 76px;
    font-weight: 800;
    line-height: 1.26;
    letter-spacing: 0.04em;
    color: #1f1710;
    white-space: nowrap;
  }
  .divider {
    width: 180px;
    height: 2px;
    background: #8c2620;
    margin: 34px auto 32px;
    opacity: 0.88;
  }
  .subtitle {
    font-family: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, serif;
    font-size: 38px;
    font-weight: 600;
    line-height: 1.5;
    letter-spacing: 0.06em;
    color: #463524;
  }
  /* 底部居中偏右水印 */
  .brand-mark {
    position: absolute;
    z-index: 4;
    bottom: 66px;
    right: 170px;
    font-family: "Songti SC", "STSong", Georgia, serif;
    font-size: 27px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: rgba(44, 31, 19, 0.78);
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="bg-paper"></div>
    <div class="aged-tint"></div>
    <div class="paper-grain"></div>
    <div class="outer-hairline"></div>
    <div class="center-stage">
      <div class="editorial-card">
        <div class="editorial-inner">
          <h1 class="headline">${escapeHtml(mainHeadline)}</h1>
          <div class="divider"></div>
          <p class="subtitle">${escapeHtml(subtitle)}</p>
        </div>
      </div>
    </div>
    <div class="brand-mark">bainian.today</div>
  </div>
</body>
</html>`;
}

async function generateViaApi(prompt, destPath) {
  const apiKey = (process.env.IMAGE_API_KEY || '').trim();
  const baseUrl = (process.env.IMAGE_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (process.env.IMAGE_MODEL || 'gpt-image-1').trim();
  const size = (process.env.IMAGE_SIZE || '1024x1536').trim();

  const endpoint = `${baseUrl}/images/generations`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, prompt, n: 1, size }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`生图 API 失败 (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }
  const json = await res.json();
  const first = json?.data?.[0];
  let imgBuf;
  if (first?.b64_json) {
    imgBuf = Buffer.from(first.b64_json, 'base64');
  } else if (first?.url) {
    const imgRes = await fetch(first.url, { signal: AbortSignal.timeout(60000) });
    if (!imgRes.ok) throw new Error(`下载生图 URL 失败 (HTTP ${imgRes.status})`);
    imgBuf = Buffer.from(await imgRes.arrayBuffer());
  } else {
    throw new Error('生图 API 返回格式缺少 b64_json / url');
  }
  await ensureDir(path.dirname(destPath));
  await fs.writeFile(destPath, imgBuf);
}

async function renderCoverLocally({ mainHeadline, subtitle, bgImagePath, destPath }) {
  let bgDataUrl = '';
  if (bgImagePath && (await fileExists(bgImagePath))) {
    const buf = await fs.readFile(bgImagePath);
    bgDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
  }

  const html = buildLocalCoverHtml({ mainHeadline, subtitle, bgDataUrl });
  await ensureDir(path.dirname(destPath));

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1600 },
      deviceScaleFactor: 1,
    });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);
    await page.screenshot({ path: destPath, type: 'png' });
  } finally {
    await browser.close();
  }
}

/**
 * 为指定日期生成小红书 3:4 封面 Prompt 文件（.txt）及封面图（.png）
 */
export async function generateXhsCover(date, options = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    ? String(date)
    : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;

  const outputDir = getOutputDir();
  await ensureDir(outputDir);

  const metaPath = path.join(outputDir, `${safeDate}_meta.json`);
  const digestPath = path.join(outputDir, `${safeDate}_百年前的今天_汇总稿.md`);
  const meta = (await fileExists(metaPath)) ? await readJson(metaPath).catch(() => ({})) : {};
  const digestMarkdown =
    typeof options.digestMarkdown === 'string' && options.digestMarkdown
      ? options.digestMarkdown
      : (await fileExists(digestPath))
        ? await fs.readFile(digestPath, 'utf-8').catch(() => '')
        : '';

  const coverInfo = buildXhsCoverPrompt({
    date: safeDate,
    minguoDate: meta?.minguo_date || '',
    digestMarkdown,
    headline: options.headline || '',
    keywords: options.keywords || null,
  });

  const promptPath = path.join(outputDir, `${safeDate}_小红书头图_prompt.txt`);
  await fs.writeFile(promptPath, `${coverInfo.prompt}\n`, 'utf-8');

  if (options.promptOnly) {
    return { ...coverInfo, promptPath, imagePath: null, mode: 'prompt-only', skipped: false };
  }

  const imagePath = path.join(outputDir, `${safeDate}_小红书头图.png`);
  if (!options.force && (await fileExists(imagePath))) {
    return { ...coverInfo, promptPath, imagePath, mode: 'cached', skipped: true };
  }

  const prefMode = (options.mode || process.env.IMAGE_GEN_MODE || 'auto').trim().toLowerCase();
  const hasApi = isValidSecret(process.env.IMAGE_API_KEY);
  let usedMode = 'local';

  if (prefMode === 'api' || (prefMode === 'auto' && hasApi)) {
    try {
      await generateViaApi(coverInfo.prompt, imagePath);
      usedMode = 'api';
    } catch (err) {
      if (prefMode === 'api') throw err;
      logger.warn(`生图 API 调用失败，自动回退本地复古排印生成：${err.message}`);
    }
  }

  if (usedMode === 'local') {
    const bgImagePath = pickBackgroundScanPath(meta, outputDir);
    await renderCoverLocally({
      mainHeadline: coverInfo.mainHeadline,
      subtitle: coverInfo.subtitle,
      bgImagePath,
      destPath: imagePath,
    });
  }

  logger.success(
    `小红书 3:4 头图已生成 (${usedMode})：${imagePath}（关键词：${coverInfo.keywords.join(' · ')}）`
  );
  return { ...coverInfo, promptPath, imagePath, mode: usedMode, skipped: false };
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      keywords: { type: 'string' },
      force: { type: 'boolean', default: false },
      'prompt-only': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  node src/cover-generator.js [--date YYYY-MM-DD] [--keywords 词1,词2] [--force] [--prompt-only]
`);
    return;
  }

  const customKw = values.keywords
    ? values.keywords
        .split(/[,，·]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  const res = await generateXhsCover(values.date, {
    keywords: customKw,
    force: values.force,
    promptOnly: values['prompt-only'],
  });
  console.log(JSON.stringify(res, null, 2));
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    logger.error(`生成小红书头图失败：${err.message}`);
    process.exit(1);
  });
}
