import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ARCHIVE_SCHEMA_VERSION,
  getArchiveDbPath,
  getArchiveStats,
  getPageArticlesJsonPath,
  makePageKey,
  openArchiveDb,
  queryArticlesByEventDate,
  rebuildArchiveDbFromJson,
  searchArchiveArticles,
  upsertPageCatalog,
} from './archive-db.js';
import { getPageLayoutCachePath } from './paddleocr-vl.js';
import {
  callTextLlm,
  loadDateTranscript,
  normalizeNewsCategory,
  resolveLlmConfig,
} from './summarizer.js';
import {
  ensureDir,
  fileExists,
  isDirectRun,
  logger,
  readJson,
  shiftIsoDate,
  toMinguoDate,
  writeJsonAtomic,
} from '../shared/utils.js';
import { normalizeEntityList, normalizeEntityName } from '../shared/zh-normalize.js';

export const ARTICLE_TYPES = [
  'news',
  'telegram',
  'editorial',
  'notice',
  'ad',
  'market_quote',
  'serial',
];

const ARTICLE_TYPE_SET = new Set(ARTICLE_TYPES);
const PUBLISHED_ONLY_TYPES = new Set(['ad', 'market_quote', 'serial']);

function normalizeIsoDate(raw) {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function diffIsoDays(laterIso, earlierIso) {
  const a = Date.parse(`${laterIso}T00:00:00Z`);
  const b = Date.parse(`${earlierIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

function shiftMonthBackOne(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) return null;
  let year = Number(m[1]);
  let month = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (month <= 0) {
    year -= 1;
    month = 12;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseEditionNumber(edition) {
  const m = String(edition || '').match(/\d+/);
  return m ? Number(m[0]) : 1;
}

function normalizeArticleType(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (ARTICLE_TYPE_SET.has(s)) return s;
  if (/电|telegram|wire/.test(s)) return 'telegram';
  if (/评|社论|editorial|comment/.test(s)) return 'editorial';
  if (/告示|启事|通告|公告|声明|notice/.test(s)) return 'notice';
  if (/行情|商情|市况|牌价|quote|market/.test(s)) return 'market_quote';
  if (/广告|招|售|廉价|药|ad/.test(s)) return 'ad';
  if (/副刊|连载|小说|诗|serial/.test(s)) return 'serial';
  return 'news';
}

function normalizePrecision(raw, articleType) {
  const s = String(raw || '').trim().toLowerCase();
  if (['exact', 'inferred', 'published', 'unknown'].includes(s)) return s;
  if (PUBLISHED_ONLY_TYPES.has(articleType)) return 'published';
  return 'unknown';
}

/**
 * 校验并纠正事件发生日：
 * - 广告/商情/连载统一按见报日 published 归档；
 * - 新闻/专电/社评禁止出现未来日期（若疑为跨月/跨年算错，尝试回拨 1 个月校验）；
 * - 避免将遥远历史年份（lag > 45 天）误标为事件发生日。
 */
export function resolveSafeEventDate(rawEventDate, rawPrecision, articleType, paperDate) {
  if (PUBLISHED_ONLY_TYPES.has(articleType)) {
    return {
      event_date: paperDate,
      event_date_precision: 'published',
      lag_days: 0,
    };
  }

  let precision = normalizePrecision(rawPrecision, articleType);
  let evDate = normalizeIsoDate(rawEventDate);

  if (precision === 'published') {
    return {
      event_date: paperDate,
      event_date_precision: 'published',
      lag_days: 0,
    };
  }

  if (!evDate) {
    if (articleType === 'notice') {
      return {
        event_date: paperDate,
        event_date_precision: 'published',
        lag_days: 0,
      };
    }
    return {
      event_date: null,
      event_date_precision: 'unknown',
      lag_days: null,
    };
  }

  let lag = diffIsoDays(paperDate, evDate);
  if (lag == null) {
    return {
      event_date: null,
      event_date_precision: 'unknown',
      lag_days: null,
    };
  }

  // 新闻/专电/社评不会发生在见报日之后：先检查跨月/跨年误算（例如 1月1日报登“三十一日电”被误写为 1月31日）
  if (lag < 0) {
    if (articleType === 'notice') {
      // 预告类启事（如“定于本月20日召开股东会”）允许保留见报日作为刊登日
      return {
        event_date: paperDate,
        event_date_precision: 'published',
        lag_days: 0,
      };
    }
    const prevMonth = shiftMonthBackOne(evDate);
    const prevLag = prevMonth ? diffIsoDays(paperDate, prevMonth) : null;
    if (prevMonth && prevLag != null && prevLag >= 0 && prevLag <= 25) {
      evDate = prevMonth;
      lag = prevLag;
      if (precision === 'unknown') precision = 'inferred';
    } else {
      return {
        event_date: null,
        event_date_precision: 'unknown',
        lag_days: null,
      };
    }
  }

  // 超过 45 天大多是正文提及的往年背景，而非本次报道的发生日
  if (lag > 45) {
    return {
      event_date: null,
      event_date_precision: 'unknown',
      lag_days: null,
    };
  }

  if (precision === 'unknown') {
    precision = 'inferred';
  }
  return {
    event_date: evDate,
    event_date_precision: precision,
    lag_days: lag,
  };
}

function normalizeStringList(list, maxItems = 12) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const val = String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!val || val.length > 48) continue;
    if (seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

function computePhysicalMetrics(matchedBlocks) {
  const validBoxes = matchedBlocks
    .map((b) => b.bbox_1000)
    .filter((box) => Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(Number(n))));

  if (validBoxes.length === 0) {
    return {
      bbox_1000: null,
      area_ratio: null,
      top_y: null,
      title_height_ratio: null,
    };
  }

  let minY = 1000;
  let minX = 1000;
  let maxY = 0;
  let maxX = 0;
  let blockAreaSum = 0;

  for (const box of validBoxes) {
    const [y1, x1, y2, x2] = box.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n)))));
    if (y2 <= y1 || x2 <= x1) continue;
    minY = Math.min(minY, y1);
    minX = Math.min(minX, x1);
    maxY = Math.max(maxY, y2);
    maxX = Math.max(maxX, x2);
    blockAreaSum += (y2 - y1) * (x2 - x1);
  }

  if (maxY <= minY || maxX <= minX) {
    return {
      bbox_1000: null,
      area_ratio: null,
      top_y: null,
      title_height_ratio: null,
    };
  }

  const unionArea = (maxY - minY) * (maxX - minX);
  // 用实际块面积和（不超过外接矩形），防止 L 形跨栏虚高
  const effectiveArea = Math.min(unionArea, blockAreaSum, 1_000_000);
  const areaRatio = Number((effectiveArea / 1_000_000).toFixed(4));

  const titleBlocks = matchedBlocks.filter((b) => /title|header/i.test(String(b.label || '')));
  let titleHeight = 0;
  for (const tb of titleBlocks) {
    if (Array.isArray(tb.bbox_1000) && tb.bbox_1000.length === 4) {
      const h = Math.abs(Number(tb.bbox_1000[2]) - Number(tb.bbox_1000[0]));
      const w = Math.abs(Number(tb.bbox_1000[3]) - Number(tb.bbox_1000[1]));
      // 民国报竖排标题高度大、横排标题宽度大，取较小边作为近似字号高度，或直接取标题框跨度
      const span = Math.min(h, w);
      titleHeight = Math.max(titleHeight, span);
    }
  }
  const titleHeightRatio = titleHeight > 0 ? Number((titleHeight / 1000).toFixed(4)) : null;

  return {
    bbox_1000: [minY, minX, maxY, maxX],
    area_ratio: areaRatio,
    top_y: minY,
    title_height_ratio: titleHeightRatio,
  };
}

function parseCatalogJsonLenient(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  const tryParse = (str) => {
    try {
      return JSON.parse(str);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(cleaned);
  if (parsed) return { parsed, salvaged: false };

  const objStart = cleaned.indexOf('{');
  const arrStart = cleaned.indexOf('[');
  const start =
    objStart >= 0 && arrStart >= 0 ? Math.min(objStart, arrStart) : Math.max(objStart, arrStart);
  if (start >= 0) {
    const sliced = cleaned.slice(start);
    parsed = tryParse(sliced);
    if (parsed) return { parsed, salvaged: false };

    // 若尾部被 max_tokens 截断，尝试挽救已闭合的 articles 数组前缀
    const articlesKeyIdx = sliced.indexOf('"articles"');
    const arrayOpen = articlesKeyIdx >= 0 ? sliced.indexOf('[', articlesKeyIdx) : sliced.indexOf('[');
    if (arrayOpen >= 0) {
      const tail = sliced.slice(arrayOpen);
      let depth = 0;
      let inStr = false;
      let escaped = false;
      let lastCompleteObjEnd = -1;
      for (let i = 0; i < tail.length; i += 1) {
        const ch = tail[i];
        if (inStr) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') {
          inStr = true;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) lastCompleteObjEnd = i;
        }
      }
      if (lastCompleteObjEnd > 0) {
        const repairedArr = `${tail.slice(0, lastCompleteObjEnd + 1)}]`;
        const arrParsed = tryParse(repairedArr);
        if (Array.isArray(arrParsed) && arrParsed.length > 0) {
          return { parsed: { articles: arrParsed }, salvaged: true };
        }
      }
    }
  }

  throw new Error(`单版结构化编目返回的 JSON 无法解析：${cleaned.slice(0, 260)}`);
}

function buildCatalogPrompt({ paperDate, minguoDate, paperName, edition, blocks }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const systemPrompt = [
    '你是一位精通民国报刊版面结构的史料数字化编目专家。',
    '你的任务是把单个报纸版面的 OCR 排版块（已按 [b编号] 标注）**全量归并**为一条条独立、完整的文章/电讯/启事/广告结构化条目，用于建立长期民国报刊史料数据库与跨日时间索引。',
    '',
    '严格原则：',
    '1. **全量编目、不丢有效内容**：把该版所有可辨认的新闻、专电、社评、公文启事、商情行情、商业广告、副刊连载逐条归并输出（一版通常有 8~35 条）。绝不要只挑头条！中下栏短讯、地方电讯、价格广告都要拆出；仅跳过纯版眉、页码、报头装饰与无意义乱码碎块。',
    '2. **通过 `block_ids` 精确归并，严禁重写原文**：同一条报道的标题块、副标题块、正文各栏块归入同一个条目的 `block_ids` 数组（填纯整数 ID，如 `[12, 13, 14]`）。不同新闻/不同广告严禁硬拼成一条；同一条新闻的不同段落严禁拆碎。正文本身会由程序直接按 `block_ids` 拼接原文。',
    '3. **精确推断真实发生日 `event_date`（解决民国报刊滞后）**：',
    `   - 当前报纸见报日为 ${paperDate}${minguoLabel}。`,
    '   - 仔细看电文抬头与正文时间（如“十五日汉口电”→ 1926-12-15；“十三日东京电”→ 1926-12-13；“昨晨”→ 见报日前 1 天；“本月六日”→ 当月 6 日；跨月初时如 1 月 1 日报上的“三十一日电”应为上月 12 月 31 日）。',
    '   - `event_date_precision` 规则：',
    '     * `exact`：电头或正文给出了明确发生日期；',
    '     * `inferred`：依据“昨日/前日/连日”等上下文可合理推算到具体日期；',
    '     * `published`：商业广告（`ad`）、当日商情行情（`market_quote`）、副刊连载（`serial`）及无独立发生日的常规启事（`notice`），填见报日 `paper_date`；',
    '     * `unknown`：新闻/社评类但原文确实无法判断具体发生日期，此时 `event_date` 填 `null`。',
    '   - `date_evidence` 简短摘录日期依据（如“十四日汉口电”“昨午”“广告刊登”）。',
    '4. **体裁 `article_type` 严格七选一**：',
    '   - `telegram`（带发报地/电头的专电、急电、通信电）；',
    '   - `news`（一般新闻报道、本埠新闻、特约通信）；',
    '   - `editorial`（社评、时评、短评、评论）；',
    '   - `notice`（政府公文、法院公告、银行/公司/社团/学校启事声明、船期/招生公告）；',
    '   - `ad`（商品/药房/书局/影戏院/酒店/商号商业广告）；',
    '   - `market_quote`（公债、金银、标金、外汇、粮棉煤等金融与商品行情表）；',
    '   - `serial`（副刊、小说、诗文连载）。',
    '5. **古报标题还原与简洁摘要**：',
    '   - 民国单行横排标题偶有从右向左倒序（如“影電星明”→“明星电影”），`title` 请自然还原为可读的 6~30 字客观标题；',
    '   - `summary`：新闻/专电/社评/重要启事写 30~80 字客观事实（主语是当事方，写清人/地/事/结果/关键数字，禁止写“本报报道…”）；普通商业广告写 15~45 字核心商品与报价即可。',
    '6. **分类型实体与价格要素**：',
    '   - `entities`: `{"persons": [...], "orgs": [...], "locations": [...]}`，只抽原文明确出现的人物、机构/部队/商号、地名，使用简体规范名（每类最多 8 个）；',
    '   - `dateline_city`: 若为电讯或明确发生地填城市/地名（如“汉口”“东京”“上海”），否则空串；',
    '   - `prices`: 若含具体价格/折扣/金额/公债行情，摘录简短条目（如 `["煤球每吨21元", "九六公债跌至四折"]`），无则 `[]`。',
    '7. **严格只输出合法 JSON 对象**，不要任何 Markdown 解释文字；直接输出紧凑 JSON，无需展开冗长推理过程。',
  ].join('\n');

  const blockLines = blocks.map((b) => {
    const textClean = String(b.text || '').replace(/\s+/g, ' ').trim();
    const preview =
      textClean.length > 420 ? `${textClean.slice(0, 420)}…[共${textClean.length}字]` : textClean;
    const boxTag =
      Array.isArray(b.bbox_1000) && b.bbox_1000.length === 4
        ? ` y=${b.bbox_1000[0]}..${b.bbox_1000[2]} x=${b.bbox_1000[1]}..${b.bbox_1000[3]}`
        : '';
    return `[b${b.id}] (${b.label || 'text'}${boxTag}) ${preview}`;
  });

  const userPrompt = [
    `见报日期：${paperDate}${minguoLabel}`,
    `报刊版次：《${paperName}》 ${edition}`,
    `有效排版块总数：${blocks.length}`,
    '',
    '【版面 OCR 排版块清单】',
    blockLines.join('\n'),
    '',
    '请严格输出如下 JSON 对象：',
    '{',
    '  "articles": [',
    '    {',
    '      "title": "6~30字客观标题",',
    '      "block_ids": [12, 13],',
    '      "article_type": "telegram|news|editorial|notice|ad|market_quote|serial",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际",',
    `      "event_date": "${paperDate}",`,
    '      "event_date_precision": "exact|inferred|published|unknown",',
    '      "date_evidence": "十五日汉口电",',
    '      "dateline_city": "汉口",',
    '      "importance_hint": 4,',
    '      "summary": "客观事实摘要或广告核心商品报价",',
    '      "entities": {"persons": [], "orgs": [], "locations": []},',
    '      "keywords": ["关键词1", "关键词2"],',
    '      "prices": []',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function filterInputBlocks(rawBlocks) {
  const nonEmpty = (Array.isArray(rawBlocks) ? rawBlocks : [])
    .map((b, idx) => ({
      id: Number.isInteger(b?.id) ? b.id : idx,
      label: String(b?.label || 'text').trim(),
      bbox_1000: Array.isArray(b?.bbox_1000) ? b.bbox_1000 : null,
      text: String(b?.text || '').trim(),
    }))
    .filter((b) => b.text.length > 0);

  if (nonEmpty.length <= 12) return nonEmpty;

  return nonEmpty.filter((b) => {
    const lowLabel = b.label.toLowerCase();
    // 跳过极短的页眉/页脚/版号噪音（例如“(四期星)”、“第2版”、“报头”）
    if ((lowLabel === 'header' || lowLabel === 'footer' || lowLabel === 'number') && b.text.length <= 24) {
      return false;
    }
    if (b.text.length <= 2 && !/[\u4e00-\u9fff]/.test(b.text)) {
      return false;
    }
    return true;
  });
}

function buildFallbackBlocksFromPlainText(rawText) {
  const paragraphs = String(rawText || '')
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
  return paragraphs.map((text, idx) => ({
    id: idx,
    label: 'text',
    bbox_1000: null,
    text,
  }));
}

function sanitizeCatalogArticles(rawList, blockById, meta) {
  const { paperDate, paperName, edition, editionNumber, pageKey, catalogedAt } = meta;
  const out = [];
  const usedBlockIds = new Set();

  for (let idx = 0; idx < rawList.length; idx += 1) {
    const item = rawList[idx];
    const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const rawIds = Array.isArray(item?.block_ids) ? item.block_ids : [];
    const validIds = [];
    const seenLocal = new Set();
    for (const rawId of rawIds) {
      const idNum =
        typeof rawId === 'number'
          ? rawId
          : Number(String(rawId || '').replace(/^b/i, '').trim());
      if (!Number.isInteger(idNum) || !blockById.has(idNum) || seenLocal.has(idNum)) continue;
      seenLocal.add(idNum);
      validIds.push(idNum);
    }

    if (validIds.length === 0) continue;

    const matchedBlocks = validIds.map((id) => blockById.get(id));
    const rawText = matchedBlocks
      .map((b) => b.text)
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!rawText) continue;

    for (const id of validIds) usedBlockIds.add(id);

    const articleType = normalizeArticleType(item?.article_type);
    const category = normalizeNewsCategory(item?.category);
    const dateInfo = resolveSafeEventDate(
      item?.event_date,
      item?.event_date_precision,
      articleType,
      paperDate
    );
    const metrics = computePhysicalMetrics(matchedBlocks);

    const rawEntities = item?.entities && typeof item.entities === 'object' ? item.entities : {};
    const entities = {
      persons: normalizeEntityList(rawEntities.persons, 10),
      orgs: normalizeEntityList(rawEntities.orgs, 10),
      locations: normalizeEntityList(rawEntities.locations, 10),
    };
    const keywords = normalizeEntityList(item?.keywords, 8);
    const prices = normalizeStringList(item?.prices, 8);
    const importanceHint = Math.max(1, Math.min(5, Math.round(Number(item?.importance_hint) || 3)));
    const summary = String(item?.summary || '').replace(/\s+/g, ' ').trim();
    const dateEvidence = String(item?.date_evidence || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const datelineCity = normalizeEntityName(item?.dateline_city || '').slice(0, 32);

    const seq = String(out.length + 1).padStart(3, '0');
    const articleId = `${paperDate}_${paperName}_${edition}_a${seq}`;

    out.push({
      article_id: articleId,
      page_key: pageKey,
      paper_date: paperDate,
      paper_name: paperName,
      edition,
      edition_number: editionNumber,
      event_date: dateInfo.event_date,
      event_date_precision: dateInfo.event_date_precision,
      lag_days: dateInfo.lag_days,
      date_evidence: dateEvidence,
      dateline_city: datelineCity,
      article_type: articleType,
      category,
      title,
      summary,
      raw_text: rawText,
      char_count: rawText.length,
      block_ids: validIds,
      bbox_1000: metrics.bbox_1000,
      block_count: validIds.length,
      area_ratio: metrics.area_ratio,
      top_y: metrics.top_y,
      title_height_ratio: metrics.title_height_ratio,
      entities,
      keywords,
      prices,
      importance_hint: importanceHint,
      schema_version: ARCHIVE_SCHEMA_VERSION,
      updated_at: catalogedAt,
    });
  }

  return { articles: out, usedBlockIds };
}

/**
 * 对单个报纸版面执行全量结构化编目，写入 JSON 源真相并同步 SQLite 索引。
 */
export async function catalogSinglePage(paperDate, pageMeta, options = {}) {
  const paperName = String(pageMeta?.paper_name || '').trim();
  const edition = String(pageMeta?.edition || '第1版').trim() || '第1版';
  if (!paperDate || !paperName) {
    throw new Error('catalogSinglePage 缺少 paperDate 或 paper_name');
  }

  const pageKey = makePageKey(paperDate, paperName, edition);
  const articlesJsonPath = getPageArticlesJsonPath(paperDate, paperName, edition);
  const dbPath = options.dbPath || '';

  // 缓存复用（确保 SQLite 已同步）
  if (!options.force && (await fileExists(articlesJsonPath))) {
    try {
      const cached = await readJson(articlesJsonPath);
      if (
        cached?.schema_version === ARCHIVE_SCHEMA_VERSION &&
        Array.isArray(cached.articles) &&
        cached.articles.length > 0
      ) {
        if (options.syncDb !== false) {
          cached.articles_json_path = articlesJsonPath;
          upsertPageCatalog(cached, { dbPath });
        }
        return { ...cached, reusedCache: true };
      }
    } catch {
      // ignore corrupted cache and re-run
    }
  }

  const layoutPath = getPageLayoutCachePath(paperDate, { paper_name: paperName, edition });
  let layoutData = null;
  if (await fileExists(layoutPath)) {
    try {
      layoutData = await readJson(layoutPath);
    } catch {
      layoutData = null;
    }
  }

  let inputBlocks = [];
  let rawCharCount = 0;
  let totalLayoutBlocks = 0;
  let imageWidth = null;
  let imageHeight = null;
  let ocrModel = pageMeta?.ocr_model || null;

  if (layoutData && Array.isArray(layoutData.blocks) && layoutData.blocks.length > 0) {
    totalLayoutBlocks = layoutData.blocks.length;
    imageWidth = layoutData.image_width || null;
    imageHeight = layoutData.image_height || null;
    ocrModel = layoutData.model || ocrModel;
    inputBlocks = filterInputBlocks(layoutData.blocks);
    rawCharCount = inputBlocks.reduce((s, b) => s + b.text.length, 0);
  } else if (pageMeta?.text && String(pageMeta.text).trim().length > 0) {
    inputBlocks = buildFallbackBlocksFromPlainText(pageMeta.text);
    totalLayoutBlocks = inputBlocks.length;
    rawCharCount = inputBlocks.reduce((s, b) => s + b.text.length, 0);
  } else {
    throw new Error(`找不到 ${paperDate} 《${paperName}》${edition} 的 OCR layout 或转录文本`);
  }

  if (inputBlocks.length === 0) {
    return {
      page_key: pageKey,
      paper_date: paperDate,
      paper_name: paperName,
      edition,
      articles: [],
      reusedCache: false,
    };
  }

  const blockById = new Map(inputBlocks.map((b) => [b.id, b]));
  const minguoDate = options.minguoDate || toMinguoDate(paperDate);
  const { systemPrompt, userPrompt } = buildCatalogPrompt({
    paperDate,
    minguoDate,
    paperName,
    edition,
    blocks: inputBlocks,
  });

  const cfg = resolveLlmConfig();
  const catalogModel =
    String(options.model || process.env.ARCHIVE_CATALOG_MODEL || process.env.LLM_TEXT_MODEL || '').trim() ||
    cfg.model;

  const startMs = Date.now();
  let parsed = null;
  let salvaged = false;
  let actualModel = catalogModel;
  let lastErr = null;
  let sanitizedResult = null;
  let charCoverage = 0;
  let coveredChars = 0;
  const catalogedAt = new Date().toISOString();
  const editionNumber = parseEditionNumber(edition);

  const configuredMaxTokens = Number(process.env.ARCHIVE_CATALOG_MAX_TOKENS || 0);
  const timeoutMs = Math.max(120_000, Number(process.env.ARCHIVE_CATALOG_TIMEOUT_MS) || 240_000);

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const llmRes = await callTextLlm({
        systemPrompt,
        userPrompt,
        temperature: 0.1,
        model: catalogModel,
        timeoutMs,
        maxTokens: configuredMaxTokens > 0 ? configuredMaxTokens : 0,
        label: `单版全量编目 [${paperDate} 《${paperName}》${edition}]`,
      });
      actualModel = llmRes.model || catalogModel;
      const res = parseCatalogJsonLenient(llmRes.text);
      const rawList = Array.isArray(res.parsed)
        ? res.parsed
        : Array.isArray(res.parsed?.articles)
          ? res.parsed.articles
          : [];
      const candidate = sanitizeCatalogArticles(rawList, blockById, {
        paperDate,
        paperName,
        edition,
        editionNumber,
        pageKey,
        catalogedAt,
      });
      const candCovered = [...candidate.usedBlockIds].reduce(
        (s, id) => s + (blockById.get(id)?.text?.length || 0),
        0
      );
      const candCoverage = rawCharCount > 0 ? Number((candCovered / rawCharCount).toFixed(3)) : 0;

      // 防止截断挽救导致极低覆盖率的“假成功”写进缓存
      if (res.salvaged && rawCharCount >= 800 && candCoverage < 0.45) {
        throw new Error(
          `输出截断且字数覆盖率过低（${(candCoverage * 100).toFixed(1)}%，仅 ${candidate.articles.length} 条）`
        );
      }

      parsed = res.parsed;
      salvaged = res.salvaged;
      sanitizedResult = candidate;
      coveredChars = candCovered;
      charCoverage = candCoverage;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        logger.warn(
          `[全量编目] ${paperDate} 《${paperName}》${edition} 第 ${attempt} 次解析失败，重试中：${err.message}`
        );
      }
    }
  }

  if (!parsed || !sanitizedResult) {
    throw lastErr || new Error(`单版编目失败：${paperDate} 《${paperName}》${edition}`);
  }

  const { articles, usedBlockIds } = sanitizedResult;

  const pageCatalog = {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    page_key: pageKey,
    paper_date: paperDate,
    minguo_date: minguoDate,
    paper_name: paperName,
    edition,
    edition_number: editionNumber,
    image_path: pageMeta?.image_path || layoutData?.image_path || null,
    layout_path: layoutData ? layoutPath : null,
    articles_json_path: articlesJsonPath,
    image_width: imageWidth,
    image_height: imageHeight,
    blocks_count: totalLayoutBlocks,
    input_blocks_count: inputBlocks.length,
    covered_blocks_count: usedBlockIds.size,
    raw_char_count: rawCharCount,
    covered_char_count: coveredChars,
    char_coverage: charCoverage,
    article_count: articles.length,
    salvaged_json: salvaged,
    ocr_model: ocrModel,
    catalog_model: actualModel,
    cataloged_at: catalogedAt,
    articles,
  };

  await ensureDir(path.dirname(articlesJsonPath));
  await writeJsonAtomic(articlesJsonPath, pageCatalog);

  if (options.syncDb !== false) {
    upsertPageCatalog(pageCatalog, { dbPath });
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  logger.info(
    `[全量编目] ${paperDate} 《${paperName}》${edition} -> ${articles.length} 条（字数覆盖 ${(
      charCoverage * 100
    ).toFixed(1)}%，${rawCharCount} 字${salvaged ? '，已截断挽救' : ''}，耗时 ${elapsedSec}s）`
  );

  return { ...pageCatalog, reusedCache: false };
}

async function runWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * 对某一见报日的全部已转录版面并发执行全量结构化编目并入 SQLite。
 */
export async function catalogDatePages(paperDate, options = {}) {
  let pages = Array.isArray(options.pages) && options.pages.length > 0 ? options.pages : null;
  let minguoDate = options.minguoDate || toMinguoDate(paperDate);

  if (!pages) {
    const transcript = await loadDateTranscript(paperDate);
    if (!transcript || !Array.isArray(transcript.pages) || transcript.pages.length === 0) {
      throw new Error(`找不到 ${paperDate} 的版面文字转录文件（请先完成阶段一 OCR）`);
    }
    pages = transcript.pages;
    if (transcript.minguo_date) minguoDate = transcript.minguo_date;
  }

  const concurrency = Math.max(
    1,
    Math.min(6, Number(options.concurrency || process.env.ARCHIVE_CATALOG_CONCURRENCY || 3))
  );

  const startedAt = Date.now();
  const pageResults = await runWithConcurrency(pages, concurrency, async (page) => {
    try {
      return await catalogSinglePage(paperDate, page, {
        force: Boolean(options.force),
        minguoDate,
        model: options.model,
        dbPath: options.dbPath,
        syncDb: options.syncDb,
      });
    } catch (err) {
      logger.warn(
        `[全量编目] ${paperDate} 《${page?.paper_name || '?'}》${page?.edition || ''} 失败并跳过：${err.message}`
      );
      return {
        paper_date: paperDate,
        paper_name: page?.paper_name || '',
        edition: page?.edition || '',
        error: err.message,
        articles: [],
      };
    }
  });

  const okPages = pageResults.filter((r) => !r.error);
  const failedPages = pageResults.filter((r) => r.error);
  const reusedCount = okPages.filter((r) => r.reusedCache).length;
  const totalArticles = okPages.reduce((s, r) => s + (r.articles?.length || 0), 0);
  const totalChars = okPages.reduce((s, r) => s + (r.raw_char_count || 0), 0);
  const coveredChars = okPages.reduce((s, r) => s + (r.covered_char_count || 0), 0);

  logger.success(
    `[全量编目汇总] ${paperDate}：成功 ${okPages.length}/${pages.length} 版（复用缓存 ${reusedCount} 版），共 ${totalArticles} 条，字数覆盖 ${
      totalChars > 0 ? ((coveredChars / totalChars) * 100).toFixed(1) : '0.0'
    }%，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );

  return {
    paper_date: paperDate,
    pages_total: pages.length,
    pages_ok: okPages.length,
    pages_failed: failedPages.length,
    pages_reused: reusedCount,
    total_articles: totalArticles,
    total_chars: totalChars,
    covered_chars: coveredChars,
    results: pageResults,
  };
}

function enumerateIsoDates(fromDate, toDate) {
  const out = [];
  let cur = fromDate;
  for (let guard = 0; guard < 1000 && cur && cur <= toDate; guard += 1) {
    out.push(cur);
    cur = shiftIsoDate(cur, 1);
  }
  return out;
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      force: { type: 'boolean', default: false },
      concurrency: { type: 'string' },
      model: { type: 'string' },
      'rebuild-db': { type: 'boolean', default: false },
      stats: { type: 'boolean', default: false },
      search: { type: 'string' },
      'event-date': { type: 'string' },
      limit: { type: 'string' },
    },
    allowPositionals: true,
  });

  if (values['rebuild-db']) {
    const res = await rebuildArchiveDbFromJson();
    logger.success(
      `[ArchiveDB] 已从 JSON 源真相全量重建索引：${res.dbPath}（${res.pagesIndexed} 版，${res.articlesIndexed} 条）`
    );
    return;
  }

  if (values.search) {
    const rows = searchArchiveArticles(values.search, {
      limit: Number(values.limit) || 20,
      paperDateFrom: values.from,
      paperDateTo: values.to,
    });
    console.log(
      JSON.stringify(
        rows.map((r) => ({
          article_id: r.article_id,
          paper_date: r.paper_date,
          event_date: r.event_date,
          lag_days: r.lag_days,
          paper_name: r.paper_name,
          edition: r.edition,
          article_type: r.article_type,
          category: r.category,
          importance_hint: r.importance_hint,
          title: r.title,
          summary: r.summary,
          date_evidence: r.date_evidence,
        })),
        null,
        2
      )
    );
    return;
  }

  if (values['event-date']) {
    const rows = queryArticlesByEventDate(values['event-date'], {
      limit: Number(values.limit) || 40,
    });
    console.log(
      JSON.stringify(
        rows.map((r) => ({
          article_id: r.article_id,
          event_date: r.event_date,
          paper_date: r.paper_date,
          lag_days: r.lag_days,
          paper_name: r.paper_name,
          edition: r.edition,
          article_type: r.article_type,
          category: r.category,
          importance_hint: r.importance_hint,
          title: r.title,
          date_evidence: r.date_evidence,
          summary: r.summary,
        })),
        null,
        2
      )
    );
    return;
  }

  if (values.stats) {
    openArchiveDb();
    const stats = getArchiveStats({ paperDate: values.date || '' });
    console.log(JSON.stringify(stats, null, 2));
    return;
  }

  const dates = values.date
    ? [values.date]
    : values.from && values.to
      ? enumerateIsoDates(values.from, values.to)
      : [];

  if (dates.length === 0) {
    console.log(
      '用法:\n' +
        '  node src/article-catalog.js --date 1926-12-16 [--force] [--concurrency 3]\n' +
        '  node src/article-catalog.js --from 1926-12-15 --to 1926-12-31 [--force]\n' +
        '  node src/article-catalog.js --rebuild-db\n' +
        '  node src/article-catalog.js --stats [--date 1926-12-16]\n' +
        '  node src/article-catalog.js --search "徐谦"\n' +
        '  node src/article-catalog.js --event-date 1926-12-15'
    );
    return;
  }

  for (const d of dates) {
    try {
      await catalogDatePages(d, {
        force: Boolean(values.force),
        concurrency: values.concurrency ? Number(values.concurrency) : undefined,
        model: values.model,
      });
    } catch (err) {
      logger.warn(`[全量编目] 跳过 ${d}：${err.message}`);
    }
  }

  const stats = getArchiveStats();
  logger.info(
    `[ArchiveDB 状态] ${getArchiveDbPath()} 当前共 ${stats.totals?.total_pages || 0} 版 / ${
      stats.totals?.total_articles || 0
    } 条（覆盖 ${stats.totals?.distinct_paper_dates || 0} 个见报日）`
  );
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    logger.error(`article-catalog 执行失败：${err.message}`);
    process.exitCode = 1;
  });
}
