import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { expandDateRange, scrapeTimeline } from '../src/scraper.js';
import {
  extractDateNewsItems,
  generateHundredYearsDigest,
  getOutputDir,
  locateDateNewsClips,
} from '../src/summarizer.js';
import { fileExists, logger, readJson, tryImportOptional } from '../src/utils.js';

const xhsCardsMod = await tryImportOptional('../src/xhs-cards.js', import.meta.url);
const generateXhsCards = xhsCardsMod?.generateXhsCards || null;

function getMonthRange(monthStr) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthStr || '').trim());
  if (!m) {
    throw new Error(`无效的月份参数 "${monthStr}"，必须为 YYYY-MM 格式，例如 1926-12`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) {
    throw new Error(`月份超出范围：${month}`);
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return {
    fromDate: `${year}-${mm}-01`,
    toDate: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
    dates: expandDateRange(`${year}-${mm}-01`, `${year}-${mm}-${String(lastDay).padStart(2, '0')}`),
  };
}

async function processSingleDay(date, options) {
  const outputDir = getOutputDir();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  if (!(await fileExists(metaPath))) {
    return { date, status: 'no_meta', error: '当日无抓取元数据' };
  }

  const meta = await readJson(metaPath).catch(() => null);
  if (!meta || !Array.isArray(meta.papers) || meta.papers.length === 0) {
    return { date, status: 'no_papers', error: '当日无可用报刊版面' };
  }

  const digestPath = path.join(outputDir, `${date}_百年前的今天_汇总稿.md`);
  const itemsPath = path.join(outputDir, `${date}_新闻条目.json`);
  const reportPath = path.join(outputDir, `${date}_校对报告.json`);

  let itemsRes = null;
  const existingItems = (await fileExists(itemsPath)) ? await readJson(itemsPath).catch(() => null) : null;
  const needsItems =
    options.forceItems ||
    !existingItems ||
    existingItems.pipeline_version !== 'knowledge-v2' ||
    !Array.isArray(existingItems.items) ||
    existingItems.items.length === 0;

  if (needsItems) {
    itemsRes = await extractDateNewsItems(date, {
      force: options.forceItems,
      forceKnowledge: options.forceKnowledge,
      enableFallback: !options.noFallback,
    });
  } else {
    itemsRes = {
      items: existingItems.items,
      reusedCache: true,
      knowledgeStats: null,
    };
  }

  let digestRes = null;
  const needsDigest =
    options.forceDigest ||
    needsItems ||
    !(await fileExists(digestPath)) ||
    !(await fileExists(reportPath));
  if (needsDigest) {
    digestRes = await generateHundredYearsDigest(date, {
      style: options.style,
      skipCoverImage: options.noCover,
      enableFallback: !options.noFallback,
      skipProofread: options.noProofread,
      proofreadProvider: options.proofreadProvider,
    });
  }

  if (!options.skipClips) {
    try {
      await locateDateNewsClips(date, { onlySelected: true, force: options.forceClips });
    } catch (err) {
      logger.warn(`[${date}] 新闻块定位裁剪失败（已跳过）：${err.message}`);
    }
  }

  if (generateXhsCards && !options.skipCards) {
    try {
      await generateXhsCards(date, { force: options.forceCards || Boolean(digestRes) });
    } catch (err) {
      logger.warn(`[${date}] 小红书卡片生成失败（已跳过）：${err.message}`);
    }
  }

  const report = (await fileExists(reportPath)) ? await readJson(reportPath).catch(() => null) : null;

  return {
    date,
    status: 'ok',
    itemsCount: itemsRes?.items?.length || 0,
    fallbackMatched: itemsRes?.knowledgeStats?.fallbackMatchedCount || 0,
    fallbackPapersTried: itemsRes?.knowledgeStats?.fallbackPapersTried || [],
    proofreader: report ? `${report.reviewer_provider}:${report.reviewer_model}` : 'none',
    proofreadChanged: Boolean(report?.changed),
  };
}

async function run() {
  const { values } = parseArgs({
    options: {
      month: { type: 'string', default: '1926-12' },
      concurrency: { type: 'string', default: '2' },
      papers: { type: 'string', default: '申报,大公报,益世报,晨报' },
      editions: { type: 'string', default: '1-4' },
      style: { type: 'string', default: 'xiaohongshu' },
      'skip-scrape': { type: 'boolean', default: false },
      'force-scrape': { type: 'boolean', default: false },
      'force-items': { type: 'boolean', default: false },
      'force-knowledge': { type: 'boolean', default: false },
      'force-digest': { type: 'boolean', default: false },
      'force-clips': { type: 'boolean', default: false },
      'force-cards': { type: 'boolean', default: false },
      'skip-clips': { type: 'boolean', default: false },
      'skip-cards': { type: 'boolean', default: false },
      'no-cover': { type: 'boolean', default: false },
      'no-fallback': { type: 'boolean', default: false },
      'no-proofread': { type: 'boolean', default: false },
      'proofread-provider': { type: 'string' },
    },
    allowPositionals: false,
  });

  const { fromDate, toDate, dates } = getMonthRange(values.month);
  const concurrency = Math.max(1, Math.min(4, Number(values.concurrency) || 2));

  logger.info(`=== 开始整月生成流水线：${fromDate} ~ ${toDate}（共 ${dates.length} 天，并发度 ${concurrency}）===`);

  // Phase 1: 顺序抓取当月核心报纸（已下载自动跳过）
  if (!values['skip-scrape']) {
    logger.info(`[Phase 1] 检查并抓取 ${fromDate} ~ ${toDate} 核心报刊 (${values.papers}, 版次 ${values.editions})...`);
    await scrapeTimeline({
      fromDate,
      toDate,
      targetPaper: values.papers,
      editions: values.editions,
      eventLabel: `百年前的今天 (${values.month})`,
      source: process.env.LIBRARY_SOURCE || 'auto',
      force: Boolean(values['force-scrape']),
      headless: true,
    });
  } else {
    logger.info('[Phase 1] 已跳过抓报阶段 (--skip-scrape)。');
  }

  // Phase 2: 并发执行知识锚定拆条 + 新闻联播成稿 + 跨模型校对 + 切片与卡片
  logger.info(`[Phase 2] 开始并发处理 ${dates.length} 天内容生成与校对...`);
  const results = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, dates.length) }, async () => {
    while (cursor < dates.length) {
      const date = dates[cursor++];
      try {
        const res = await processSingleDay(date, {
          style: values.style,
          forceItems: Boolean(values['force-items']),
          forceKnowledge: Boolean(values['force-knowledge']),
          forceDigest: Boolean(values['force-digest']),
          forceClips: Boolean(values['force-clips']),
          forceCards: Boolean(values['force-cards']),
          skipClips: Boolean(values['skip-clips']),
          skipCards: Boolean(values['skip-cards']),
          noCover: Boolean(values['no-cover']),
          noFallback: Boolean(values['no-fallback']),
          noProofread: Boolean(values['no-proofread']),
          proofreadProvider: values['proofread-provider'],
        });
        results.push(res);
        logger.info(`[进度 ${results.length}/${dates.length}] ${date} -> ${res.status} (校对: ${res.proofreader || '-'})`);
      } catch (err) {
        logger.error(`[${date}] 处理失败：${err.message}`);
        results.push({ date, status: 'error', error: err.message });
      }
    }
  });

  await Promise.all(workers);

  results.sort((a, b) => a.date.localeCompare(b.date));
  const okCount = results.filter((r) => r.status === 'ok').length;
  const errList = results.filter((r) => r.status !== 'ok');

  console.log('\n=== 整月生成汇总报告 ===');
  for (const r of results) {
    if (r.status === 'ok') {
      console.log(
        `[OK]   ${r.date} | 条目=${r.itemsCount} | 补充报命中=${r.fallbackMatched} (${r.fallbackPapersTried.join(',') || '-'}) | 校对=${r.proofreader}${r.proofreadChanged ? ' (已修订)' : ''}`
      );
    } else {
      console.log(`[FAIL] ${r.date} | ${r.status} | ${r.error}`);
    }
  }
  console.log(`合计：成功 ${okCount}/${dates.length} 天，失败/跳过 ${errList.length} 天。`);

  const summaryPath = path.join(getOutputDir(), `${values.month}_batch_summary.json`);
  await fs.writeFile(summaryPath, JSON.stringify({ month: values.month, results }, null, 2), 'utf8');
  logger.info(`批量运行报告已写入：${summaryPath}`);

  if (errList.length > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  logger.error(`整月生成流水线异常终止：${err.message}`);
  process.exit(1);
});
