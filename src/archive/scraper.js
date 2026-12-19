import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import selectors from '../../config/selectors.js';
import { ensureAuthStateExists, isSessionExpired } from './auth.js';
import { launchHeadlessBrowser } from '../shared/browser-launch.js';
import {
  ArchiveNotFoundError,
  detectImageFormat,
  ensureDir,
  fileExists,
  isDirectRun,
  logger,
  parseEditionsSpec,
  randomDelay,
  readJson,
  sanitizeFilename,
  SessionExpiredError,
  sleep,
  toMinguoDate,
  withRetry,
  writeJsonAtomic,
} from '../shared/utils.js';

function getTimelinePath() {
  return path.resolve(process.cwd(), process.env.TIMELINE_PATH || './data/timeline.json');
}

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

/**
 * 在 modernhistory.org.cn 中解析目标报纸的候选 fileCode 列表
 */
async function resolveModernHistoryFileCodes(context, paperName) {
  const aliases = selectors.modernhistory?.paperAliases?.[paperName];
  if (Array.isArray(aliases) && aliases.length > 0) {
    return aliases;
  }

  const res = await context.request.post(selectors.modernhistory.searchApi, {
    headers: {
      'Content-Type': 'application/json',
      Referer: `${selectors.modernhistory.baseUrl}/`,
    },
    data: {
      secondKeyword: '',
      currentPage: 1,
      docType: 'bz',
      keyword: paperName,
      pageSize: 10,
      firstFieldName: '',
      secondFieldName: '',
      secondFieldValue: '',
      orderByDownload: '',
      orderByGmtCreate: '',
      orderByPublishTime: '',
    },
  });

  if (!res.ok()) {
    throw new Error(`modernhistory 检索接口异常 (HTTP ${res.status()})`);
  }

  const json = await res.json();
  const list = json?.result?.dataList || [];
  const exactMatches = [];
  const partialMatches = [];

  for (const item of list) {
    const cleanTitle = String(item.title || '')
      .replace(/<[^>]+>/g, '')
      .replace(/[《》\s]/g, '')
      .trim();
    if (!item.fileCode) continue;
    if (cleanTitle === paperName) {
      exactMatches.push(item.fileCode);
    } else if (cleanTitle.includes(paperName)) {
      partialMatches.push(item.fileCode);
    }
  }

  return [...new Set([...exactMatches, ...partialMatches])];
}

/**
 * 从 IIIF info.json 计算平台允许的最大无 403 高清抓取宽度序列
 */
function buildCandidateIiifWidths(info) {
  const width = Number(info?.width) || 1200;
  const height = Number(info?.height) || 1600;
  const maxArea = Number(info?.maxArea) || 0;
  const widths = [];

  if (!maxArea || width * height <= maxArea) {
    widths.push(width);
  } else {
    const safeMaxW = Math.floor(Math.sqrt((maxArea * width) / height));
    if (safeMaxW > 0) widths.push(safeMaxW);
  }

  const sizeList = Array.isArray(info?.sizes) ? info.sizes : [];
  for (const s of [...sizeList].sort((a, b) => b.width - a.width)) {
    if (!s?.width) continue;
    if (!maxArea || s.width * s.height <= maxArea) {
      widths.push(s.width);
    }
  }

  widths.push(1200, 766);
  return [...new Set(widths.filter((w) => Number.isFinite(w) && w > 0))];
}

/**
 * 从 IIIF Base URL 获取 info.json 并按合法最大宽度下载原图
 */
async function downloadIiifImage(context, iiifBase, headers) {
  let info = null;
  try {
    const infoRes = await context.request.get(`${iiifBase}/info.json`, { headers });
    if (infoRes.ok()) {
      info = await infoRes.json();
    }
  } catch {
    // 若 info.json 读取失败则使用默认候选宽度
  }

  const candidateWidths = buildCandidateIiifWidths(info);
  for (const w of candidateWidths) {
    const imgUrl = `${iiifBase}/full/${w},/0/default.jpg`;
    const imgRes = await context.request.get(imgUrl, { headers });
    if (!imgRes.ok()) {
      logger.debug(`IIIF 宽度 ${w} 返回 HTTP ${imgRes.status()}，尝试下一档分辨率...`);
      continue;
    }
    const buf = await imgRes.body();
    const fmt = detectImageFormat(buf);
    if (fmt) {
      return { buf, imgUrl, fmt, info, selectedWidth: w };
    }
  }
  return null;
}

/**
 * 适配器 1：从抗日战争与近代中日关系文献数据平台 (modernhistory.org.cn) 抓取指定版次列表高清 IIIF 原图
 */
async function scrapeFromModernHistory(context, dateInfo, paperName, outputDir, editions = [1]) {
  const mhConfig = selectors.modernhistory;
  const headers = { Referer: `${mhConfig.baseUrl}/` };
  const candidateCodes = await resolveModernHistoryFileCodes(context, paperName);

  if (candidateCodes.length === 0) {
    throw new ArchiveNotFoundError(`modernhistory.org.cn 未检索到《${paperName}》的馆藏条目。`);
  }

  let matchedCode = null;
  let matchedIiif = null;

  for (const fileCode of candidateCodes) {
    const dirUrl =
      `${mhConfig.directoryApi}?currentPage=1&pageSize=5` +
      `&fileCode=${encodeURIComponent(fileCode)}&uniqTag=${encodeURIComponent(dateInfo.isoDate)}`;
    const dirRes = await context.request.get(dirUrl, { headers });
    if (!dirRes.ok()) continue;

    const dirJson = await dirRes.json();
    const firstItem = dirJson?.result?.dataList?.[0]?.iiifObj;
    if (firstItem && (firstItem.imgUrl || firstItem.jsonUrl)) {
      matchedCode = fileCode;
      matchedIiif = firstItem;
      break;
    }
  }

  if (!matchedIiif) {
    let yearHint = '';
    try {
      const yRes = await context.request.get(`${mhConfig.yearsApi}/${encodeURIComponent(candidateCodes[0])}`, { headers });
      if (yRes.ok()) {
        const yJson = await yRes.json();
        const years = Array.isArray(yJson?.result) ? yJson.result : [];
        if (years.length > 0) {
          yearHint = `（主库已收录年份示例：${years[0]} ~ ${years[years.length - 1]}，共 ${years.length} 个年份）`;
        }
      }
    } catch {
      // 忽略补充年份提示错误
    }
    throw new ArchiveNotFoundError(
      `modernhistory.org.cn 馆藏《${paperName}》暂无 ${dateInfo.isoDate} 期次${yearHint}。`
    );
  }

  // 读取 IIIF Manifest 获取全期版面序列
  let canvases = [];
  if (matchedIiif.jsonUrl) {
    try {
      const mRes = await context.request.get(matchedIiif.jsonUrl, { headers });
      if (mRes.ok()) {
        const manifest = await mRes.json();
        canvases = manifest?.sequences?.[0]?.canvases || [];
      }
    } catch (err) {
      logger.warn(`读取 IIIF Manifest 失败（${err.message}），回退使用目录默认图地址。`);
    }
  }

  const totalPages = canvases.length || null;
  const safePaper = sanitizeFilename(paperName);
  const sourceUrl = mhConfig.detailUrlTemplate
    .replace('{fileCode}', encodeURIComponent(matchedCode))
    .replace('{title}', encodeURIComponent(`《${paperName}》`));

  const captures = [];
  for (let idx = 0; idx < editions.length; idx += 1) {
    const ed = editions[idx];
    let iiifBase = null;

    if (canvases.length > 0) {
      if (ed > canvases.length) {
        logger.info(`[modernhistory.org.cn] 《${paperName}》${dateInfo.isoDate} 当期共 ${canvases.length} 版，跳过第${ed}版。`);
        continue;
      }
      const targetCanvas = canvases[ed - 1];
      const resource = targetCanvas?.images?.[0]?.resource;
      const serviceId = resource?.service?.['@id'] || resource?.['@id'];
      if (serviceId && /^https?:\/\//i.test(serviceId)) {
        iiifBase = serviceId.replace(/\/full\/.*$/, '');
      }
    } else if (ed === 1) {
      iiifBase = matchedIiif.imgUrl;
    }

    if (!iiifBase) {
      logger.warn(`[modernhistory.org.cn] 未获取到《${paperName}》${dateInfo.isoDate} 第${ed}版图像地址，跳过。`);
      continue;
    }

    const dl = await downloadIiifImage(context, iiifBase, headers);
    if (!dl) {
      throw new Error(`无法从 modernhistory IIIF 接口下载有效高清图片：${iiifBase}`);
    }

    const ext = dl.fmt.ext === 'jpeg' ? 'jpg' : dl.fmt.ext;
    const imagePath = path.join(outputDir, `${dateInfo.isoDate}_${safePaper}_第${ed}版.${ext}`);
    await fs.writeFile(imagePath, dl.buf);

    const dims = dl.info
      ? `${dl.info.width}x${dl.info.height} (请求宽度 ${dl.selectedWidth})`
      : `请求宽度 ${dl.selectedWidth}`;
    logger.success(
      `[modernhistory.org.cn] 已下载《${paperName}》${dateInfo.isoDate} 第${ed}版：${imagePath}（${(
        dl.buf.length / 1024
      ).toFixed(1)} KB, 原始尺寸 ${dims}）`
    );

    captures.push({
      source: 'modernhistory.org.cn',
      fileCode: matchedCode,
      edition: `第${ed}版`,
      editionNumber: ed,
      totalPages,
      imagePath,
      sourceUrl,
      imageUrl: dl.imgUrl,
      manifestUrl: matchedIiif.jsonUrl || null,
      captureMethod: 'iiif_hd_stream',
      mimeType: dl.fmt.mimeType,
      bytes: dl.buf.length,
      dimensions: dl.info
        ? { width: dl.info.width, height: dl.info.height, fetchedWidth: dl.selectedWidth }
        : null,
    });

    if (idx < editions.length - 1) {
      await sleep(450);
    }
  }

  return captures;
}

/**
 * 适配器 2：从中国国家图书馆“民国报纸”子库 (read.nlc.cn, searchType=60) 抓取指定版次 3630×5185 超高清原图
 */
async function scrapeFromNlc(context, dateInfo, paperName, outputDir, editions = [1]) {
  const nlcConfig = selectors.nlc;
  const fid = nlcConfig.knownPapers?.[paperName];
  if (!fid) {
    throw new ArchiveNotFoundError(`中国国家图书馆民国报纸库（searchType=60）未收录《${paperName}》。`);
  }

  const navigationTimeout = Number(process.env.NAVIGATION_TIMEOUT_MS) || 60000;
  const compactDate = `${dateInfo.year}${dateInfo.monthStr}${dateInfo.dayStr}`;
  const detailUrl = nlcConfig.detailUrlTemplate.replace('{fid}', encodeURIComponent(fid));

  const page = await context.newPage();
  page.setDefaultTimeout(navigationTimeout);

  const capturedByUrl = new Map();
  const minBytes = selectors.imageInterception?.minBytes || 81920;

  const responseHandler = async (response) => {
    try {
      if (response.status() < 200 || response.status() >= 300) return;
      const url = response.url();
      const ct = (response.headers()['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!ct.startsWith('image/') && !/\/doc\d+\//i.test(url)) return;
      const buf = await response.body();
      if (!buf || buf.length < minBytes) return;
      const fmt = detectImageFormat(buf);
      if (fmt) {
        capturedByUrl.set(url, { url, buf, fmt });
      }
    } catch {
      // 忽略页面切换引起的响应体读取异常
    }
  };
  page.on('response', responseHandler);

  try {
    logger.info(`[read.nlc.cn] 正在检索国图馆藏《${paperName}》(${dateInfo.isoDate})...`);
    await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: navigationTimeout });

    if (await isSessionExpired(page)) {
      throw new SessionExpiredError();
    }

    const issueLink = page.locator(`a.a1[href*="lid=${compactDate}"]`).first();
    if ((await issueLink.count()) === 0) {
      throw new ArchiveNotFoundError(`中国国家图书馆《${paperName}》详情页中暂无 ${dateInfo.isoDate} 期次。`);
    }

    const rawHref = await issueLink.getAttribute('href');
    const readerUrl = new URL(rawHref, nlcConfig.baseUrl).toString();
    logger.info(`[read.nlc.cn] 命中期次，进入阅览器：${readerUrl}`);

    await page.goto(readerUrl, { waitUntil: 'domcontentloaded', timeout: navigationTimeout });
    if (await isSessionExpired(page)) {
      throw new SessionExpiredError();
    }

    const iframeEl = page.locator(nlcConfig.viewer.iframeSelector).first();
    await iframeEl.waitFor({ state: 'attached', timeout: navigationTimeout });
    const frame = await iframeEl.contentFrame();
    if (!frame) {
      throw new Error('未能获取国图阅览器 iframe (#myframe) 上下文。');
    }

    await frame.locator(nlcConfig.viewer.thumbLinksSelector).first().waitFor({
      state: 'attached',
      timeout: navigationTimeout,
    });
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await sleep(Math.min(selectors.imageInterception?.settleMs || 4000, 3000));

    // 解析 .PG_gun 中所有版面，排除副刊 Z01 等，按纯数字编号 001, 002... 排序
    const pagesMeta = await frame.locator(nlcConfig.viewer.thumbLinksSelector).evaluateAll((anchors) =>
      anchors
        .map((a) => {
          const oc = a.getAttribute('onclick') || '';
          const m = /openThis\([^,]+,'([^']*)','([^']*)','([^']*)'\)/.exec(oc);
          if (!m) return null;
          const filename = m[3];
          const numMatch = /^0*(\d+)\.(jpe?g|png|jp2)$/i.exec(filename);
          return {
            id: a.id,
            url: `${m[1]}${m[2]}${filename}`,
            filename,
            isPureNumeric: Boolean(numMatch),
            pageOrder: numMatch ? Number(numMatch[1]) : Number.MAX_SAFE_INTEGER,
          };
        })
        .filter(Boolean)
    );

    if (pagesMeta.length === 0) {
      throw new Error('国图阅览器中未解析到任何版面图片链接。');
    }

    const numericPages = pagesMeta.filter((p) => p.isPureNumeric).sort((a, b) => a.pageOrder - b.pageOrder);
    const orderedPages = numericPages.length > 0 ? numericPages : pagesMeta;
    const totalPages = orderedPages.length;
    const safePaper = sanitizeFilename(paperName);
    const captures = [];

    for (const ed of editions) {
      if (ed > orderedPages.length) {
        logger.info(`[read.nlc.cn] 《${paperName}》${dateInfo.isoDate} 共 ${orderedPages.length} 版，跳过第${ed}版。`);
        continue;
      }

      const targetPage = orderedPages[ed - 1];
      logger.info(`[read.nlc.cn] 已锁定第${ed}版原图文件：${targetPage.filename} -> ${targetPage.url}`);

      let matched = capturedByUrl.get(targetPage.url);
      if (!matched && targetPage.id) {
        await frame.locator(`#${targetPage.id}`).click().catch(() => {});
        await sleep(1500);
        matched = capturedByUrl.get(targetPage.url);
      }

      if (!matched) {
        const directRes = await context.request.get(targetPage.url, {
          headers: { Referer: readerUrl },
        });
        if (directRes.ok()) {
          const buf = await directRes.body();
          const fmt = detectImageFormat(buf);
          if (fmt) {
            matched = { url: targetPage.url, buf, fmt };
          }
        }
      }

      if (matched) {
        const ext = matched.fmt.ext === 'jpeg' ? 'jpg' : matched.fmt.ext;
        const imagePath = path.join(outputDir, `${dateInfo.isoDate}_${safePaper}_第${ed}版.${ext}`);
        await fs.writeFile(imagePath, matched.buf);
        logger.success(
          `[read.nlc.cn] 已保存国图高清第${ed}版原图：${imagePath}（${(matched.buf.length / 1024).toFixed(1)} KB）`
        );
        captures.push({
          source: 'read.nlc.cn',
          fileCode: fid,
          edition: `第${ed}版`,
          editionNumber: ed,
          totalPages,
          imagePath,
          sourceUrl: readerUrl,
          imageUrl: matched.url,
          manifestUrl: null,
          captureMethod: 'nlc_network_interception',
          mimeType: matched.fmt.mimeType,
          bytes: matched.buf.length,
          dimensions: null,
        });
      } else {
        logger.warn(`[read.nlc.cn] 第${ed}版未获取到原始流，回退至高 DPI 视图容器截图...`);
        if (targetPage.id) {
          await frame.locator(`#${targetPage.id}`).click().catch(() => {});
          await sleep(1000);
        }
        const mainImg = frame.locator(nlcConfig.viewer.mainImageSelector).first();
        const imagePath = path.join(outputDir, `${dateInfo.isoDate}_${safePaper}_第${ed}版.jpg`);
        await mainImg.screenshot({ path: imagePath, type: 'jpeg', quality: 95 });
        const stat = await fs.stat(imagePath);

        captures.push({
          source: 'read.nlc.cn',
          fileCode: fid,
          edition: `第${ed}版`,
          editionNumber: ed,
          totalPages,
          imagePath,
          sourceUrl: readerUrl,
          imageUrl: targetPage.url,
          manifestUrl: null,
          captureMethod: 'high_dpi_viewer_screenshot',
          mimeType: 'image/jpeg',
          bytes: stat.size,
          dimensions: null,
        });
      }
    }

    return captures;
  } finally {
    page.off('response', responseHandler);
    await page.close().catch(() => {});
  }
}

/**
 * 检查本地已有元数据，找出尚未抓取且未超出当期总版数的目标版次
 */
async function getMissingEditionsForPaper(outputDir, isoDate, paperName, requestedEditions, force) {
  if (force) return requestedEditions;
  const metaPath = path.join(outputDir, `${isoDate}_meta.json`);
  if (!(await fileExists(metaPath))) {
    return requestedEditions;
  }

  let meta;
  try {
    meta = await readJson(metaPath);
  } catch {
    return requestedEditions;
  }

  const existingForPaper = (Array.isArray(meta?.papers) ? meta.papers : []).filter(
    (p) => p.paper_name === paperName
  );
  if (existingForPaper.length === 0) {
    return requestedEditions;
  }

  const knownTotalPages = existingForPaper.find((p) => Number(p.total_pages) > 0)?.total_pages || null;
  const existingEditionSet = new Set();

  for (const rec of existingForPaper) {
    const edNum = Number(rec.edition_number) || Number(/^第(\d+)版$/.exec(rec.edition || '')?.[1]) || 1;
    if (rec.image_path && (await fileExists(rec.image_path))) {
      existingEditionSet.add(edNum);
    }
  }

  return requestedEditions.filter((ed) => {
    if (existingEditionSet.has(ed)) return false;
    if (knownTotalPages && ed > knownTotalPages) return false;
    return true;
  });
}

/**
 * 抓取单日单份报纸指定版次（自动路由 read.nlc.cn 与 modernhistory.org.cn）
 */
export async function scrapeSinglePaper(context, dateInfo, paperName, eventName, options = {}) {
  const outputDir = options.outputDir || getOutputDir();
  const sourceMode = options.source || selectors.sourceMode || 'auto';
  const requestedEditions = parseEditionsSpec(options.editions, [1]);
  await ensureDir(outputDir);

  const pendingEditions = await getMissingEditionsForPaper(
    outputDir,
    dateInfo.isoDate,
    paperName,
    requestedEditions,
    Boolean(options.force)
  );

  if (pendingEditions.length === 0) {
    logger.info(`《${paperName}》(${dateInfo.isoDate}) 请求的版次 [${requestedEditions.join(',')}] 均已存在，跳过。`);
    const metaPath = path.join(outputDir, `${dateInfo.isoDate}_meta.json`);
    const metadata = await readJson(metaPath);
    const matching = (metadata.papers || []).filter((p) => p.paper_name === paperName);
    return {
      date: dateInfo.isoDate,
      event: eventName,
      paperName,
      imagePath: matching[0]?.image_path || null,
      imagePaths: matching.map((m) => m.image_path).filter(Boolean),
      metaPath,
      metadata,
      paperRecord: matching[0] || null,
      paperRecords: matching,
    };
  }

  let captures;
  if (sourceMode === 'nlc') {
    captures = await scrapeFromNlc(context, dateInfo, paperName, outputDir, pendingEditions);
  } else if (sourceMode === 'modernhistory') {
    captures = await scrapeFromModernHistory(context, dateInfo, paperName, outputDir, pendingEditions);
  } else {
    const hasNlcKnown = Boolean(selectors.nlc?.knownPapers?.[paperName]);
    if (hasNlcKnown) {
      try {
        captures = await scrapeFromNlc(context, dateInfo, paperName, outputDir, pendingEditions);
      } catch (err) {
        if (err instanceof ArchiveNotFoundError) {
          logger.info(`${err.message} 自动切换至 modernhistory.org.cn 检索...`);
          captures = await scrapeFromModernHistory(context, dateInfo, paperName, outputDir, pendingEditions);
        } else {
          throw err;
        }
      }
    } else {
      captures = await scrapeFromModernHistory(context, dateInfo, paperName, outputDir, pendingEditions);
    }
  }

  const nowIso = new Date().toISOString();
  const paperRecords = captures.map((capture) => ({
    paper_name: paperName,
    edition: capture.edition,
    edition_number: capture.editionNumber,
    total_pages: capture.totalPages,
    source: capture.source,
    file_code: capture.fileCode,
    scraped_at: nowIso,
    source_url: capture.sourceUrl,
    image_path: capture.imagePath,
    capture_method: capture.captureMethod,
    intercepted_image_url: capture.imageUrl,
    manifest_url: capture.manifestUrl,
    dimensions: capture.dimensions,
    mime_type: capture.mimeType,
    bytes: capture.bytes,
  }));

  const { metaPath, metadata } = await upsertDateMetadata(outputDir, dateInfo, eventName, paperRecords);
  logger.info(`元数据已更新：${metaPath}`);

  return {
    date: dateInfo.isoDate,
    event: eventName,
    paperName,
    imagePath: paperRecords[0]?.image_path || null,
    imagePaths: paperRecords.map((r) => r.image_path),
    metaPath,
    metadata,
    paperRecord: paperRecords[0] || null,
    paperRecords,
  };
}

/**
 * 合并并保存当日元数据文件 ./output/YYYY-MM-DD_meta.json（按 paper_name + edition 联合去重）
 */
async function upsertDateMetadata(outputDir, dateInfo, eventName, newRecords) {
  const recordsList = Array.isArray(newRecords) ? newRecords : [newRecords];
  const metaPath = path.join(outputDir, `${dateInfo.isoDate}_meta.json`);
  let existing = {};
  if (await fileExists(metaPath)) {
    try {
      existing = await readJson(metaPath);
    } catch {
      existing = {};
    }
  }

  const recordMap = new Map();
  for (const item of Array.isArray(existing.papers) ? existing.papers : []) {
    const editionLabel = item.edition || '第1版';
    recordMap.set(`${item.paper_name}::${editionLabel}`, {
      ...item,
      edition: editionLabel,
      edition_number:
        Number(item.edition_number) || Number(/^第(\d+)版$/.exec(editionLabel)?.[1]) || 1,
    });
  }

  for (const rec of recordsList) {
    recordMap.set(`${rec.paper_name}::${rec.edition}`, rec);
  }

  const mergedPapers = Array.from(recordMap.values()).sort(
    (a, b) =>
      a.paper_name.localeCompare(b.paper_name, 'zh-CN') ||
      (a.edition_number || 1) - (b.edition_number || 1)
  );

  const latestRecord = recordsList[recordsList.length - 1] || mergedPapers[0];
  const metadata = {
    date: dateInfo.isoDate,
    minguo_date: dateInfo.eraLabel,
    event: existing.event || eventName,
    scraped_at: latestRecord?.scraped_at || new Date().toISOString(),
    source_url: latestRecord?.source_url || existing.source_url || null,
    papers: mergedPapers,
  };

  await writeJsonAtomic(metaPath, metadata);
  return { metaPath, metadata };
}

/**
 * 解析逗号/中文逗号分隔的报纸列表参数，返回去重后的数组或 null
 */
export function parsePaperFilter(targetPaper) {
  if (!targetPaper) return null;
  const rawList = Array.isArray(targetPaper)
    ? targetPaper
    : String(targetPaper).split(/[,，]/);
  const cleaned = rawList.map((s) => String(s || '').trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)] : null;
}

/**
 * 抓取单个历史日期节点下的所有目标报纸，并在完成后立即更新 timeline.json
 */
export async function scrapeDateNode(context, timeline, nodeIndex, options = {}) {
  const {
    timelinePath,
    outputDir = getOutputDir(),
    targetPaper = null,
    editions = [1],
    force = false,
    source = 'auto',
    onPaperScraped,
    persistTimeline = true,
  } = options;
  const node = timeline[nodeIndex];
  const dateInfo = toMinguoDate(node.date);
  const completedSet = new Set(force ? [] : node.completed_papers || []);
  const unavailableSet = new Set(force ? [] : node.unavailable_papers || []);
  const requestedEditions = parseEditionsSpec(editions, [1]);

  const paperFilterList = parsePaperFilter(targetPaper);
  const targetPapers = paperFilterList ? paperFilterList : node.target_papers;

  if (targetPapers.length === 0) {
    logger.warn(`日期 ${node.date} 中未包含指定报纸，跳过该节点。`);
    return [];
  }

  logger.info(`=== 处理历史节点 [${node.date} | ${dateInfo.eraLabel}]：${node.event}（版次：${requestedEditions.join(',')}） ===`);
  const results = [];
  let hasTransientFailure = false;

  for (let i = 0; i < targetPapers.length; i += 1) {
    const paperName = targetPapers[i];
    if (!force && completedSet.has(paperName)) {
      const missingEditions = await getMissingEditionsForPaper(
        outputDir,
        node.date,
        paperName,
        requestedEditions,
        false
      );
      if (missingEditions.length === 0) {
        logger.info(`《${paperName}》(${node.date}) 已在断点记录中完成，跳过。`);
        continue;
      }
    }

    try {
      const result = await withRetry(
        () =>
          scrapeSinglePaper(context, dateInfo, paperName, node.event, {
            ...options,
            outputDir,
            editions: requestedEditions,
            source,
          }),
        {
          maxRetries: Number(process.env.MAX_RETRIES) || 3,
          label: `[${node.date}] 《${paperName}》`,
          shouldRetry: (err) => !(err instanceof SessionExpiredError) && !(err instanceof ArchiveNotFoundError),
        }
      );

      completedSet.add(paperName);
      unavailableSet.delete(paperName);
      node.completed_papers = Array.from(completedSet);
      if (unavailableSet.size > 0) {
        node.unavailable_papers = Array.from(unavailableSet);
      } else {
        delete node.unavailable_papers;
      }
      delete node.last_error;
      if (persistTimeline) {
        await writeJsonAtomic(timelinePath, timeline);
      }

      results.push(result);

      if (typeof onPaperScraped === 'function') {
        await onPaperScraped(result);
      }
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        node.last_error = error.message;
        if (persistTimeline) await writeJsonAtomic(timelinePath, timeline);
        throw error;
      }

      if (error instanceof ArchiveNotFoundError) {
        logger.warn(`[馆藏缺失] ${error.message}`);
        unavailableSet.add(paperName);
        node.unavailable_papers = Array.from(unavailableSet);
        if (persistTimeline) await writeJsonAtomic(timelinePath, timeline);
      } else {
        hasTransientFailure = true;
        node.last_error = `《${paperName}》抓取失败: ${error.message}`;
        if (persistTimeline) await writeJsonAtomic(timelinePath, timeline);
        logger.error(`节点 ${node.date} 《${paperName}》在多次重试后仍失败：${error.message}`);
      }
    }

    if (i < targetPapers.length - 1) {
      await randomDelay(undefined, undefined, '同一历史节点切换下一份报纸');
    }
  }

  const allResolved = node.target_papers.every((name) => completedSet.has(name) || unavailableSet.has(name));
  if (!hasTransientFailure && allResolved && completedSet.size > 0) {
    node.status = 'done';
    node.completed_at = new Date().toISOString();
    delete node.last_error;
    if (persistTimeline) await writeJsonAtomic(timelinePath, timeline);
    logger.success(
      `历史节点 ${node.date}（${node.event}）处理完成（已获取：${Array.from(completedSet).join('、')}${
        unavailableSet.size ? `；馆藏暂无：${Array.from(unavailableSet).join('、')}` : ''
      }），已更新 status = "done"。`
    );
  } else {
    logger.warn(`历史节点 ${node.date} 保留 status = "${node.status}"。`);
  }

  return results;
}

/**
 * 将起止日期 [fromDate, toDate] 展开为连续的 YYYY-MM-DD 数组（包含首尾）
 */
export function expandDateRange(fromDate, toDate) {
  const isoRe = /^(\d{4})-(\d{2})-(\d{2})$/;
  const m1 = isoRe.exec(String(fromDate || '').trim());
  const m2 = isoRe.exec(String(toDate || '').trim());
  if (!m1 || !m2) {
    throw new Error(`无效的日期区间 "${fromDate}" ~ "${toDate}"，必须为 YYYY-MM-DD 格式。`);
  }

  const start = new Date(Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3])));
  const end = new Date(Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3])));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    throw new Error(`起止日期顺序无效：${fromDate} 不能晚于 ${toDate}。`);
  }

  const dates = [];
  const cur = new Date(start.getTime());
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

/**
 * 主抓取调度函数：加载 timeline.json 并按断点续传机制执行抓取（支持 --date 单日与 --from/--to 连续日期区间）
 */
export async function scrapeTimeline(options = {}) {
  const {
    targetDate = null,
    fromDate = null,
    toDate = null,
    targetPaper = null,
    editions = [1],
    eventLabel = null,
    force = false,
    headless = process.env.HEADLESS !== 'false',
    source = selectors.sourceMode || 'auto',
    onPaperScraped = null,
  } = options;

  const authStatePath = await ensureAuthStateExists();
  const timelinePath = getTimelinePath();
  const outputDir = getOutputDir();
  const requestedEditions = parseEditionsSpec(editions, [1]);

  await ensureDir(outputDir);
  const timeline = await readJson(timelinePath);
  if (!Array.isArray(timeline)) {
    throw new Error(`timeline.json 格式错误，根节点必须为数组：${timelinePath}`);
  }

  const candidateIndices = [];
  const adhocIndices = new Set();
  const workingTimeline = [...timeline];
  const paperFilterList = parsePaperFilter(targetPaper);

  const hasPendingWorkForNode = async (node) => {
    const papersToCheck = paperFilterList || node.target_papers || [];
    const unavailableSet = new Set(node.unavailable_papers || []);
    const completedSet = new Set(node.completed_papers || []);
    for (const p of papersToCheck) {
      if (unavailableSet.has(p)) continue;
      if (!completedSet.has(p)) return true;
      const missingEd = await getMissingEditionsForPaper(outputDir, node.date, p, requestedEditions, false);
      if (missingEd.length > 0) return true;
    }
    return false;
  };

  const hasPendingWorkForAdhocDate = async (date, papersToCheck) => {
    if (force) return true;
    const metaPath = path.join(outputDir, `${date}_meta.json`);
    if (!(await fileExists(metaPath))) return true;
    for (const p of papersToCheck) {
      const missingEd = await getMissingEditionsForPaper(outputDir, date, p, requestedEditions, false);
      if (missingEd.length > 0) return true;
    }
    return false;
  };

  if (fromDate && toDate) {
    const rangeDates = expandDateRange(fromDate, toDate);
    for (const date of rangeDates) {
      const idx = timeline.findIndex((item) => item.date === date);
      if (idx !== -1) {
        if (timeline[idx].status === 'done' && !force && !(await hasPendingWorkForNode(timeline[idx]))) {
          logger.info(`日期 ${date} 的状态已为 "done"，跳过抓取（如需重抓请添加 --force）。`);
          continue;
        }
        candidateIndices.push(idx);
      } else {
        const adhocPapers = paperFilterList ? paperFilterList : ['申报'];
        if (!(await hasPendingWorkForAdhocDate(date, adhocPapers))) {
          logger.info(`日期 ${date} 的目标报刊版面在本地已齐全，跳过抓取（如需重抓请添加 --force）。`);
          continue;
        }
        const newIdx = workingTimeline.length;
        workingTimeline.push({
          date,
          event: eventLabel || `连续区间抓取 (${fromDate} ~ ${toDate})`,
          target_papers: adhocPapers,
          status: 'pending',
        });
        adhocIndices.add(newIdx);
        candidateIndices.push(newIdx);
      }
    }
  } else if (targetDate) {
    const idx = timeline.findIndex((item) => item.date === targetDate);
    if (idx === -1) {
      const adhocPapers = paperFilterList ? paperFilterList : ['申报', '大公报'];
      if (!(await hasPendingWorkForAdhocDate(targetDate, adhocPapers))) {
        logger.info(`日期 ${targetDate} 的目标报刊版面在本地已齐全，跳过抓取（如需重抓请添加 --force）。`);
        return { processedNodes: 0, capturedPapers: [] };
      }
      const newIdx = workingTimeline.length;
      logger.info(`timeline.json 中未包含 ${targetDate}，将以临时单次任务模式抓取。`);
      workingTimeline.push({
        date: targetDate,
        event: eventLabel || `自定义日期抓取 (${targetDate})`,
        target_papers: adhocPapers,
        status: 'pending',
      });
      adhocIndices.add(newIdx);
      candidateIndices.push(newIdx);
    } else {
      if (timeline[idx].status === 'done' && !force && !(await hasPendingWorkForNode(timeline[idx]))) {
        logger.info(`日期 ${targetDate} 的状态已为 "done"，跳过抓取（如需重抓请添加 --force）。`);
        return { processedNodes: 0, capturedPapers: [] };
      }
      candidateIndices.push(idx);
    }
  } else {
    for (let idx = 0; idx < timeline.length; idx += 1) {
      if (force || timeline[idx].status === 'pending') {
        candidateIndices.push(idx);
      }
    }
  }

  if (candidateIndices.length === 0) {
    logger.success('没有需要抓取的待处理日期节点。');
    return { processedNodes: 0, capturedPapers: [] };
  }

  logger.info(
    `数据源模式：${source} | 本次待处理 ${candidateIndices.length} 个节点（浏览器：${
      headless ? '无头 headless' : '有头调试 headed'
    }）。`
  );

  const browser = await launchHeadlessBrowser({
    headless,
    slowMo: Number(process.env.BROWSER_SLOW_MO) || 0,
  });

  const capturedPapers = [];
  try {
    const contextOptions = {
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
    if (authStatePath) {
      contextOptions.storageState = authStatePath;
    }

    const context = await browser.newContext(contextOptions);

    for (let i = 0; i < candidateIndices.length; i += 1) {
      const nodeIndex = candidateIndices[i];
      const isAdhoc = adhocIndices.has(nodeIndex);
      const nodeResults = await scrapeDateNode(context, workingTimeline, nodeIndex, {
        timelinePath,
        outputDir,
        targetPaper,
        editions: requestedEditions,
        force,
        source,
        onPaperScraped,
        persistTimeline: !isAdhoc,
      });
      capturedPapers.push(...nodeResults);

      if (i < candidateIndices.length - 1) {
        await randomDelay(undefined, undefined, '切换下一个历史日期节点');
      }
    }

    return {
      processedNodes: candidateIndices.length,
      capturedPapers,
    };
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      logger.error('====================================================================');
      logger.error('检测到图书馆登录状态（Session）已失效或目标资源需要认证访问！');
      logger.error('请重新执行以下命令完成登录后再继续抓取：');
      logger.error('  npm run auth');
      logger.error('====================================================================');
    }
    throw error;
  } finally {
    await browser.close().catch(() => {});
  }
}

if (isDirectRun(import.meta.url)) {
  scrapeTimeline()
    .then((summary) => {
      logger.success(`抓取任务结束：处理 ${summary.processedNodes} 个节点，成功获取 ${summary.capturedPapers.length} 份头版。`);
    })
    .catch((error) => {
      logger.error(`抓取任务失败：${error.message}`);
      process.exit(1);
    });
}
