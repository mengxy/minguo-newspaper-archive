/**
 * 小红书 3:4（1200×1600）复古报摘切片卡片生成器（xhs-cards）：
 * - 从 output/<date>_新闻条目.json 读取已勾选新闻条目及其原报高清切片（output/clips/<date>/）
 * - 为每条新闻挑选分辨率最高的最佳切片，外加民国旧纸双线边框、现代汉语标题、出处与白话摘要
 * - 使用 Playwright 无头渲染为统一 1200×1600 PNG 存入 output/xhs-cards/<date>/，并生成 cards.json 清单
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { ensureEnhancedScan } from './image-enhance.js';
import { readImageDimensions } from './public-site/media.js';
import { loadDateNewsItems } from './summarizer.js';
import {
  ensureDir,
  fileExists,
  getHundredYearsAgoDate,
  isDirectRun,
  logger,
  readJson,
  sanitizeFilename,
  toMinguoDate,
  writeJsonAtomic,
} from './utils.js';

const PREFERRED_CLIP_PAPERS = ['益世报', '申报', '晨报', '中央日报', '新华日报'];

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getCardsDir(date) {
  return path.join(getOutputDir(), 'xhs-cards', date);
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inferImageMime(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

async function pickBestClipSource(item, clipsDir) {
  const sources = Array.isArray(item?.sources) ? item.sources : [];
  let best = null;

  for (const src of sources) {
    const clipFile = String(src?.clip_file || '').trim();
    if (!clipFile) continue;
    const clipPath = path.join(clipsDir, clipFile);
    if (!(await fileExists(clipPath))) continue;

    try {
      const buf = await fs.readFile(clipPath);
      const st = await fs.stat(clipPath);
      const dims = readImageDimensions(buf) || { width: 400, height: 400 };
      const bonus = PREFERRED_CLIP_PAPERS.includes(src.paper_name) ? 1.15 : 1;
      const score = dims.width * dims.height * bonus;
      if (!best || score > best.score) {
        best = {
          source: src,
          clipFile,
          clipPath,
          buf,
          mtimeMs: st.mtimeMs,
          dims,
          score,
        };
      }
    } catch {
      // ignore unreadable clip
    }
  }
  if (best) {
    try {
      const enhanced = await ensureEnhancedScan(best.clipPath);
      if (enhanced.enhanced && enhanced.path !== best.clipPath) {
        best.buf = await fs.readFile(enhanced.path);
        best.mtimeMs = Math.max(best.mtimeMs, enhanced.mtimeMs);
      }
    } catch {
      // keep original clip buffer on failure
    }
  }
  return best;
}

function buildXhsCardHtml({
  date,
  minguoDate,
  index,
  total,
  title,
  summary,
  paperName,
  edition,
  otherSourcesText,
  clipDataUrl,
}) {
  const idxBadge = `${String(index + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  const dateLabel = minguoDate ? `${date}（${minguoDate}）` : date;
  const captionSuffix = otherSourcesText ? ` · 另见 ${otherSourcesText}` : '';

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
    background: #f3ead8;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    color: #1f1710;
  }
  .canvas {
    position: relative;
    width: 1200px;
    height: 1600px;
    overflow: hidden;
    background:
      radial-gradient(ellipse at 18% 14%, rgba(164, 124, 68, 0.16) 0%, transparent 48%),
      radial-gradient(ellipse at 86% 84%, rgba(140, 102, 52, 0.18) 0%, transparent 50%),
      radial-gradient(circle at 50% 50%, #f6efe0 25%, #e6d7b9 100%);
  }
  .paper-grain {
    position: absolute;
    inset: 0;
    opacity: 0.16;
    background-image: radial-gradient(rgba(82, 58, 28, 0.35) 1px, transparent 0);
    background-size: 6px 6px;
    pointer-events: none;
  }
  .outer-frame {
    position: absolute;
    inset: 28px;
    border: 3px solid #35271a;
    padding: 8px;
    background: rgba(250, 245, 234, 0.45);
  }
  .inner-frame {
    width: 100%;
    height: 100%;
    border: 1.5px solid #6e563b;
    padding: 34px 42px 28px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .top-bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 16px;
    border-bottom: 1.5px solid #59432d;
  }
  .top-date {
    font-family: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #59432d;
  }
  .top-badges {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .badge-red {
    background: #8c2620;
    color: #fff;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: 0.06em;
    padding: 5px 14px;
    border-radius: 2px;
  }
  .badge-paper {
    background: rgba(89, 67, 45, 0.1);
    border: 1px solid #8a7154;
    color: #3a2b1d;
    font-family: "Songti SC", "STSong", Georgia, serif;
    font-size: 20px;
    font-weight: 700;
    padding: 4px 14px;
    border-radius: 2px;
  }
  .head-block {
    flex: 0 0 auto;
    margin: 22px 0 18px;
  }
  .headline {
    font-family: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
    font-size: 42px;
    font-weight: 800;
    line-height: 1.3;
    color: #1f1710;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .accent-rule {
    width: 72px;
    height: 3.5px;
    background: #8c2620;
    margin-top: 12px;
  }
  .clip-stage {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }
  .clip-matte {
    width: 100%;
    height: 100%;
    min-height: 0;
    background: #faf5ea;
    border: 1.5px solid #6e563b;
    padding: 14px;
    box-shadow: 0 10px 28px rgba(48, 32, 16, 0.14);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .clip-matte img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }
  .clip-caption {
    flex: 0 0 auto;
    margin-top: 10px;
    font-family: "Songti SC", "STSong", Georgia, serif;
    font-size: 20px;
    color: #6e563b;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .summary-box {
    flex: 0 0 auto;
    margin-top: 18px;
    background: rgba(248, 240, 223, 0.92);
    border: 1px solid #cbb996;
    border-left: 5px solid #8c2620;
    padding: 18px 22px;
  }
  .summary-text {
    font-size: 26px;
    line-height: 1.58;
    color: #2b2117;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .footer-bar {
    flex: 0 0 auto;
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px dashed rgba(89, 67, 45, 0.45);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 21px;
    color: #6e563b;
  }
  .footer-domain {
    font-family: "Songti SC", "STSong", Georgia, serif;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #35271a;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="paper-grain"></div>
    <div class="outer-frame">
      <div class="inner-frame">
        <header class="top-bar">
          <div class="top-date">百年前的今天 · ${escapeHtml(dateLabel)}</div>
          <div class="top-badges">
            <span class="badge-red">要闻 ${escapeHtml(idxBadge)}</span>
            <span class="badge-paper">《${escapeHtml(paperName)}》${escapeHtml(edition)}</span>
          </div>
        </header>

        <div class="head-block">
          <h1 class="headline">${escapeHtml(title)}</h1>
          <div class="accent-rule"></div>
        </div>

        <div class="clip-stage">
          <div class="clip-matte">
            <img src="${clipDataUrl}" alt="${escapeHtml(title)}" />
          </div>
          <div class="clip-caption">原报影印局部 · 《${escapeHtml(paperName)}》${escapeHtml(edition)}${escapeHtml(captionSuffix)}</div>
        </div>

        ${
          summary
            ? `<div class="summary-box"><p class="summary-text">${escapeHtml(summary)}</p></div>`
            : ''
        }

        <footer class="footer-bar">
          <span>翻开百年前的真实铅字 · 高清整版见官网</span>
          <span class="footer-domain">bainian.today</span>
        </footer>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * 读取指定日期已生成的小红书 3:4 切片卡片清单
 */
export async function loadDateXhsCards(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const manifestPath = path.join(getCardsDir(date), 'cards.json');
  if (!(await fileExists(manifestPath))) return null;
  try {
    const data = await readJson(manifestPath);
    if (!data || !Array.isArray(data.cards)) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * 为指定日期的已勾选新闻切片生成统一 3:4（1200×1600）小红书复古报摘图文卡
 * @param {string} date
 * @param {{ maxCards?: number, force?: boolean }} options
 */
export async function generateXhsCards(date, options = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    ? String(date)
    : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;
  const maxCards = Math.max(1, Math.min(9, Number(options.maxCards) || 6));
  const force = Boolean(options.force);

  const itemsData = await loadDateNewsItems(safeDate);
  if (!itemsData || !Array.isArray(itemsData.items) || itemsData.items.length === 0) {
    throw new Error(`尚未解析 ${safeDate} 的新闻条目，请先执行拆条与定位裁剪。`);
  }

  const outputDir = getOutputDir();
  const clipsDir = path.join(outputDir, 'clips', safeDate);
  const cardsDir = getCardsDir(safeDate);
  const itemsJsonPath = path.join(outputDir, `${safeDate}_新闻条目.json`);
  const itemsJsonStat = await fs.stat(itemsJsonPath);

  const metaPath = path.join(outputDir, `${safeDate}_meta.json`);
  const meta = (await fileExists(metaPath)) ? await readJson(metaPath).catch(() => ({})) : {};
  let minguoDate = itemsData.minguo_date || meta?.minguo_date || '';
  if (!minguoDate) {
    try {
      minguoDate = toMinguoDate(safeDate).eraLabel;
    } catch {
      minguoDate = '';
    }
  }

  const selectedItems = [...itemsData.items]
    .filter((it) => it.selected)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

  const pickedPlans = [];
  for (const item of selectedItems) {
    const best = await pickBestClipSource(item, clipsDir);
    if (!best) continue;
    pickedPlans.push({ item, best });
    if (pickedPlans.length >= maxCards) break;
  }

  if (pickedPlans.length === 0) {
    throw new Error(`${safeDate} 已勾选新闻尚无可用原报切片，请先执行「定位裁剪新闻块」。`);
  }

  // 幂等检查：清单匹配且所有 PNG 均最新时直接跳过重渲染
  const manifestPath = path.join(cardsDir, 'cards.json');
  if (!force && (await fileExists(manifestPath))) {
    try {
      const existing = await readJson(manifestPath);
      const existingCards = Array.isArray(existing?.cards) ? existing.cards : [];
      if (existingCards.length === pickedPlans.length) {
        let allValid = true;
        for (let i = 0; i < pickedPlans.length; i += 1) {
          const plan = pickedPlans[i];
          const card = existingCards[i];
          if (
            !card ||
            card.item_id !== plan.item.id ||
            card.source_clip_file !== plan.best.clipFile ||
            !card.card_file
          ) {
            allValid = false;
            break;
          }
          const cardPath = path.join(cardsDir, card.card_file);
          if (!(await fileExists(cardPath))) {
            allValid = false;
            break;
          }
          const cardStat = await fs.stat(cardPath);
          if (
            cardStat.size <= 0 ||
            cardStat.mtimeMs < itemsJsonStat.mtimeMs ||
            cardStat.mtimeMs < plan.best.mtimeMs
          ) {
            allValid = false;
            break;
          }
        }
        if (allValid) {
          return {
            date: safeDate,
            minguo_date: minguoDate,
            cardsDir,
            manifestPath,
            generated_count: 0,
            skipped: true,
            cards_data: existing,
          };
        }
      }
    } catch {
      // rebuild on invalid manifest
    }
  }

  await ensureDir(cardsDir);

  const cards = [];
  const keepFiles = new Set(['cards.json']);
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1600 },
      deviceScaleFactor: 1,
    });

    for (let idx = 0; idx < pickedPlans.length; idx += 1) {
      const { item, best } = pickedPlans[idx];
      const cardFile = `card_${String(idx + 1).padStart(2, '0')}_${sanitizeFilename(item.id)}.png`;
      const cardPath = path.join(cardsDir, cardFile);
      keepFiles.add(cardFile);

      const mime = inferImageMime(best.clipFile);
      const clipDataUrl = `data:${mime};base64,${best.buf.toString('base64')}`;
      const otherSources = (item.sources || [])
        .filter(
          (s) =>
            !(
              s.paper_name === best.source.paper_name &&
              (s.edition || '第1版') === (best.source.edition || '第1版')
            )
        )
        .map((s) => `《${s.paper_name}》${s.edition || ''}`)
        .slice(0, 2);

      const html = buildXhsCardHtml({
        date: safeDate,
        minguoDate,
        index: idx,
        total: pickedPlans.length,
        title: item.title || '',
        summary: item.summary || '',
        paperName: best.source.paper_name,
        edition: best.source.edition || '第1版',
        otherSourcesText: otherSources.join('、'),
        clipDataUrl,
      });

      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts?.ready);
      await page.screenshot({ path: cardPath, type: 'png' });

      cards.push({
        index: idx + 1,
        item_id: item.id,
        title: item.title || '',
        category: item.category || '',
        summary: item.summary || '',
        paper_name: best.source.paper_name,
        edition: best.source.edition || '第1版',
        box_2d: Array.isArray(best.source.box_2d) ? best.source.box_2d : null,
        source_clip_file: best.clipFile,
        source_clip_width: best.dims.width,
        source_clip_height: best.dims.height,
        card_file: cardFile,
        width: 1200,
        height: 1600,
      });
    }
  } finally {
    await browser.close();
  }

  // 清理旧批次遗留的过期卡片 PNG
  const existingEntries = await fs.readdir(cardsDir).catch(() => []);
  for (const name of existingEntries) {
    if (!keepFiles.has(name) && /^card_.*\.png$/i.test(name)) {
      await fs.rm(path.join(cardsDir, name), { force: true }).catch(() => {});
    }
  }

  const manifest = {
    date: safeDate,
    minguo_date: minguoDate,
    generated_at: new Date().toISOString(),
    count: cards.length,
    cards,
  };
  await writeJsonAtomic(manifestPath, manifest);

  logger.success(
    `小红书 3:4 切片图文卡已生成 (${safeDate})：共 ${cards.length} 张 ➔ ${cardsDir}`
  );
  return {
    date: safeDate,
    minguo_date: minguoDate,
    cardsDir,
    manifestPath,
    generated_count: cards.length,
    skipped: false,
    cards_data: manifest,
  };
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      max: { type: 'string', default: '6' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  npm run xhs-cards -- [--date YYYY-MM-DD] [--max 6] [--force]
  node src/xhs-cards.js [--date YYYY-MM-DD] [--max 6] [--force]
`);
    return;
  }

  const res = await generateXhsCards(values.date, {
    maxCards: Number(values.max) || 6,
    force: values.force,
  });
  console.log(
    JSON.stringify(
      {
        date: res.date,
        generated_count: res.generated_count,
        skipped: res.skipped,
        count: res.cards_data?.count || 0,
        cards_dir: res.cardsDir,
      },
      null,
      2
    )
  );
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    logger.error(`生成小红书 3:4 切片卡片失败：${err.message}`);
    process.exit(1);
  });
}
