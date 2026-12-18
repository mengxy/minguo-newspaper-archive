import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildXhsCoverPrompt } from './cover-prompt.js';
import { expandDateRange, parsePaperFilter } from './scraper.js';
import {
  extractDateNewsItems,
  generateHundredYearsDigest,
  loadDateNewsItems,
  loadDateTranscript,
  loadDigestPromptConfig,
  locateDateNewsClips,
  normalizeDigestStyle,
  previewDigestSelection,
  resetDigestPromptConfig,
  saveDateNewsItemsSelection,
  saveDigestPromptConfig,
  saveManualHundredYearsDigest,
  transcribeDatePages,
} from './summarizer.js';
import {
  fileExists,
  getHundredYearsAgoDate,
  isDirectRun,
  logger,
  parseEditionsSpec,
  readJson,
  sanitizeFilename,
  tryImportOptional,
  toMinguoDate,
} from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../web');
const PUBLIC_ASSETS_DIR = path.resolve(__dirname, 'public-site/assets');
const STATIC_ICON_FILES = new Set([
  '/logo.png',
  '/favicon.ico',
  '/favicon.svg',
  '/favicon-48x48.png',
  '/favicon-192x192.png',
  '/apple-touch-icon.png',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jp2': 'image/jp2',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

const SOURCE_LABELS = {
  'modernhistory.org.cn': '抗战与近代文献平台',
  'read.nlc.cn': '中国国家图书馆',
};

function getTimelinePath() {
  return path.resolve(process.cwd(), process.env.TIMELINE_PATH || './data/timeline.json');
}

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function formatSourceLabel(source) {
  return SOURCE_LABELS[source] || source || '未知来源';
}

/**
 * 聚合 data/timeline.json 与 output/ 目录下的元数据、高清影印图与多模态速览 Markdown
 */
export async function buildArchivePayload() {
  const timelinePath = getTimelinePath();
  const outputDir = getOutputDir();

  let timelineList = [];
  if (await fileExists(timelinePath)) {
    const parsed = await readJson(timelinePath);
    if (Array.isArray(parsed)) {
      timelineList = parsed;
    }
  }

  let outputEntries = [];
  if (await fileExists(outputDir)) {
    outputEntries = await fs.readdir(outputDir);
  }
  const outputFileSet = new Set(outputEntries);

  // 读取所有 YYYY-MM-DD_meta.json
  const metaByDate = new Map();
  for (const filename of outputEntries) {
    if (!filename.endsWith('_meta.json')) continue;
    try {
      const meta = await readJson(path.join(outputDir, filename));
      if (meta && meta.date) {
        metaByDate.set(meta.date, meta);
      }
    } catch (err) {
      logger.warn(`读取元数据 ${filename} 失败：${err.message}`);
    }
  }

  // 按日期合并 timeline.json 与临时抓取的 meta.json
  const mergedDates = new Map();
  for (const item of timelineList) {
    if (!item?.date) continue;
    mergedDates.set(item.date, {
      date: item.date,
      event: item.event || '',
      target_papers: Array.isArray(item.target_papers) ? item.target_papers : [],
      status: item.status || 'pending',
      completed_papers: Array.isArray(item.completed_papers) ? item.completed_papers : [],
      unavailable_papers: Array.isArray(item.unavailable_papers) ? item.unavailable_papers : [],
      completed_at: item.completed_at || null,
      last_error: item.last_error || null,
    });
  }

  for (const [date, meta] of metaByDate.entries()) {
    if (!mergedDates.has(date)) {
      const paperNames = Array.isArray(meta.papers)
        ? meta.papers.map((p) => p.paper_name).filter(Boolean)
        : [];
      mergedDates.set(date, {
        date,
        event: meta.event || `自定义日期 (${date})`,
        target_papers: paperNames,
        status: paperNames.length > 0 ? 'done' : 'pending',
        completed_papers: paperNames,
        unavailable_papers: [],
        completed_at: meta.scraped_at || null,
        last_error: null,
      });
    }
  }

  const paperCountMap = new Map();
  const sourceCountMap = new Map();
  let totalPapers = 0;
  let totalBytes = 0;
  let totalBriefs = 0;
  let scrapedNodes = 0;

  const nodes = [];
  const sortedDates = Array.from(mergedDates.keys()).sort((a, b) => a.localeCompare(b));

  for (const date of sortedDates) {
    const base = mergedDates.get(date);
    const meta = metaByDate.get(date) || null;
    const rawPapers = Array.isArray(meta?.papers) ? meta.papers : [];

    let minguoDate = meta?.minguo_date || '';
    if (!minguoDate) {
      try {
        minguoDate = toMinguoDate(date).eraLabel;
      } catch {
        minguoDate = '';
      }
    }

    const enrichedPapers = [];
    for (const paper of rawPapers) {
      const imageFilename = paper.image_path ? path.basename(paper.image_path) : '';
      const hasImage = Boolean(imageFilename && outputFileSet.has(imageFilename));
      const imageUrl = hasImage ? `/output/${encodeURIComponent(imageFilename)}` : null;

      const safePaper = sanitizeFilename(paper.paper_name);
      const briefFilename = `${date}_${safePaper}_新闻速览.md`;
      let briefUrl = null;
      let briefMarkdown = null;

      if (outputFileSet.has(briefFilename)) {
        try {
          briefMarkdown = await fs.readFile(path.join(outputDir, briefFilename), 'utf-8');
          briefUrl = `/output/${encodeURIComponent(briefFilename)}`;
          totalBriefs += 1;
        } catch {
          briefMarkdown = null;
        }
      }

      const sourceName = paper.source || 'unknown';
      const sourceLabel = formatSourceLabel(sourceName);
      const bytes = Number(paper.bytes) || 0;

      totalPapers += 1;
      totalBytes += bytes;
      paperCountMap.set(paper.paper_name, (paperCountMap.get(paper.paper_name) || 0) + 1);
      sourceCountMap.set(sourceName, (sourceCountMap.get(sourceName) || 0) + 1);

      const editionLabel = paper.edition || '第1版';
      const editionNumber =
        Number(paper.edition_number) || Number(/^第(\d+)版$/.exec(editionLabel)?.[1]) || 1;

      enrichedPapers.push({
        paper_name: paper.paper_name,
        edition: editionLabel,
        edition_number: editionNumber,
        total_pages: paper.total_pages || null,
        source: sourceName,
        source_label: sourceLabel,
        file_code: paper.file_code || null,
        scraped_at: paper.scraped_at || null,
        source_url: paper.source_url || null,
        image_filename: imageFilename || null,
        image_url: imageUrl,
        capture_method: paper.capture_method || null,
        intercepted_image_url: paper.intercepted_image_url || null,
        manifest_url: paper.manifest_url || null,
        dimensions: paper.dimensions || null,
        mime_type: paper.mime_type || 'image/jpeg',
        bytes,
        brief_filename: briefUrl ? briefFilename : null,
        brief_url: briefUrl,
        brief_markdown: briefMarkdown,
      });
    }

    enrichedPapers.sort(
      (a, b) =>
        a.paper_name.localeCompare(b.paper_name, 'zh-CN') ||
        (a.edition_number || 1) - (b.edition_number || 1)
    );

    const digestFilename = `${date}_百年前的今天_汇总稿.md`;
    let digestUrl = null;
    let digestMarkdown = null;
    if (outputFileSet.has(digestFilename)) {
      try {
        digestMarkdown = await fs.readFile(path.join(outputDir, digestFilename), 'utf-8');
        digestUrl = `/output/${encodeURIComponent(digestFilename)}`;
      } catch {
        digestMarkdown = null;
      }
    }

    if (enrichedPapers.length > 0) {
      scrapedNodes += 1;
    }

    const coverPngName = `${date}_小红书头图.png`;
    let xhsCoverImageUrl = null;
    if (outputFileSet.has(coverPngName)) {
      const st = await fs.stat(path.join(outputDir, coverPngName)).catch(() => null);
      xhsCoverImageUrl = `/output/${encodeURIComponent(coverPngName)}${
        st ? `?v=${Math.floor(st.mtimeMs)}` : ''
      }`;
    }
    const coverPromptInfo =
      digestMarkdown || enrichedPapers.length > 0
        ? buildXhsCoverPrompt({ date, minguoDate, digestMarkdown })
        : null;

    nodes.push({
      date,
      minguo_date: minguoDate,
      event: base.event || meta?.event || '',
      status: base.status,
      target_papers: base.target_papers,
      completed_papers: base.completed_papers,
      unavailable_papers: base.unavailable_papers,
      completed_at: base.completed_at,
      meta_filename: meta ? `${date}_meta.json` : null,
      meta_url: meta ? `/output/${encodeURIComponent(`${date}_meta.json`)}` : null,
      digest_filename: digestUrl ? digestFilename : null,
      digest_url: digestUrl,
      digest_markdown: digestMarkdown,
      xhs_cover_keywords: coverPromptInfo?.keywords || [],
      xhs_cover_prompt: coverPromptInfo?.prompt || '',
      xhs_cover_image_url: xhsCoverImageUrl,
      papers: enrichedPapers,
    });
  }

  const uniquePaperNames = Array.from(paperCountMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  const sources = Array.from(sourceCountMap.entries())
    .map(([id, count]) => ({ id, label: formatSourceLabel(id), count }))
    .sort((a, b) => b.count - a.count);

  const hyToday = getHundredYearsAgoDate({ offsetDays: 0 });
  const hyNext7 = getHundredYearsAgoDate({ offsetDays: 6 });
  const todayNode = nodes.find((n) => n.date === hyToday.isoDate) || null;
  const todayPaperNames = todayNode
    ? [...new Set((todayNode.papers || []).map((p) => p.paper_name))]
    : [];

  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
  const llmApiKey = (process.env.LLM_API_KEY || '').trim();
  const magpieBaseUrl = (process.env.MAGPIE_BASE_URL || '').trim();
  const llmBaseUrl = (process.env.LLM_BASE_URL || '').trim();
  const llmConfigured = Boolean(
    magpieBaseUrl ||
      /(?:127\.0\.0\.1|localhost):3425/i.test(llmBaseUrl) ||
      (geminiApiKey && geminiApiKey !== 'your_gemini_api_key_here') ||
      (llmApiKey && llmApiKey !== 'your_api_key_here')
  );

  return {
    generated_at: new Date().toISOString(),
    llm_configured: llmConfigured,
    hundred_years_today: {
      today_iso: hyToday.todayIso,
      target_date: hyToday.isoDate,
      minguo_date: hyToday.minguo.eraLabel,
      next_7_to: hyNext7.isoDate,
      has_scraped_today: Boolean(todayNode && todayNode.papers.length > 0),
      today_paper_names: todayPaperNames,
      today_edition_count: todayNode ? todayNode.papers.length : 0,
      has_digest_today: Boolean(todayNode?.digest_markdown),
    },
    stats: {
      total_nodes: nodes.length,
      scraped_nodes: scrapedNodes,
      total_papers: totalPapers,
      total_bytes: totalBytes,
      total_briefs: totalBriefs,
      unique_paper_names: uniquePaperNames,
      sources,
    },
    nodes,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function serveFileSafe(res, baseDir, relPath, options = {}) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relPath);

  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)
  ) {
    sendJson(res, 403, { error: 'Forbidden path' });
    return;
  }

  try {
    const stat = await fs.stat(resolvedTarget);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'File not found' });
      return;
    }

    const ext = path.extname(resolvedTarget).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(resolvedTarget);

    const headers = {
      'Content-Type': contentType,
      'Content-Length': data.length,
    };

    if (options.cacheControl) {
      headers['Cache-Control'] = options.cacheControl;
    }

    if (options.download) {
      const encodedName = encodeURIComponent(path.basename(resolvedTarget));
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodedName}`;
    }

    res.writeHead(200, headers);
    res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(res, 404, { error: 'File not found' });
      return;
    }
    logger.error(`读取静态文件失败 (${relPath}): ${error.message}`);
    sendJson(res, 500, { error: 'Internal server error' });
  }
}

/**
 * 网页端抓取任务管理器（内存队列，单任务串行防封控）
 */
const MAX_STORED_JOBS = 15;
const MAX_JOB_LOGS = 200;
const MAX_RANGE_DAYS = 62;

const jobStore = {
  jobs: [],
  activeJobId: null,
  activeProcess: null,
};

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

function classifyLogLevel(line, isErrStream = false) {
  if (isErrStream || /\[ERR\]|失败|Error:/i.test(line)) return 'error';
  if (/\[WARN\]|馆藏缺失|重试/.test(line)) return 'warn';
  if (/\[OK\]|已下载|已保存|处理完成|抓取任务结束/.test(line)) return 'ok';
  return 'info';
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new Error('JSON 请求体格式无效'));
      }
    });

    req.on('error', reject);
  });
}

function serializeJob(job) {
  return {
    id: job.id,
    status: job.status,
    params: job.params,
    progress: job.progress,
    created_at: job.created_at,
    started_at: job.started_at,
    finished_at: job.finished_at,
    exit_code: job.exit_code,
    error: job.error,
    logs: job.logs,
  };
}

function appendJobLog(job, seenDates, rawLine, isErrStream = false) {
  const clean = stripAnsi(rawLine).trim();
  if (!clean) return;

  const level = classifyLogLevel(clean, isErrStream);
  const timeMatch = /^\[(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\]\s*(.*)$/.exec(clean);
  const time = timeMatch ? timeMatch[1].slice(11) : new Date().toTimeString().slice(0, 8);
  const text = timeMatch ? timeMatch[2] : clean;

  job.logs.push({ time, level, text });
  if (job.logs.length > MAX_JOB_LOGS) {
    job.logs.splice(0, job.logs.length - MAX_JOB_LOGS);
  }

  const nodeMatch = /处理历史节点 \[(\d{4}-\d{2}-\d{2})/.exec(clean);
  if (nodeMatch) {
    job.progress.current_date = nodeMatch[1];
    seenDates.add(nodeMatch[1]);
    job.progress.processed_dates = seenDates.size;
  }

  const mhSavedMatch = /已下载《([^》]+)》(\d{4}-\d{2}-\d{2})\s+第(\d+)版/.exec(clean);
  const nlcSavedMatch = /已保存国图高清第(\d+)版原图：.*\/(\d{4}-\d{2}-\d{2})_([^_]+)_第\d+版/.exec(clean);
  if (mhSavedMatch) {
    job.progress.saved_count += 1;
    job.progress.recent_saved.unshift({
      date: mhSavedMatch[2],
      paper: mhSavedMatch[1],
      edition: `第${mhSavedMatch[3]}版`,
    });
    if (job.progress.recent_saved.length > 10) job.progress.recent_saved.pop();
  } else if (nlcSavedMatch) {
    job.progress.saved_count += 1;
    job.progress.recent_saved.unshift({
      date: nlcSavedMatch[2],
      paper: nlcSavedMatch[3],
      edition: `第${nlcSavedMatch[1]}版`,
    });
    if (job.progress.recent_saved.length > 10) job.progress.recent_saved.pop();
  }

  if (/\[馆藏缺失\]/.test(clean)) {
    job.progress.unavailable_count += 1;
  }

  const skippedNodeMatch = /日期 (\d{4}-\d{2}-\d{2}) 的状态已为 "done"，跳过/.exec(clean);
  if (skippedNodeMatch) {
    seenDates.add(skippedNodeMatch[1]);
    job.progress.processed_dates = seenDates.size;
    job.progress.skipped_count += 1;
  } else if (/已在断点记录中完成，跳过/.test(clean)) {
    job.progress.skipped_count += 1;
  }

  if (/在多次重试后仍失败/.test(clean)) {
    job.progress.failed_count += 1;
  }
}

function startScrapeJob({
  fromDate,
  toDate,
  papers,
  editions = [1],
  eventLabel = '',
  source = 'auto',
  force = false,
}) {
  if (jobStore.activeJobId) {
    const err = new Error('已有抓取任务正在运行，请等待完成或先中止当前任务。');
    err.statusCode = 409;
    throw err;
  }

  const dates = expandDateRange(fromDate, toDate);
  if (dates.length > MAX_RANGE_DAYS) {
    const err = new Error(`单次连续抓取区间不能超过 ${MAX_RANGE_DAYS} 天（当前选择了 ${dates.length} 天）。`);
    err.statusCode = 400;
    throw err;
  }

  if (!['auto', 'modernhistory', 'nlc'].includes(source)) {
    const err = new Error(`无效的数据源 "${source}"，可选值为 auto | modernhistory | nlc。`);
    err.statusCode = 400;
    throw err;
  }

  const paperList = parsePaperFilter(papers) || ['申报'];
  if (paperList.length > 10) {
    const err = new Error('单次任务最多选择 10 份报纸。');
    err.statusCode = 400;
    throw err;
  }

  const editionsList = parseEditionsSpec(editions, [1]);

  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const job = {
    id: jobId,
    status: 'running',
    params: {
      fromDate,
      toDate,
      papers: paperList,
      editions: editionsList,
      source,
      force: Boolean(force),
      totalDays: dates.length,
    },
    progress: {
      total_dates: dates.length,
      processed_dates: 0,
      current_date: null,
      saved_count: 0,
      unavailable_count: 0,
      skipped_count: 0,
      failed_count: 0,
      recent_saved: [],
    },
    created_at: now,
    started_at: now,
    finished_at: null,
    exit_code: null,
    error: null,
    logs: [],
  };

  jobStore.jobs.unshift(job);
  if (jobStore.jobs.length > MAX_STORED_JOBS) {
    jobStore.jobs.length = MAX_STORED_JOBS;
  }

  const args = [
    'src/index.js',
    '--from',
    fromDate,
    '--to',
    toDate,
    '--paper',
    paperList.join(','),
    '--editions',
    editionsList.join(','),
    '--source',
    source,
    ...(eventLabel ? ['--event', String(eventLabel)] : []),
    ...(force ? ['--force'] : []),
  ];

  const child = spawn(process.execPath, args, {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  jobStore.activeJobId = jobId;
  jobStore.activeProcess = child;

  const seenDates = new Set();
  const attachLineReader = (stream, isErrStream) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        appendJobLog(job, seenDates, line, isErrStream);
      }
    });
    stream.on('end', () => {
      if (buffer.trim()) {
        appendJobLog(job, seenDates, buffer, isErrStream);
        buffer = '';
      }
    });
  };

  attachLineReader(child.stdout, false);
  attachLineReader(child.stderr, true);

  child.on('error', (err) => {
    job.error = err.message;
    job.status = 'failed';
    job.finished_at = new Date().toISOString();
    if (jobStore.activeJobId === jobId) {
      jobStore.activeJobId = null;
      jobStore.activeProcess = null;
    }
  });

  child.on('close', (code, signal) => {
    if (jobStore.activeJobId === jobId) {
      jobStore.activeJobId = null;
      jobStore.activeProcess = null;
    }
    job.exit_code = code;
    job.finished_at = new Date().toISOString();
    if (job.status === 'cancelling' || signal === 'SIGTERM' || signal === 'SIGINT') {
      job.status = 'cancelled';
      appendJobLog(job, seenDates, '[WARN] 任务已被用户手动中止。', false);
    } else if (code === 0) {
      job.status = 'completed';
    } else {
      job.status = 'failed';
      job.error = job.error || `抓取进程异常退出 (exit code ${code})`;
    }
  });

  return serializeJob(job);
}

/**
 * 启动本地民国历史报纸数字档案馆 Web 服务
 */
export async function startServer(options = {}) {
  const host = options.host || process.env.WEB_HOST || '0.0.0.0';
  const port = Number(options.port ?? process.env.WEB_PORT) || 3000;
  const outputDir = getOutputDir();
  // 运营总览看板为私有运营模块：公开仓树里没有该目录，缺失时静默跳过（不影响 /ops-dashboard 以外的路由）
  const opsDashboard = await tryImportOptional('./ops-dashboard/http.js', import.meta.url);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
      const pathname = reqUrl.pathname;

      if (!['GET', 'HEAD', 'POST'].includes(req.method || '')) {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (
        opsDashboard &&
        (pathname === '/ops-dashboard' ||
          pathname.startsWith('/ops-dashboard/') ||
          pathname.startsWith('/api/ops-dashboard/'))
      ) {
        await opsDashboard.handleOpsRequest(req, res, reqUrl);
        return;
      }

      if (req.method === 'POST') {
        if (pathname === '/api/jobs') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          try {
            const job = startScrapeJob(body || {});
            sendJson(res, 201, { job });
          } catch (err) {
            sendJson(res, err.statusCode || 400, { error: err.message });
          }
          return;
        }

        const cancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
        if (cancelMatch) {
          const targetId = decodeURIComponent(cancelMatch[1]);
          const job = jobStore.jobs.find((j) => j.id === targetId);
          if (!job) {
            sendJson(res, 404, { error: '未找到指定任务' });
            return;
          }
          if (jobStore.activeJobId !== targetId || !jobStore.activeProcess) {
            sendJson(res, 409, { error: '该任务已结束，无法中止' });
            return;
          }
          job.status = 'cancelling';
          jobStore.activeProcess.kill('SIGTERM');
          sendJson(res, 200, { job: serializeJob(job) });
          return;
        }

        if (pathname === '/api/digest') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          const style = normalizeDigestStyle(body?.style);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const digest = await generateHundredYearsDigest(date, {
              style,
              selectedItemIds: Array.isArray(body?.selectedItemIds) ? body.selectedItemIds : undefined,
              useCuratedItems:
                body?.useCuratedItems !== undefined ? Boolean(body.useCuratedItems) : undefined,
            });
            const filename = path.basename(digest.markdownPath);
            const coverImg = digest.xhsCover?.imagePath
              ? `/output/${encodeURIComponent(path.basename(digest.xhsCover.imagePath))}?v=${Date.now()}`
              : null;
            sendJson(res, 200, {
              digest_filename: filename,
              digest_url: `/output/${encodeURIComponent(filename)}`,
              markdown: digest.content,
              used_images: digest.usedImages,
              source_mode: digest.sourceMode,
              selected_items_count: digest.selectedItemsCount,
              xhs_cover_keywords: digest.xhsCover?.keywords || [],
              xhs_cover_prompt: digest.xhsCover?.prompt || '',
              xhs_cover_image_url: coverImg,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/prompt') {
          let body;
          try {
            body = await readJsonBody(req, 262144);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          try {
            const config =
              body?.action === 'reset'
                ? await resetDigestPromptConfig()
                : await saveDigestPromptConfig(body || {});
            sendJson(res, 200, { config });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/transcribe') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const resOcr = await transcribeDatePages(date, {
              maxImages: body?.maxImages,
              force: Boolean(body?.force),
            });
            sendJson(res, 200, {
              date,
              transcript_path: resOcr.transcriptPath,
              ocr_stats: resOcr.ocrStats,
              pages: resOcr.pages,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/items/parse') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const parsed = await extractDateNewsItems(date, {
              maxImages: body?.maxImages,
              force: Boolean(body?.force),
              forceOcr: Boolean(body?.forceOcr),
            });
            const itemsData = await loadDateNewsItems(date);
            sendJson(res, 200, {
              date,
              items_path: parsed.itemsPath,
              reused_cache: parsed.reusedCache,
              model: parsed.model,
              elapsed_ms: parsed.elapsedMs,
              ocr_stats: parsed.ocrStats,
              items_data: itemsData,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/items/select') {
          let body;
          try {
            body = await readJsonBody(req, 262144);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const itemsData = await saveDateNewsItemsSelection(date, {
              selectedIds: body?.selectedIds,
              orderedIds: body?.orderedIds,
            });
            sendJson(res, 200, { date, items_data: itemsData });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/items/clips') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const clipRes = await locateDateNewsClips(date, {
              force: Boolean(body?.force),
              onlySelected: Boolean(body?.onlySelected),
            });
            sendJson(res, 200, {
              date,
              located_count: clipRes.locatedCount,
              skipped_count: clipRes.skippedCount,
              items_data: clipRes.itemsData,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/xhs-cards') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const xhsCardsMod = await tryImportOptional('./xhs-cards.js', import.meta.url);
            if (!xhsCardsMod?.generateXhsCards) {
              sendJson(res, 501, { error: '当前环境未启用小红书切片图文卡模块' });
              return;
            }
            const cardRes = await xhsCardsMod.generateXhsCards(date, {
              force: Boolean(body?.force),
              maxCards: body?.maxCards,
            });
            const cardsData = cardRes.cards_data
              ? {
                  ...cardRes.cards_data,
                  cards: (cardRes.cards_data.cards || []).map((c) => ({
                    ...c,
                    card_url: `/xhs-cards/${date}/${encodeURIComponent(c.card_file)}`,
                  })),
                }
              : null;
            sendJson(res, 200, {
              date,
              generated_count: cardRes.generated_count,
              skipped: cardRes.skipped,
              cards_data: cardsData,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/test') {
          let body;
          try {
            body = await readJsonBody(req, 262144);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          const style = normalizeDigestStyle(body?.style);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 测试日期' });
            return;
          }
          try {
            const digest = await generateHundredYearsDigest(date, {
              style,
              maxImages: body?.maxImages,
              temperature: body?.temperature,
              systemPrompt: body?.systemPrompt,
              userPrompt: body?.userPrompt,
              forceOcr: Boolean(body?.forceOcr),
              selectedItemIds: Array.isArray(body?.selectedItemIds) ? body.selectedItemIds : undefined,
              useCuratedItems:
                body?.useCuratedItems !== undefined ? Boolean(body.useCuratedItems) : undefined,
              previewOnly: !body?.overwrite,
            });
            const filename = digest.markdownPath ? path.basename(digest.markdownPath) : null;
            sendJson(res, 200, {
              preview_only: digest.previewOnly,
              digest_filename: filename,
              digest_url: filename ? `/output/${encodeURIComponent(filename)}` : null,
              markdown: digest.content,
              used_images: digest.usedImages,
              usage: digest.usage,
              model: digest.model,
              provider: digest.provider,
              elapsed_ms: digest.elapsedMs,
              ocr_stats: digest.ocrStats,
              source_mode: digest.sourceMode,
              selected_items_count: digest.selectedItemsCount,
              rendered_system_prompt: digest.renderedSystemPrompt,
              rendered_user_prompt: digest.renderedUserPrompt,
              xhs_cover_keywords: digest.xhsCover?.keywords || [],
              xhs_cover_prompt: digest.xhsCover?.prompt || '',
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/save') {
          let body;
          try {
            body = await readJsonBody(req, 524288);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          try {
            const saved = await saveManualHundredYearsDigest(body?.date, body?.markdown);
            const filename = path.basename(saved.markdownPath);
            const coverImg = saved.xhsCover?.imagePath
              ? `/output/${encodeURIComponent(path.basename(saved.xhsCover.imagePath))}?v=${Date.now()}`
              : null;
            sendJson(res, 200, {
              digest_filename: filename,
              digest_url: `/output/${encodeURIComponent(filename)}`,
              markdown: saved.content,
              xhs_cover_keywords: saved.xhsCover?.keywords || [],
              xhs_cover_prompt: saved.xhsCover?.prompt || '',
              xhs_cover_image_url: coverImg,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        if (pathname === '/api/digest/cover') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          const date = String(body?.date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
            return;
          }
          try {
            const coverMod = await tryImportOptional('./cover-generator.js', import.meta.url);
            if (!coverMod?.generateXhsCover) {
              sendJson(res, 501, { error: '当前环境未启用封面图生成模块' });
              return;
            }
            const keywords = Array.isArray(body?.keywords)
              ? body.keywords.map((s) => String(s || '').trim()).filter(Boolean)
              : null;
            const resCover = await coverMod.generateXhsCover(date, { keywords, force: true });
            const imageUrl = resCover.imagePath
              ? `/output/${encodeURIComponent(path.basename(resCover.imagePath))}?v=${Date.now()}`
              : null;
            sendJson(res, 200, {
              date: resCover.date,
              keywords: resCover.keywords,
              prompt: resCover.prompt,
              image_url: imageUrl,
              mode: resCover.mode,
            });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
          }
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        await serveFileSafe(res, WEB_DIR, 'index.html', { cacheControl: 'no-cache' });
        return;
      }

      if (pathname === '/styles.css' || pathname === '/app.js') {
        await serveFileSafe(res, WEB_DIR, pathname.slice(1), { cacheControl: 'no-cache' });
        return;
      }

      if (STATIC_ICON_FILES.has(pathname)) {
        await serveFileSafe(res, PUBLIC_ASSETS_DIR, pathname.slice(1), {
          cacheControl: 'public, max-age=86400',
        });
        return;
      }

      if (pathname === '/api/digest/items') {
        const dateParam = (reqUrl.searchParams.get('date') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
          sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
          return;
        }
        const itemsData = await loadDateNewsItems(dateParam);
        sendJson(res, 200, {
          date: dateParam,
          exists: Boolean(itemsData),
          items_data: itemsData,
        });
        return;
      }

      if (pathname === '/api/digest/xhs-cards') {
        const dateParam = (reqUrl.searchParams.get('date') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
          sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
          return;
        }
        const xhsCardsMod = await tryImportOptional('./xhs-cards.js', import.meta.url);
        const raw = xhsCardsMod?.loadDateXhsCards ? await xhsCardsMod.loadDateXhsCards(dateParam) : null;
        const cardsData = raw
          ? {
              ...raw,
              cards: (raw.cards || []).map((c) => ({
                ...c,
                card_url: `/xhs-cards/${dateParam}/${encodeURIComponent(c.card_file)}`,
              })),
            }
          : null;
        sendJson(res, 200, {
          date: dateParam,
          exists: Boolean(cardsData),
          cards_data: cardsData,
        });
        return;
      }

      if (pathname === '/api/digest/transcript') {
        const dateParam = (reqUrl.searchParams.get('date') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
          sendJson(res, 400, { error: '请提供有效的 YYYY-MM-DD 日期参数' });
          return;
        }
        const transcript = await loadDateTranscript(dateParam);
        sendJson(res, 200, {
          date: dateParam,
          exists: Boolean(transcript),
          transcript,
        });
        return;
      }

      if (pathname === '/api/digest/prompt') {
        const config = await loadDigestPromptConfig();
        const dateParam = (reqUrl.searchParams.get('date') || '').trim();
        const maxImages = Number(reqUrl.searchParams.get('maxImages')) || config.defaultMaxImages;
        let selectionPreview = null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
          try {
            selectionPreview = await previewDigestSelection(dateParam, maxImages);
          } catch (err) {
            selectionPreview = { error: err.message };
          }
        }
        sendJson(res, 200, { config, selection_preview: selectionPreview });
        return;
      }

      if (pathname === '/api/archive') {
        const payload = await buildArchivePayload();
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === '/api/jobs') {
        sendJson(res, 200, {
          active_job_id: jobStore.activeJobId,
          jobs: jobStore.jobs.map(serializeJob),
        });
        return;
      }

      if (pathname.startsWith('/clips/')) {
        const match = /^\/clips\/(\d{4}-\d{2}-\d{2})\/([a-zA-Z0-9._-]+)$/.exec(pathname);
        if (!match) {
          sendJson(res, 403, { error: 'Invalid clip path' });
          return;
        }
        const [, clipDate, clipName] = match;
        const isDownload = reqUrl.searchParams.get('download') === '1';
        await serveFileSafe(res, path.join(outputDir, 'clips', clipDate), clipName, {
          download: isDownload,
          cacheControl: 'public, max-age=3600',
        });
        return;
      }

      if (pathname.startsWith('/xhs-cards/')) {
        const match = /^\/xhs-cards\/(\d{4}-\d{2}-\d{2}(?:-livelihood)?)\/([a-zA-Z0-9._-]+)$/.exec(pathname);
        if (!match) {
          sendJson(res, 403, { error: 'Invalid xhs-card path' });
          return;
        }
        const [, cardDate, cardName] = match;
        const isDownload = reqUrl.searchParams.get('download') === '1';
        await serveFileSafe(res, path.join(outputDir, 'xhs-cards', cardDate), cardName, {
          download: isDownload,
          cacheControl: 'public, max-age=3600',
        });
        return;
      }

      if (pathname.startsWith('/xhs-terms/')) {
        const match = /^\/xhs-terms\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/.exec(pathname);
        if (!match) {
          sendJson(res, 403, { error: 'Invalid xhs-terms path' });
          return;
        }
        const [, slug, fileName] = match;
        const isDownload = reqUrl.searchParams.get('download') === '1';
        await serveFileSafe(res, path.join(outputDir, 'xhs-terms', slug), fileName, {
          download: isDownload,
          cacheControl: 'no-cache',
        });
        return;
      }

      if (pathname.startsWith('/output/')) {
        const rawSeg = pathname.slice('/output/'.length);
        let decodedName;
        try {
          decodedName = decodeURIComponent(rawSeg);
        } catch {
          sendJson(res, 400, { error: 'Invalid filename encoding' });
          return;
        }

        if (!decodedName || decodedName.includes('/') || decodedName.includes('\\') || decodedName.includes('..')) {
          sendJson(res, 403, { error: 'Invalid file path' });
          return;
        }

        const isDownload = reqUrl.searchParams.get('download') === '1';
        await serveFileSafe(res, outputDir, decodedName, {
          download: isDownload,
          cacheControl: 'public, max-age=3600',
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      logger.error(`HTTP 请求处理异常：${error.message}`);
      sendJson(res, 500, { error: error.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const localHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const url = `http://${localHost}:${port}`;
  logger.success(`民国历史报纸数字档案馆已启动（本机）：${url}`);
  if (host === '0.0.0.0') {
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
      for (const addr of addrs || []) {
        if (addr.family === 'IPv4' && !addr.internal) {
          logger.success(`民国历史报纸数字档案馆已启动（内网）：http://${addr.address}:${port}`);
        }
      }
    }
  }
  logger.info('按 Ctrl+C 停止服务。');

  const shutdown = () => {
    logger.info('正在关闭 Web 服务...');
    if (jobStore.activeProcess) {
      jobStore.activeProcess.kill('SIGTERM');
    }
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return { server, url };
}

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      host: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  npm run web [-- --port 3000 --host 0.0.0.0]

选项:
  --port <端口号>   指定监听端口（默认 3000）
  --host <主机名>   指定绑定地址（默认 0.0.0.0，支持局域网/内网访问）
`);
    process.exit(0);
  }

  startServer({
    port: values.port ? Number(values.port) : undefined,
    host: values.host,
  }).catch((error) => {
    logger.error(`启动 Web 服务失败：${error.message}`);
    process.exit(1);
  });
}
