import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { catalogDatePages } from './article-catalog.js';
import { buildPublicStaticSite } from './public-site/build.js';
import { syncArchiveToD1 } from './public-site/d1-sync.js';
import { scrapeTimeline } from './scraper.js';
import {
  ensureDateTranscript,
  extractDateNewsItems,
  generateHundredYearsDigest,
  locateDateNewsClips,
  normalizeDigestStyle,
  selectBalancedEditions,
} from './summarizer.js';
import {
  fileExists,
  getEventLookaheadDays,
  getHundredYearsAgoDate,
  isDirectRun,
  logger,
  parseEditionsSpec,
  readJson,
  shiftIsoDate,
  toMinguoDate,
  tryImportOptional,
} from './utils.js';

// 仅用于公网 bainian.today / 内网工作台 / MCP 展示（小红书发稿已收拢至 xhs-editorial 队列，不再跑旧版 xhs-livelihood）
const coverGeneratorMod = await tryImportOptional('./cover-generator.js', import.meta.url);
const xhsCardsMod = await tryImportOptional('./xhs-cards.js', import.meta.url);
const xQueueMod = await tryImportOptional('./x-queue.js', import.meta.url);
const generateXhsCover = coverGeneratorMod?.generateXhsCover || null;
const generateXhsCards = xhsCardsMod?.generateXhsCards || null;
const generateXQueue = xQueueMod?.generateXQueue || null;

const execFileAsync = promisify(execFile);

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getEditorialPrefetchDays(override) {
  const raw =
    override !== undefined && override !== null && override !== ''
      ? override
      : process.env.EDITORIAL_PREFETCH_DAYS;
  if (raw === undefined || raw === null || raw === '') return 3;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 3;
  return Math.max(0, Math.min(7, Math.round(n)));
}

/**
 * 每日自动执行流水线：抓取当日及前瞻窗口报纸 -> 生成汇总稿与官网展示素材 -> 构建并部署 Cloudflare -> 预备 T+3 编稿底料（OCR + SQLite 编目）
 */
export async function runDailyJob(options = {}) {
  const hy = getHundredYearsAgoDate({ offsetDays: 0 });
  const targetDate =
    options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date) ? options.date : hy.isoDate;
  const defaultPapers =
    targetDate >= '1941-05-16' ? '申报,大公报,益世报,晨报,解放日报' : '申报,大公报,益世报,晨报';
  const targetPaper = options.papers || defaultPapers;
  const editions = parseEditionsSpec(options.editions || '1-4', [1, 2, 3, 4]);
  const style = normalizeDigestStyle(options.style);
  const forceScrape = Boolean(options.forceScrape);
  const forceItems = Boolean(options.forceItems);
  const forceDigest = Boolean(options.forceDigest);
  const forceCover = Boolean(options.forceCover);
  const forceClips = Boolean(options.forceClips);
  const forceCards = Boolean(options.forceCards);
  const noFallback = Boolean(options.noFallback);
  const noProofread = Boolean(options.noProofread);
  const proofreadProvider = options.proofreadProvider;
  const noCover = Boolean(options.noCover);
  const noClips = Boolean(options.noClips);
  const noCards = Boolean(options.noCards);
  const noDeploy = Boolean(options.noDeploy);
  const lookaheadDays = getEventLookaheadDays(options.lookaheadDays);
  const prefetchDays = getEditorialPrefetchDays(options.prefetchDays);
  const scrapeHorizonDays = Math.max(lookaheadDays, prefetchDays);
  const scrapeToDate =
    scrapeHorizonDays > 0 ? shiftIsoDate(targetDate, scrapeHorizonDays) || targetDate : targetDate;

  const outputDir = getOutputDir();
  logger.info(
    `=== 启动每日《百年前的今天》自动生产流水线 (${targetDate}${
      scrapeHorizonDays > 0
        ? `，事件窗口 T+${lookaheadDays} / 编稿预抓窗口 ${targetDate}..${scrapeToDate}`
        : ''
    }) ===`
  );

  // 1. 抓取当日及前瞻/预抓窗口（T ~ T+max(lookaheadDays, prefetchDays)，已抓取的日期与版面内部自动跳过）
  await scrapeTimeline({
    fromDate: targetDate,
    toDate: targetDate,
    targetPaper,
    editions,
    eventLabel: `百年前的今天 (${hy.todayIso})`,
    source: process.env.LIBRARY_SOURCE || 'auto',
    force: forceScrape,
    headless: true,
  });
  if (scrapeHorizonDays > 0 && scrapeToDate > targetDate) {
    try {
      await scrapeTimeline({
        fromDate: shiftIsoDate(targetDate, 1) || targetDate,
        toDate: scrapeToDate,
        targetPaper,
        editions,
        eventLabel: `百年前的今天前瞻与编稿预抓窗口 (${targetDate} -> ${scrapeToDate})`,
        source: process.env.LIBRARY_SOURCE || 'auto',
        force: false,
        headless: true,
      });
    } catch (err) {
      logger.warn(`[前瞻窗口] 抓取 ${targetDate} 后续报面（至 ${scrapeToDate}）失败，降级使用已就绪日期：${err.message}`);
    }
  }

  // 2. 知识锚定拆条 + 检查或生成跨报汇总稿
  const digestPath = path.join(outputDir, `${targetDate}_百年前的今天_汇总稿.md`);
  if (forceItems) {
    await extractDateNewsItems(targetDate, {
      force: true,
      enableFallback: !noFallback,
      lookaheadDays,
    });
  }
  let generatedDigestNow = false;
  if (forceDigest || forceItems || !(await fileExists(digestPath))) {
    await generateHundredYearsDigest(targetDate, {
      style,
      skipCoverImage: noCover,
      enableFallback: !noFallback,
      skipProofread: noProofread,
      proofreadProvider,
      lookaheadDays,
    });
    generatedDigestNow = true;
  } else {
    logger.info(`已存在 ${targetDate} 汇总稿，跳过大模型重复生成（可用 --force-digest 重生成）。`);
  }

  // 2.5 定位裁剪选中新闻块的原报局部截图（不阻塞发布主链路）
  let clipsLocated = 0;
  const itemsJsonPath = path.join(outputDir, `${targetDate}_新闻条目.json`);
  if (!noClips && (await fileExists(itemsJsonPath))) {
    try {
      const clipRes = await locateDateNewsClips(targetDate, {
        onlySelected: true,
        force: forceClips,
      });
      clipsLocated = clipRes?.locatedCount || 0;
    } catch (err) {
      logger.warn(`新闻块定位裁剪失败，跳过并继续流水线：${err.message}`);
    }
  }

  // 3. 确保官网展示用 3:4 头图 Prompt（及可选封面图）就绪（仅服务公网/工作台/MCP 展示）
  const coverRes = generateXhsCover
    ? await generateXhsCover(targetDate, {
        promptOnly: noCover,
        force: forceCover || generatedDigestNow,
      })
    : null;

  // 3.5 生成官网展示用 3:4 复古报摘切片图文卡（仅服务公网/工作台/MCP 展示，不阻塞发布主链路）
  let xhsCardsCount = 0;
  if (generateXhsCards && !noCards && (await fileExists(itemsJsonPath))) {
    try {
      const cardRes = await generateXhsCards(targetDate, {
        force: forceCards || generatedDigestNow,
      });
      xhsCardsCount = cardRes?.cards_data?.count || 0;
    } catch (err) {
      logger.warn(`官网 3:4 切片图文卡生成失败，跳过并继续流水线：${err.message}`);
    }
  }

  // 3.6 生成当日 X 推文预备队列（output/x-queue/<date>/queue.json），不阻塞主链路
  let xQueueCount = 0;
  if (generateXQueue && (await fileExists(itemsJsonPath))) {
    try {
      const xqRes = await generateXQueue(targetDate, {
        force: forceClips || generatedDigestNow,
      });
      xQueueCount = xqRes?.queue?.posts?.length || 0;
    } catch (err) {
      logger.warn(`X 推文预备队列生成失败，跳过并继续流水线：${err.message}`);
    }
  }

  // 4. 构建静态站点并可选发布到 Cloudflare
  let deployed = false;
  let distDir = null;
  if (!noDeploy) {
    const built = await buildPublicStaticSite();
    distDir = built.distDir;
    try {
      logger.info('正在同步公开窗口全报结构化档案至 Cloudflare D1 (bainian-archive)...');
      await syncArchiveToD1({ remote: true });
    } catch (err) {
      logger.warn(`Cloudflare D1 同步失败，将继续部署静态站：${err.message}`);
    }
    const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    logger.info('正在通过 Wrangler 发布到 Cloudflare Workers (bainian.today)...');
    const { stdout, stderr } = await execFileAsync(npxBin, ['wrangler', 'deploy'], {
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stdout?.trim()) logger.info(stdout.trim());
    if (stderr?.trim()) logger.warn(stderr.trim());
    deployed = true;
    logger.success(`每日流水线已上线发布：https://bainian.today/day/${targetDate}/`);

    // 4.5 可选：若配置了百度搜索资源平台主动推送令牌，则推送当日新页面
    const baiduToken = (process.env.BAIDU_PUSH_TOKEN || '').trim();
    const baiduSite = (process.env.BAIDU_PUSH_SITE || process.env.PUBLIC_SITE_URL || 'https://bainian.today').replace(
      /\/+$/,
      ''
    );
    if (baiduToken) {
      try {
        const pushUrls = [`${baiduSite}/`, `${baiduSite}/day/${targetDate}/`, `${baiduSite}/archive/`];
        const endpoint = `http://data.zz.baidu.com/urls?site=${encodeURIComponent(
          baiduSite
        )}&token=${encodeURIComponent(baiduToken)}`;
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: pushUrls.join('\n'),
        });
        const respText = await resp.text();
        if (resp.ok) {
          logger.info(`百度主动推送成功：${respText}`);
        } else {
          logger.warn(`百度主动推送返回非 200 (${resp.status})：${respText}`);
        }
      } catch (err) {
        logger.warn(`百度主动推送失败，已跳过：${err.message}`);
      }
    }
  }

  // 5. 为 T-2 编稿选题提前预备 T+1..T+prefetchDays 的 OCR 转录与 SQLite 全量编目（公网门禁不泄露，已缓存自动秒过）
  const prefetchedDates = [];
  if (prefetchDays > 0) {
    for (let offset = 1; offset <= prefetchDays; offset += 1) {
      const futureDate = shiftIsoDate(targetDate, offset);
      if (!futureDate) continue;
      const metaPath = path.join(outputDir, `${futureDate}_meta.json`);
      if (!(await fileExists(metaPath))) continue;
      try {
        const meta = await readJson(metaPath);
        const allPapers = Array.isArray(meta?.papers) ? meta.papers : [];
        const selectedPages = selectBalancedEditions(allPapers, 8);
        if (selectedPages.length === 0) continue;
        const minguoDate = meta?.minguo_date || toMinguoDate(futureDate);
        const ocrRes = await ensureDateTranscript(futureDate, selectedPages, {
          force: false,
          minguoDate,
        });
        await catalogDatePages(futureDate, {
          pages: ocrRes?.pages,
          force: false,
          minguoDate,
        });
        if (generateXQueue && (await fileExists(path.join(outputDir, `${futureDate}_新闻条目.json`)))) {
          await generateXQueue(futureDate, { force: false });
        }
        prefetchedDates.push(futureDate);
      } catch (err) {
        logger.warn(`[编稿底料预备] ${futureDate} OCR/编目失败，已跳过：${err.message}`);
      }
    }
  }

  const coverImagePath = path.join(outputDir, `${targetDate}_小红书头图.png`);
  const summary = {
    date: targetDate,
    digest_path: (await fileExists(digestPath)) ? digestPath : null,
    cover_prompt_path: coverRes?.promptPath || null,
    cover_image_path: (await fileExists(coverImagePath)) ? coverImagePath : null,
    keywords: coverRes?.keywords || null,
    main_headline: coverRes?.mainHeadline || null,
    subtitle: coverRes?.subtitle || null,
    cover_prompt: coverRes?.prompt || null,
    clips_located: clipsLocated,
    xhs_cards_count: xhsCardsCount,
    x_queue_count: xQueueCount,
    prefetched_dates: prefetchedDates,
    dist_dir: distDir,
    deployed,
  };

  console.log(`DAILY_JOB_RESULT=${JSON.stringify(summary)}`);
  return summary;
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      papers: { type: 'string' },
      editions: { type: 'string' },
      style: { type: 'string', default: 'xiaohongshu' },
      'force-scrape': { type: 'boolean', default: false },
      'force-items': { type: 'boolean', default: false },
      'force-digest': { type: 'boolean', default: false },
      'force-cover': { type: 'boolean', default: false },
      'force-clips': { type: 'boolean', default: false },
      'force-cards': { type: 'boolean', default: false },
      'no-fallback': { type: 'boolean', default: false },
      'no-proofread': { type: 'boolean', default: false },
      'proofread-provider': { type: 'string' },
      'no-cover': { type: 'boolean', default: false },
      'no-clips': { type: 'boolean', default: false },
      'no-cards': { type: 'boolean', default: false },
      'no-deploy': { type: 'boolean', default: false },
      'lookahead-days': { type: 'string' },
      'prefetch-days': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  npm run daily [-- [选项]]
  node src/daily-job.js [--date YYYY-MM-DD] [--no-cover] [--no-clips] [--no-cards] [--no-deploy] [--force-items] [--force-digest] [--no-fallback] [--no-proofread] [--proofread-provider auto|codex|deepseek] [--lookahead-days 2] [--prefetch-days 3]
`);
    return;
  }

  await runDailyJob({
    date: values.date,
    papers: values.papers,
    editions: values.editions,
    style: values.style,
    forceScrape: values['force-scrape'],
    forceItems: values['force-items'],
    forceDigest: values['force-digest'],
    forceCover: values['force-cover'],
    forceClips: values['force-clips'],
    forceCards: values['force-cards'],
    noFallback: values['no-fallback'],
    noProofread: values['no-proofread'],
    proofreadProvider: values['proofread-provider'],
    noCover: values['no-cover'],
    noClips: values['no-clips'],
    noCards: values['no-cards'],
    noDeploy: values['no-deploy'],
    lookaheadDays: values['lookahead-days'] !== undefined ? Number(values['lookahead-days']) : undefined,
    prefetchDays: values['prefetch-days'] !== undefined ? Number(values['prefetch-days']) : undefined,
  });
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    logger.error(`每日自动流水线执行失败：${err.message}`);
    process.exit(1);
  });
}
