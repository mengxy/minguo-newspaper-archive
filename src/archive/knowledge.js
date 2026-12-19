import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  queryArticlesByEventDate,
  queryPublishedDayArticles,
  searchArchiveArticles,
} from './archive-db.js';
import { catalogDatePages } from './article-catalog.js';
import { scrapeTimeline } from './scraper.js';
import {
  callReasoningLlm,
  ensureDateTranscript,
  getNewsItemsPath,
  getOutputDir,
  loadDateTranscript,
  loadDigestPromptConfig,
  normalizeNewsCategory,
  resolveLlmConfig,
  resolveReasoningModel,
  selectBalancedEditions,
} from './summarizer.js';
import {
  ensureDir,
  fileExists,
  formatShortDateCn,
  formatSourceCitation,
  getEventLookaheadDays,
  logger,
  readJson,
  shiftIsoDate,
  toMinguoDate,
  writeJsonAtomic,
} from '../shared/utils.js';

const FALLBACK_PAPER_POOL = ['民国日报', '时报', '顺天时报', '世界日报', '华北日报'];
const DEFAULT_FALLBACK_PAPERS = ['民国日报', '顺天时报'];
const LEDGER_LOOKBACK_DAYS = 14;
const DEFAULT_ARCHIVE_MAX_LAG_DAYS = 10;
const EVENT_KEY_SAFE_RE = /[^a-z0-9_\u4e00-\u9fa5-]/gi;

function isArchiveDbEnabled() {
  const raw = String(process.env.KNOWLEDGE_USE_ARCHIVE_DB ?? '1').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function getArchiveMaxLagDays(override) {
  const raw = override ?? process.env.ARCHIVE_EVENT_MAX_LAG_DAYS ?? DEFAULT_ARCHIVE_MAX_LAG_DAYS;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(2, Math.min(30, Math.round(n))) : DEFAULT_ARCHIVE_MAX_LAG_DAYS;
}

export function getKnowledgeCluesPath(date) {
  return path.join(getOutputDir(), `${date}_历史知识线索.json`);
}

export async function loadDateKnowledgeClues(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const cluesPath = getKnowledgeCluesPath(date);
  if (!(await fileExists(cluesPath))) return null;
  try {
    const data = await readJson(cluesPath);
    if (!data || !Array.isArray(data.knowledge_events)) return null;
    return { path: cluesPath, ...data };
  } catch {
    return null;
  }
}

function parseJsonObjectOrArray(rawText, label = 'JSON') {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]);
      } catch {
        // continue
      }
    }
    const arrMatch = /\[[\s\S]*\]/.exec(cleaned);
    if (arrMatch) {
      return JSON.parse(arrMatch[0]);
    }
    throw new Error(`${label} 解析失败：模型未返回合法 JSON。`);
  }
}

function normalizeIsoDate(raw) {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function normalizeEventKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(EVENT_KEY_SAFE_RE, '')
    .slice(0, 64);
}

function normalizeDatePrecision(raw, category = '') {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'exact' || v === 'inferred' || v === 'published') return v;
  if (category === '广告物价') return 'published';
  return 'inferred';
}

function normalizeTitleKey(title) {
  return String(title || '')
    .replace(/[《》「」『』""''()（）【】[\]\s，,。：:；;！!？?·\-]/g, '')
    .toLowerCase();
}

function textBigrams(str) {
  const clean = String(str || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i += 1) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function bigramJaccard(a, b) {
  const setA = textBigrams(a);
  const setB = textBigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter += 1;
  }
  return inter / (setA.size + setB.size - inter);
}

/**
 * 加载近 N 日已收录事件账本（含：1. 过去 14 天已选条目；2. 已被前几天按发生日提前消费过的 targetDate 报面条目）
 */
export async function loadRecentEventLedger(targetDate, outputDir = getOutputDir(), lookbackDays = LEDGER_LOOKBACK_DAYS) {
  if (!(await fileExists(outputDir))) {
    return { recentItems: [], consumedTargetDateItems: [] };
  }
  const files = await fs.readdir(outputDir).catch(() => []);
  const targetMs = Date.parse(`${targetDate}T00:00:00Z`);
  const prevDates = files
    .map((f) => /^(\d{4}-\d{2}-\d{2})_新闻条目\.json$/.exec(f)?.[1])
    .filter((d) => {
      if (!d || d >= targetDate) return false;
      if (!Number.isFinite(targetMs)) return true;
      const diffDays = (targetMs - Date.parse(`${d}T00:00:00Z`)) / 86400000;
      return diffDays > 0 && diffDays <= lookbackDays;
    })
    .sort((a, b) => b.localeCompare(a));

  const recentItems = [];
  const consumedTargetDateItems = [];

  for (const prevDate of prevDates) {
    const data = await readJson(path.join(outputDir, `${prevDate}_新闻条目.json`)).catch(() => null);
    const list = Array.isArray(data?.items) ? data.items : [];
    for (const it of list) {
      if (!it?.selected) continue;
      const sources = Array.isArray(it.sources) ? it.sources : [];
      const entry = {
        date: prevDate,
        event_date: normalizeIsoDate(it.event_date) || prevDate,
        event_key: normalizeEventKey(it.event_key),
        category: String(it.category || '').trim(),
        title: String(it.title || '').trim(),
        summary: String(it.summary || '').trim(),
        sources: sources.map((s) => ({
          paper_date: normalizeIsoDate(s?.paper_date) || prevDate,
          paper_name: String(s?.paper_name || '').trim(),
          edition: String(s?.edition || '第1版').trim() || '第1版',
        })),
      };
      recentItems.push(entry);

      const usedTargetDate = entry.sources.some((s) => s.paper_date === targetDate);
      if (usedTargetDate) {
        consumedTargetDateItems.push(entry);
      }
    }
  }

  return { recentItems, consumedTargetDateItems };
}

function formatEventLedgerForPrompt(ledger, targetDate, maxRecent = 60) {
  const recent = Array.isArray(ledger?.recentItems) ? ledger.recentItems.slice(0, maxRecent) : [];
  const consumed = Array.isArray(ledger?.consumedTargetDateItems) ? ledger.consumedTargetDateItems : [];
  const parts = [];

  if (consumed.length > 0) {
    parts.push(`【已被前几天提前归档消费的 ${targetDate} 报面事件（严禁在 ${targetDate} 重复收录！）】`);
    for (const item of consumed) {
      const targetSrcs = item.sources
        .filter((s) => s.paper_date === targetDate)
        .map((s) => `《${s.paper_name}》${s.edition}`)
        .join('、');
      const keyTag = item.event_key ? ` | key:${item.event_key}` : '';
      parts.push(
        `- [已归入 ${item.date}${keyTag}] ${item.title}（已引 ${targetDate} ${targetSrcs}）：${item.summary.slice(0, 70)}`
      );
    }
  }

  if (recent.length > 0) {
    if (parts.length > 0) parts.push('');
    parts.push(`【近 ${LEDGER_LOOKBACK_DAYS} 日已收录事件账本（用于跨日语义去重：同一事件无 ${targetDate} 当日实质新结果/新里程碑转折时严禁重复收录）】`);
    for (const item of recent) {
      const keyTag = item.event_key ? ` | key:${item.event_key}` : '';
      const evTag = item.event_date && item.event_date !== item.date ? ` | 发生日 ${item.event_date}` : '';
      parts.push(
        `- [${item.date}${evTag} | ${item.category || '时政'}${keyTag}] ${item.title}：${item.summary.slice(0, 65)}`
      );
    }
  }

  return parts.join('\n');
}

function buildKnowledgePrompt({ date, minguoDate, lookaheadDays = 2, recentLedgerText = '' }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const windowNote =
    lookaheadDays > 0
      ? `后续核验阶段会自动扫描 ${date} 及之后 ${lookaheadDays} 天（至 ${shiftIsoDate(date, lookaheadDays)}）的报纸来寻找见报证据，因此请严格按“真实发生日期 = ${date}”列出事件，绝不需要为了迁就电讯滞后而把前几天已发生的旧事硬凑进今天。`
      : `请严格聚焦真实发生日期为 ${date} 当天的事件。`;

  const systemPrompt = [
    '你是一位精通中国近现代史、民国政治军事外交史及二十世纪世界史的历史学者。',
    '请以严谨的历史年表知识为起点，梳理确凿发生在指定日期当天的重大历史事件线索，供后续在真实历史报纸（含后续数日见报）影印转录文本中逐一核验。',
    '严格原则：',
    `1. **严格按事件真实发生日期归档**：仅列出真实发生日期确为 ${date} 当天的中外重大政局、军事、外交、经济与社会事件（event_date 必须严格等于 ${date}）。${windowNote}`,
    '2. **严禁跨日重复炒冷饭**：参考下方【近14日已收录事件账本】，凡前几天已经报道过的同一事件（如持续多日的同一病况、同一就职/进城、同一战役的无新进展报道），除非在当天发生了确凿的新里程碑转折（例如从病重转为驾崩改元、正式下令/签约/占领新城市），否则严禁重复列出。',
    '3. **宁缺毋滥**：严禁把前1~2天或不同月份/年份的事件错置到该日；若某事发生日期不确定，宁可少列也不要硬凑。',
    '4. 每条给出规范英文/拼音下划线 `event_key`、可在民国报纸中检索的关键词（人名、地名、机构、电报/会议名称）以及最可能刊载的报刊推荐。',
    '5. 严格只输出合法 JSON 对象，不加额外 Markdown 说明。',
  ].join('\n');

  const userLines = [
    `请根据确凿历史年表，列出真实发生在 ${date}${minguoLabel} 当天的最重要 5~10 条历史事件线索：`,
  ];
  if (recentLedgerText) {
    userLines.push('', recentLedgerText);
  }
  userLines.push(
    '',
    '严格输出如下 JSON 结构：',
    '{',
    '  "knowledge_events": [',
    '    {',
    '      "id": "k_01",',
    '      "event_key": "简短规范标识如 taisho_death",',
    '      "title": "10~26字简明事件标题",',
    `      "event_date": "${date}",`,
    '      "category": "时政|军事|外交|金融商业|社会民生|国际",',
    '      "initial_importance": 5,',
    '      "summary": "40~80字客观历史事实简述，直接写明何人何机构在何地做何事",',
    '      "search_keywords": ["关键词1", "关键词2", "关键词3"],',
    '      "recommended_papers": ["申报", "大公报", "益世报", "晨报", "民国日报", "顺天时报"]',
    '    }',
    '  ]',
    '}'
  );

  return { systemPrompt, userPrompt: userLines.join('\n') };
}

function sanitizeKnowledgeEvents(rawParsed, targetDate = '') {
  const rawList = Array.isArray(rawParsed)
    ? rawParsed
    : Array.isArray(rawParsed?.knowledge_events)
      ? rawParsed.knowledge_events
      : Array.isArray(rawParsed?.events)
        ? rawParsed.events
        : [];

  const droppedWrongDate = [];
  const out = rawList
    .map((ev, idx) => {
      const title = String(ev?.title || '').trim();
      const summary = String(ev?.summary || '').trim();
      if (!title || !summary) return null;
      const evDate = normalizeIsoDate(ev?.event_date);
      if (targetDate && evDate && evDate !== targetDate) {
        droppedWrongDate.push(`${title}(${evDate})`);
        return null;
      }
      const imp = Math.max(1, Math.min(5, Math.round(Number(ev?.initial_importance || ev?.importance) || 4)));
      const keywords = Array.isArray(ev?.search_keywords)
        ? ev.search_keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 6)
        : [];
      const recPapers = Array.isArray(ev?.recommended_papers)
        ? ev.recommended_papers.map((p) => String(p || '').replace(/[《》\s]/g, '').trim()).filter(Boolean)
        : [];
      return {
        id: String(ev?.id || `k_${String(idx + 1).padStart(2, '0')}`).trim(),
        event_key: normalizeEventKey(ev?.event_key),
        title,
        event_date: evDate || targetDate,
        category: normalizeNewsCategory(ev?.category),
        initial_importance: imp,
        summary,
        search_keywords: keywords,
        recommended_papers: recPapers,
      };
    })
    .filter(Boolean);

  if (droppedWrongDate.length > 0) {
    logger.info(`[知识线索] 已自动剔除 ${droppedWrongDate.length} 条非 ${targetDate} 当日发生线索：${droppedWrongDate.join('；')}`);
  }
  return out;
}

/**
 * 第一步：从历史知识出发，获取真实发生在 date 当天最重要的 5~10 条历史事件线索
 */
export async function extractHistoricalKnowledgeEvents(date, options = {}) {
  const minguoDate = String(options.minguoDate || '');
  const lookaheadDays = getEventLookaheadDays(options.lookaheadDays);
  const existing = await loadDateKnowledgeClues(date);
  if (
    !options.force &&
    existing &&
    existing.clues_version === 'v3' &&
    existing.knowledge_events.length > 0
  ) {
    logger.info(`[知识线索] 复用 ${date} 已缓存的历史知识线索（v3，${existing.knowledge_events.length} 条）。`);
    return {
      cluesPath: existing.path,
      knowledgeEvents: existing.knowledge_events,
      model: existing.model || null,
      provider: existing.provider || null,
      reusedCache: true,
    };
  }

  let recentLedgerText = String(options.recentLedgerText || '').trim();
  if (!recentLedgerText) {
    const ledger = await loadRecentEventLedger(date, getOutputDir(), LEDGER_LOOKBACK_DAYS);
    recentLedgerText = formatEventLedgerForPrompt(ledger, date, 50);
  }

  const { systemPrompt, userPrompt } = buildKnowledgePrompt({
    date,
    minguoDate,
    lookaheadDays,
    recentLedgerText,
  });
  const cfg = resolveLlmConfig();
  const preferredModel = resolveReasoningModel(cfg);

  logger.info(`[知识线索] 正在梳理真实发生于 ${date} 当天的最重要历史事件线索...`);
  const { text, model, provider } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.2,
    model: preferredModel,
    label: `历史知识线索 [${date}]`,
  });

  const parsed = parseJsonObjectOrArray(text, '历史知识线索');
  const knowledgeEvents = sanitizeKnowledgeEvents(parsed, date);

  const cluesPath = getKnowledgeCluesPath(date);
  await ensureDir(getOutputDir());
  await writeJsonAtomic(cluesPath, {
    date,
    minguo_date: minguoDate,
    clues_version: 'v3',
    lookahead_days: lookaheadDays,
    model,
    provider,
    updated_at: new Date().toISOString(),
    knowledge_events: knowledgeEvents,
  });

  logger.success(`[知识线索] ${date} 已生成 ${knowledgeEvents.length} 条当日发生历史线索（模型：${model}）。`);
  return {
    cluesPath,
    knowledgeEvents,
    model,
    provider,
    reusedCache: false,
  };
}

function selectLookaheadNewsPages(papers = [], maxImages = 6) {
  const withRank = papers.filter((p) => p?.paper_name && p?.image_path).map((p) => {
    const edNum = Number(String(p.edition || '').match(/\d+/)?.[0]) || Number(p.edition_number) || 1;
    // 前瞻日（T+1/T+2）优先采编要闻版（第2、3版），其次第1、4版
    const rank = edNum === 2 ? 0 : edNum === 3 ? 1 : edNum === 1 ? 2 : edNum === 4 ? 3 : 4;
    return { ...p, _edRank: rank };
  });
  withRank.sort((a, b) => a._edRank - b._edRank);
  return selectBalancedEditions(withRank, maxImages);
}

/**
 * 收集 T ~ T+lookaheadDays 多日窗口的报纸转录页，每页附带 paper_date
 */
async function collectLookaheadWindowPages(targetDate, options = {}) {
  const outputDir = getOutputDir();
  const maxImages = Math.max(1, Math.min(16, Number(options.maxImages) || 8));
  const lookaheadDays = getEventLookaheadDays(options.lookaheadDays);
  const forceOcr = Boolean(options.forceOcr);

  const windowPages = [];
  const windowDates = [];
  const missingLookaheadDates = [];
  let targetMeta = null;
  let targetOcrStats = null;

  for (let offset = 0; offset <= lookaheadDays; offset += 1) {
    const paperDate = shiftIsoDate(targetDate, offset);
    if (!paperDate) continue;
    const metaPath = path.join(outputDir, `${paperDate}_meta.json`);
    if (!(await fileExists(metaPath))) {
      if (offset === 0) {
        throw new Error(`未找到 ${targetDate} 的元数据文件（${metaPath}），请先抓取该日期报纸。`);
      }
      missingLookaheadDates.push(paperDate);
      continue;
    }

    const meta = await readJson(metaPath);
    if (offset === 0) targetMeta = meta;
    const allPapers = Array.isArray(meta.papers) ? meta.papers : [];
    const selectedPages =
      offset === 0
        ? selectBalancedEditions(allPapers, maxImages)
        : selectLookaheadNewsPages(allPapers, Math.min(maxImages, 6));

    if (selectedPages.length === 0) {
      if (offset === 0) {
        throw new Error(`${targetDate} 尚无可用的已下载版面图片。`);
      }
      missingLookaheadDates.push(paperDate);
      continue;
    }

    const minguo = meta.minguo_date || toMinguoDate(paperDate);
    const ocrResult = await ensureDateTranscript(paperDate, selectedPages, {
      force: offset === 0 ? forceOcr : false,
      minguoDate: minguo,
    });
    if (offset === 0) targetOcrStats = ocrResult.ocrStats;

    if (ocrResult.pages.length > 0) {
      windowDates.push(paperDate);
      for (const p of ocrResult.pages) {
        windowPages.push({
          ...p,
          paper_date: paperDate,
        });
      }
    }
  }

  if (missingLookaheadDates.length > 0) {
    logger.warn(
      `[多日采编窗口] ${targetDate} 的前瞻日 ${missingLookaheadDates.join('、')} 尚未抓取，仅使用已就绪日期（${windowDates.join('、')}）；建议提前抓取至 ${shiftIsoDate(targetDate, lookaheadDays)} 以捕获隔日见报事件。`
    );
  }

  return {
    targetMeta,
    targetOcrStats,
    windowDates,
    missingLookaheadDates,
    windowPages,
  };
}

function formatMultiDayTranscript(windowPages, targetDate) {
  return windowPages
    .map((p) => {
      const pDate = p.paper_date || targetDate;
      const isTarget = pDate === targetDate;
      const limit = isTarget ? 14000 : 7500;
      const rawText = String(p.text || '').trim();
      const clipped = rawText.length > limit ? `${rawText.slice(0, limit)}\n...(后续版面略)` : rawText;
      const tag = isTarget ? '当日' : `后续见报 ${formatShortDateCn(pDate, targetDate)}`;
      return `=== [见报日期 ${pDate} (${tag})] 《${p.paper_name}》 ${p.edition || '第1版'} ===\n${clipped}`;
    })
    .join('\n\n');
}

function buildValidPageIndex(pages, fallbackDate = '') {
  const exactSet = new Set();
  const byPaperEdition = new Map();
  for (const p of pages) {
    if (!p?.paper_name) continue;
    const pDate = normalizeIsoDate(p.paper_date) || fallbackDate;
    const ed = String(p.edition || '第1版').trim() || '第1版';
    const exactKey = `${pDate}::${p.paper_name}::${ed}`;
    exactSet.add(exactKey);
    const peKey = `${p.paper_name}::${ed}`;
    if (!byPaperEdition.has(peKey)) byPaperEdition.set(peKey, []);
    const list = byPaperEdition.get(peKey);
    if (!list.includes(pDate)) list.push(pDate);
  }
  return { exactSet, byPaperEdition };
}

function sanitizeSourcesAgainstWindow(rawSources, validIndex, targetDate, articleById = null) {
  const list = Array.isArray(rawSources) ? rawSources : [];
  const seen = new Set();
  const out = [];
  for (const src of list) {
    const refArtId = String(src?.article_id || src?.articleId || '').trim();
    const refArt = refArtId && articleById ? articleById.get(refArtId) : null;

    let paperName = String(src?.paper_name || src?.paperName || refArt?.paper_name || '')
      .replace(/[《》\s]/g, '')
      .trim();
    let edition = String(src?.edition || refArt?.edition || '第1版').trim() || '第1版';
    if (!paperName) continue;

    let paperDate = normalizeIsoDate(src?.paper_date || src?.paperDate || src?.date || refArt?.paper_date);
    const peKey = `${paperName}::${edition}`;
    if (refArt) {
      paperDate = refArt.paper_date;
      paperName = refArt.paper_name;
      edition = refArt.edition;
    } else if (paperDate) {
      if (validIndex.exactSet.size > 0 && !validIndex.exactSet.has(`${paperDate}::${peKey}`)) {
        // 模型偶尔把见报日填错1天，仅当窗口中唯一存在该报该版时容错修正
        const candidates = validIndex.byPaperEdition.get(peKey) || [];
        if (candidates.length === 1) {
          paperDate = candidates[0];
        } else {
          continue;
        }
      }
    } else {
      const candidates = validIndex.byPaperEdition.get(peKey) || [];
      if (candidates.includes(targetDate)) {
        paperDate = targetDate;
      } else if (candidates.length === 1) {
        paperDate = candidates[0];
      } else {
        continue;
      }
    }

    const dedupKey = `${paperDate}::${paperName}::${edition}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({
      paper_date: paperDate,
      paper_name: paperName,
      edition,
      ...(refArt
        ? {
            article_id: refArt.article_id,
            ...(Array.isArray(refArt.block_ids) && refArt.block_ids.length > 0
              ? { block_ids: refArt.block_ids }
              : {}),
            ...(Array.isArray(refArt.bbox_1000) && refArt.bbox_1000.length === 4
              ? { archive_bbox_1000: refArt.bbox_1000 }
              : {}),
          }
        : {}),
    });
  }
  return out;
}

function sanitizeMatchedItems(
  rawList,
  validIndex,
  targetDate,
  defaultOrigin = 'knowledge_matched',
  droppedLog = [],
  articleById = null
) {
  const list = Array.isArray(rawList) ? rawList : [];
  return list
    .map((item) => {
      const title = String(item?.title || '').trim();
      const summary = String(item?.summary || '').trim();
      const category = normalizeNewsCategory(item?.category);
      const rawSources = Array.isArray(item?.sources) ? [...item.sources] : [];
      if (Array.isArray(item?.article_ids) && articleById) {
        for (const aid of item.article_ids) {
          const idStr = String(aid || '').trim();
          const art = articleById.get(idStr);
          if (art && !rawSources.some((s) => s?.article_id === idStr)) {
            rawSources.push({
              article_id: art.article_id,
              paper_date: art.paper_date,
              paper_name: art.paper_name,
              edition: art.edition,
            });
          }
        }
      }
      const sources = sanitizeSourcesAgainstWindow(rawSources, validIndex, targetDate, articleById);
      if (!title || !summary || sources.length === 0) return null;

      const eventDate = normalizeIsoDate(item?.event_date);
      const precision = normalizeDatePrecision(item?.event_date_precision, category);

      // 硬过滤 1：模型自己明确标出事件发生日 !== targetDate 的滞后旧闻或次日新事，一律拦截
      if (eventDate && eventDate !== targetDate) {
        droppedLog.push({
          title,
          reason: `事件发生日为 ${eventDate}，非 ${targetDate}`,
          stage: 'code_event_date_guard',
        });
        return null;
      }

      // 硬过滤 2：广告物价 / 刊登即生效类只允许取 targetDate 当日报纸，不把 T+1/T+2 广告错拉到 T 日
      if (category === '广告物价' || precision === 'published') {
        const sameDaySources = sources.filter((s) => s.paper_date === targetDate);
        if (sameDaySources.length === 0) {
          droppedLog.push({
            title,
            reason: `刊登生效类/广告物价仅见于后续日期报纸（${sources.map((s) => s.paper_date).join('、')}），不归入 ${targetDate}`,
            stage: 'code_published_date_guard',
          });
          return null;
        }
        return {
          knowledge_id: item?.knowledge_id ? String(item.knowledge_id).trim() : null,
          origin: defaultOrigin,
          event_date: targetDate,
          event_date_precision: 'published',
          event_key: normalizeEventKey(item?.event_key),
          title,
          category,
          importance: Math.max(1, Math.min(5, Math.round(Number(item?.importance) || 4))),
          importance_reason: String(item?.importance_reason || '').trim(),
          summary,
          sources: sameDaySources,
        };
      }

      return {
        knowledge_id: item?.knowledge_id ? String(item.knowledge_id).trim() : null,
        origin: defaultOrigin,
        event_date: eventDate || targetDate,
        event_date_precision: precision,
        event_key: normalizeEventKey(item?.event_key),
        title,
        category,
        importance: Math.max(1, Math.min(5, Math.round(Number(item?.importance) || 4))),
        importance_reason: String(item?.importance_reason || '').trim(),
        summary,
        sources,
      };
    })
    .filter(Boolean);
}

function sanitizeUnmatchedReevaluated(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  return list
    .map((row) => {
      const knowledgeId = String(row?.knowledge_id || row?.id || '').trim();
      const title = String(row?.title || '').trim();
      if (!knowledgeId && !title) return null;
      const reImp = Math.max(
        1,
        Math.min(5, Math.round(Number(row?.reevaluated_importance ?? row?.importance) || 2))
      );
      const stillImportant = Boolean(row?.still_important) && reImp >= 4;
      const fallbackPapers = Array.isArray(row?.fallback_papers)
        ? row.fallback_papers.map((p) => String(p || '').replace(/[《》\s]/g, '').trim()).filter(Boolean)
        : [];
      return {
        knowledge_id: knowledgeId,
        title,
        reevaluated_importance: reImp,
        still_important: stillImportant,
        reason: String(row?.reason || '').trim(),
        fallback_papers: fallbackPapers,
      };
    })
    .filter(Boolean);
}

function sanitizeSkippedDuplicates(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  return list
    .map((row) => {
      const title = String(row?.title || '').trim();
      if (!title) return null;
      return {
        title,
        duplicate_of_date: normalizeIsoDate(row?.duplicate_of_date || row?.date) || String(row?.duplicate_of_date || '').trim(),
        duplicate_of_title: String(row?.duplicate_of_title || '').trim(),
        reason: String(row?.reason || '').trim(),
        stage: 'llm_semantic_dedup',
      };
    })
    .filter(Boolean);
}

function buildMatchAndReevalPrompt({ date, minguoDate, windowDates, knowledgeEvents, sourceText, recentLedgerText }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const windowDesc =
    windowDates.length > 1
      ? `${windowDates.join('、')}（当日 + 后续见报前瞻窗口）`
      : `${date}（仅当日报纸）`;

  const systemPrompt = [
    '你是一位极其严谨的民国历史报刊主编与史料核查专家。',
    '你的核心任务是构建「按事件发生日期归档、零跨日重复」的高可信新闻条目，将【当日历史事件线索】与【多日报纸转录文字】逐条实证核验，并对近 14 日已收录事件做语义级去重。',
    '',
    '铁律（必须逐条严格遵守）：',
    '1. **混合双轨归档原则（最高优先级）**：',
    `   - **新闻事件类（时政 / 军事 / 外交 / 国际 / 突发社会事件）**：严格按**真实事件发生日期 \`event_date\`** 归档！可在 ${windowDesc} 任一日报纸中核验（对照电文抬头如“二十五日电”“十三日电”“昨晨”及史实年表），**只收录确凿发生于 ${date} 当天（\`event_date === "${date}"\`）的新闻**。`,
    `     * 例：12月25日发生的事件在12月26日《大公报》第2版见报 → 归入 1926-12-25，\`event_date="1926-12-25"\`，\`sources=[{"paper_date":"1926-12-26","paper_name":"大公报","edition":"第2版"}]\`。`,
    `     * 严禁把发生在 ${date} 之前（前1~10天的滞后旧电/重炒旧闻）或 ${date} 之后（次日/隔日才新发生的事）的新闻塞入 ${date}！若判断事件发生日不是 ${date}，直接忽略不要输出到 matched 或 supplemental_paper_items。`,
    `   - **刊登生效类（广告物价、银行/公司/书局启事、当日行情、无明确独立发生日的本埠民生）**：仅从 **[见报日期 ${date} (当日)]** 的报纸中抽取，设 \`event_date="${date}"\`、\`event_date_precision="published"\`，\`sources\` 只能引用 \`paper_date="${date}"\` 的当日报纸。严禁把后续日期的广告/行情拉到 ${date}！`,
    '2. **语义级跨日去重（对照【近14日已收录事件账本】）**：',
    `   - 凡在近 14 日账本中已收录过的同一事件（即使换了标题或不同报纸复述，如“天皇连日病重”“同一部队持续南下”“同一场已报道过的就职/占城”），除非在 ${date} 当天出现了**确凿的新结果/新里程碑转折**，否则一律跳过不收录，并在 \`skipped_duplicates\` 中写明跳过的标题与对应旧日期；`,
    `   - 凡标明【已被前几天提前归档消费的 ${date} 报面事件】，严禁在 ${date} 再次收录；`,
    '   - 同一商号/书局/银行的同类循环广告（冬季大廉价、书目预约、清理处常规启事），近 14 日内已收录过的直接跳过。',
    '3. **严格实证出处（paper_date + paper_name + edition）**：',
    '   - 每条 `sources` 必须精确填写输入转录文本中真实出现的 `paper_date`（YYYY-MM-DD）、`paper_name` 和 `edition`，严禁混日张冠李戴或杜撰版次。',
    '4. **《新闻联播》正式新闻叙事**：',
    '   - `summary` 必须以事件当事方为主语，庄重简练陈述“何人/何机构在何地做了何事、结果与关键数字”；相对时间（“昨日”“本月”）折算为明确日期；严禁写“《XX报》报道/载/刊……”“内容涉及……”，报纸出处只放 `sources`。',
    '5. **未命中线索重估（unmatched_reevaluated）**：',
    `   - 对未在多日窗口主报中命中的线索重估 \`reevaluated_importance\`（1~5）；若实际不发生于 ${date} 或史料分量有限设 \`still_important: false\`；仅确发生于 ${date} 且影响重大者设 \`still_important: true\` 并给 \`fallback_papers\`（从：民国日报、时报、顺天时报、世界日报、华北日报 选）。`,
    '6. **补充条目配比（supplemental_paper_items）**：',
    `   - 从转录文本中再补充 6~10 条未在知识线索中提及的有效条目（包括确发生于 ${date} 的其他新闻事件，以及来自 ${date} 当日报纸的金融商业、社会民生、广告物价条目），其中金融商业、社会民生、广告物价合计不少于补充条目的 40%（且均不与近14日账本重复）。`,
    '7. **古报 OCR 细节还原**：老式单行从右向左横排标题偶有字序倒排，请结合上下文自然还原。',
    '8. **严格输出合法 JSON 对象**，不要附带任何 Markdown 说明文字。',
  ].join('\n');

  const eventsText =
    knowledgeEvents.length > 0
      ? knowledgeEvents
          .map(
            (ev) =>
              `- ${ev.id} [${ev.category} | 重要度 ${ev.initial_importance}/5 | 发生日 ${ev.event_date || date}${ev.event_key ? ` | key:${ev.event_key}` : ''}] ${ev.title}\n  简介：${ev.summary}\n  关键词：${(ev.search_keywords || []).join('、')}`
          )
          .join('\n')
      : '（无预设历史线索，请直接依据多日报纸核验确发生于当日的事件及当日民生/商业条目）';

  const userParts = [
    `目标归档日期（事件发生日期）：${date}${minguoLabel}`,
    `可用报面采编窗口：${windowDesc}`,
  ];
  if (recentLedgerText) {
    userParts.push('', recentLedgerText);
  }
  userParts.push(
    '',
    '【当日历史事件线索（发生日均为目标日期）】',
    eventsText,
    '',
    '【多日报纸实际转录文字】',
    sourceText,
    '',
    '严格输出如下 JSON 对象：',
    '{',
    '  "matched": [',
    '    {',
    '      "knowledge_id": "k_01",',
    '      "event_key": "简短规范标识如 taisho_death",',
    `      "event_date": "${date}",`,
    '      "event_date_precision": "exact|inferred|published",',
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际",',
    '      "importance": 5,',
    '      "importance_reason": "15~35字说明（注明发生日依据）",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足具体数字与明确日期，严禁出现某报报道字样",',
    `      "sources": [{"paper_date": "${windowDates[0] || date}", "paper_name": "申报", "edition": "第2版"}]`,
    '    }',
    '  ],',
    '  "unmatched_reevaluated": [',
    '    {',
    '      "knowledge_id": "k_02",',
    '      "title": "未命中线索标题",',
    '      "reevaluated_importance": 4,',
    '      "still_important": true,',
    '      "reason": "20~45字重估说明",',
    '      "fallback_papers": ["民国日报", "顺天时报"]',
    '    }',
    '  ],',
    '  "supplemental_paper_items": [',
    '    {',
    '      "event_key": "简短规范标识",',
    `      "event_date": "${date}",`,
    '      "event_date_precision": "exact|inferred|published",',
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际",',
    '      "importance": 4,',
    '      "importance_reason": "15~35字说明",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足具体数字，严禁出现某报报道字样",',
    `      "sources": [{"paper_date": "${date}", "paper_name": "大公报", "edition": "第2版"}]`,
    '    }',
    '  ],',
    '  "skipped_duplicates": [',
    '    {',
    '      "title": "被跳过的新闻或广告标题",',
    '      "duplicate_of_date": "YYYY-MM-DD",',
    '      "duplicate_of_title": "账本中已收录的对应标题",',
    '      "reason": "一句话说明为何属于重复报道或非当日发生"',
    '    }',
    '  ]',
    '}'
  );

  return { systemPrompt, userPrompt: userParts.join('\n') };
}

/**
 * 第二步：将当日历史线索与多日窗口报纸转录文字比对核验、裁定发生日、执行14天语义去重并抽取补充条目
 */
export async function matchKnowledgeWithNewspapers(date, minguoDate, knowledgeEvents, pages, options = {}) {
  const windowPages = pages.map((p) => ({
    ...p,
    paper_date: normalizeIsoDate(p.paper_date) || date,
  }));
  const windowDates = [...new Set(windowPages.map((p) => p.paper_date))].sort();
  const sourceText = formatMultiDayTranscript(windowPages, date);
  const validIndex = buildValidPageIndex(windowPages, date);
  const recentLedgerText = String(options.recentLedgerText || '').trim();

  const { systemPrompt, userPrompt } = buildMatchAndReevalPrompt({
    date,
    minguoDate,
    windowDates,
    knowledgeEvents,
    sourceText,
    recentLedgerText,
  });

  const cfg = resolveLlmConfig();
  const preferredModel = resolveReasoningModel(cfg);

  logger.info(
    `[知识核验] 正在将 ${knowledgeEvents.length} 条当日线索与 ${windowDates.length} 天共 ${windowPages.length} 版报纸（${windowDates.join('、')}）比对核验并执行14天语义去重...`
  );
  const { text, model, provider } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.12,
    model: preferredModel,
    label: `知识与多日报纸核验 [${date}]`,
    timeoutMs: 300000,
  });

  const parsed = parseJsonObjectOrArray(text, '知识与多日报纸核验');
  const codeDropped = [];
  const matched = sanitizeMatchedItems(parsed?.matched, validIndex, date, 'knowledge_matched', codeDropped);
  const supplementalItems = sanitizeMatchedItems(
    parsed?.supplemental_paper_items,
    validIndex,
    date,
    'newspaper_supplement',
    codeDropped
  );
  const llmSkipped = sanitizeSkippedDuplicates(parsed?.skipped_duplicates);

  if (codeDropped.length > 0) {
    logger.info(
      `[日期硬校验] ${date} 代码层拦截 ${codeDropped.length} 条错日/跨日广告条目：${codeDropped
        .map((d) => `「${d.title}」(${d.reason})`)
        .join('；')}`
    );
  }

  return {
    matched,
    unmatchedReevaluated: sanitizeUnmatchedReevaluated(parsed?.unmatched_reevaluated),
    supplementalItems,
    skippedDuplicates: [...llmSkipped, ...codeDropped],
    model,
    provider,
  };
}

/**
 * 从 SQLite 结构化史料库中为 targetDate 召回三组高信噪比候选：
 * 1. 全库中真实发生日 = targetDate 的跨日报道（支持 T ~ T+maxLagDays，覆盖远地滞后电讯）；
 * 2. targetDate 当日报纸的广告/物价/行情/启事/本埠民生及无明确发生日高分条目；
 * 3. 历史线索关键词跨库 FTS 反查命中（兜底 OCR 电头缺失导致 event_date=unknown 的重大报道）。
 */
export function collectArchiveCandidatesForDate(targetDate, knowledgeEvents = [], options = {}) {
  const maxLagDays = getArchiveMaxLagDays(options.maxLagDays);
  const paperDateTo = shiftIsoDate(targetDate, maxLagDays) || targetDate;

  const eventHits = queryArticlesByEventDate(targetDate, {
    maxLagDays,
    excludeTypes: ['ad', 'market_quote', 'serial'],
    limit: 36,
  });

  const publishedHits = queryPublishedDayArticles(targetDate, {
    limit: 40,
  });

  const clueHits = [];
  const clueHitReasons = new Map();
  for (const ev of knowledgeEvents || []) {
    const kws = (ev.search_keywords || []).filter((k) => String(k || '').trim().length >= 2);
    const queries = [];
    if (kws.length >= 2) queries.push(`${kws[0]} ${kws[1]}`);
    if (kws.length >= 1) queries.push(kws[0]);
    const matchedIdsForClue = new Set();
    for (const q of queries) {
      if (matchedIdsForClue.size >= 3) break;
      const rows = searchArchiveArticles(q, {
        paperDateFrom: targetDate,
        paperDateTo,
        limit: 4,
      });
      for (const row of rows) {
        if (matchedIdsForClue.has(row.article_id)) continue;
        matchedIdsForClue.add(row.article_id);
        clueHits.push(row);
        if (!clueHitReasons.has(row.article_id)) {
          clueHitReasons.set(row.article_id, `线索 ${ev.id} 关键词「${q}」命中`);
        }
        if (matchedIdsForClue.size >= 3) break;
      }
    }
  }

  const candidateMap = new Map();
  const groupEvent = [];
  const groupClue = [];
  const groupPublished = [];

  for (const art of eventHits) {
    if (candidateMap.has(art.article_id)) continue;
    candidateMap.set(art.article_id, art);
    groupEvent.push(art);
  }
  for (const art of clueHits) {
    if (candidateMap.has(art.article_id)) continue;
    candidateMap.set(art.article_id, art);
    groupClue.push(art);
    if (groupClue.length >= 12) break;
  }
  for (const art of publishedHits) {
    if (candidateMap.has(art.article_id)) continue;
    const isLifeOrAd =
      ['ad', 'market_quote', 'notice'].includes(art.article_type) ||
      ['金融商业', '社会民生', '广告物价'].includes(art.category);
    const isUnknownHigh =
      art.event_date == null && Number(art.importance_hint || 0) >= 4;
    if (!isLifeOrAd && !isUnknownHigh) continue;
    candidateMap.set(art.article_id, art);
    groupPublished.push(art);
    if (groupPublished.length >= 18) break;
  }

  const allCandidates = [...groupEvent, ...groupClue, ...groupPublished];
  const paperDates = [...new Set(allCandidates.map((a) => a.paper_date).filter(Boolean))].sort();

  return {
    allCandidates,
    groupEvent,
    groupClue,
    groupPublished,
    clueHitReasons,
    candidateMap,
    paperDates,
    maxLagDays,
  };
}

function formatArchiveCandidateLine(art, idx, extraTag = '') {
  const lagStr = art.lag_days != null ? `lag=${art.lag_days}天` : 'lag=未知';
  const evStr = art.event_date
    ? `${art.event_date}(${art.event_date_precision}, ${lagStr}${art.date_evidence ? `, 依据:${art.date_evidence}` : ''})`
    : '未标明';
  const areaPct = art.area_ratio != null ? `${(art.area_ratio * 100).toFixed(1)}%` : '-';
  const rawSnippet = String(art.raw_text || '').replace(/\s+/g, ' ').trim();
  const needExcerpt = !art.summary || Number(art.importance_hint || 0) >= 4;
  const excerptLimit = !art.summary ? 180 : 120;
  const excerpt = needExcerpt
    ? rawSnippet.length > excerptLimit
      ? `${rawSnippet.slice(0, excerptLimit)}…`
      : rawSnippet
    : '';
  const priceTag = Array.isArray(art.prices) && art.prices.length > 0 ? ` | 价格:${art.prices.slice(0, 3).join('；')}` : '';
  const tagPart = extraTag ? ` | ${extraTag}` : '';
  return [
    `[C${idx + 1}] id="${art.article_id}" | ${art.paper_date} 《${art.paper_name}》${art.edition} | 发生日=${evStr} | ${art.article_type}/${art.category} | 重要度=${art.importance_hint} | 版面=${areaPct}${priceTag}${tagPart}`,
    `  标题：${art.title}${art.summary ? `｜摘要：${art.summary}` : ''}`,
    excerpt ? `  原文摘录：${excerpt}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildArchiveMatchPrompt({
  date,
  minguoDate,
  candidatesBundle,
  knowledgeEvents,
  recentLedgerText,
}) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const coveredDatesDesc =
    candidatesBundle.paperDates.length > 0
      ? `${candidatesBundle.paperDates.join('、')}（全库跨日检索，最大滞后 ${candidatesBundle.maxLagDays} 天）`
      : `${date}`;

  const systemPrompt = [
    '你是一位极其严谨的民国历史报刊主编与史料核查专家。',
    '现在底层已完成单版全量结构化编目与 SQLite 跨日索引。你的任务是基于已按真实发生日检索出的【跨日结构化候选报道】、【当日见报民生/商情/广告】以及【当日历史事件线索】，产出「按事件发生日期归档、跨报合并、零跨日重复」的高可信新闻条目 JSON。',
    '',
    '铁律（必须逐条严格遵守）：',
    '1. **按真实发生日归档 + 跨报合并**：',
    `   - 候选池已突破 T+2 限制，自动召回滞后至 ${candidatesBundle.maxLagDays} 天内见报的远地电讯；请认真核对每条候选的原文与电头，**只收录确凿发生于 ${date} 当天的新闻事件**（同事件多篇跨报候选必须合并为一条，在 \`sources\` 中列出全部对应的 \`article_id\`、\`paper_date\`、\`paper_name\`、\`edition\`）。`,
    `   - 商业广告、商情行情、常规启事、无独立发生日的本埠民生只可从【见报日 ${date} 当日条目】中选取，设 \`event_date="${date}"\`、\`event_date_precision="published"\`。`,
    '2. **语义级跨日去重（对照【近14日已收录事件账本】）**：',
    `   - 凡近 14 日已收录过的同一事件（除非 ${date} 当天出现确凿新结果/里程碑转折），或已被前几天提前归档消费的 ${date} 报面事件，以及同类循环广告，一律跳过并写入 \`skipped_duplicates\`。`,
    '3. **严格溯源（必须携带真实 `article_id`）**：',
    '   - 每条 `sources` 必须来自下方候选池，并**精确填写对应的 `article_id`、`paper_date`、`paper_name`、`edition`**，严禁杜撰或张冠李戴。',
    '4. **《新闻联播》正式新闻叙事**：',
    '   - `summary` 以事件当事方为主语客观陈述“谁在何时何地做了何事、结果与关键数字”；相对日期折算为绝对日期；严禁写“《XX报》报道/载/刊……”，出处只放 `sources`。',
    '5. **历史线索防漏核验（unmatched_reevaluated）**：',
    `   - 对未在候选池中命中的历史线索重估 \`reevaluated_importance\`（1~5）；若确实发生于 ${date} 且影响重大设 \`still_important: true\` 并推荐 \`fallback_papers\`（从：民国日报、时报、顺天时报、世界日报、华北日报 选）。`,
    '6. **补充条目配比（supplemental_paper_items）**：',
    `   - 除命中历史线索的 \`matched\` 外，从候选池再精选 8~12 条高质量有效条目（覆盖确发生于 ${date} 的其他重要新闻/跨日电讯 + ${date} 当日报纸的金融商业/社会民生/广告物价条目），其中金融商业、社会民生、广告物价合计不少于补充条目的 40%（均不与近14日账本重复）。`,
    '7. **严格只输出合法 JSON 对象**，不要附带 Markdown 说明文字。',
  ].join('\n');

  const eventsText =
    knowledgeEvents.length > 0
      ? knowledgeEvents
          .map(
            (ev) =>
              `- ${ev.id} [${ev.category} | 重要度 ${ev.initial_importance}/5 | 发生日 ${ev.event_date || date}${ev.event_key ? ` | key:${ev.event_key}` : ''}] ${ev.title}\n  简介：${ev.summary}\n  关键词：${(ev.search_keywords || []).join('、')}`
          )
          .join('\n')
      : '（无预设历史线索，直接依据结构化候选库整理当日核心新闻与民生商情）';

  const sections = [];
  let seq = 0;
  if (candidatesBundle.groupEvent.length > 0) {
    sections.push(
      `### 分组一：SQLite 按 event_date=${date} 跨日召回的新闻/专电（${candidatesBundle.groupEvent.length} 条）`,
      ...candidatesBundle.groupEvent.map((art) => formatArchiveCandidateLine(art, seq++))
    );
  }
  if (candidatesBundle.groupClue.length > 0) {
    sections.push(
      `### 分组二：历史线索关键词跨库 FTS 反查命中（${candidatesBundle.groupClue.length} 条，请核实是否确发生于 ${date}）`,
      ...candidatesBundle.groupClue.map((art) =>
        formatArchiveCandidateLine(art, seq++, candidatesBundle.clueHitReasons.get(art.article_id) || '线索命中')
      )
    );
  }
  if (candidatesBundle.groupPublished.length > 0) {
    sections.push(
      `### 分组三：${date} 当日报纸刊登的商业/民生/广告/行情及待核实条目（${candidatesBundle.groupPublished.length} 条）`,
      ...candidatesBundle.groupPublished.map((art) => formatArchiveCandidateLine(art, seq++))
    );
  }

  const userParts = [
    `目标归档日期（事件发生日期）：${date}${minguoLabel}`,
    `候选池覆盖见报日：${coveredDatesDesc}`,
  ];
  if (recentLedgerText) {
    userParts.push('', recentLedgerText);
  }
  userParts.push(
    '',
    '【当日历史事件线索】',
    eventsText,
    '',
    '【SQLite 结构化报纸候选库】',
    sections.join('\n\n'),
    '',
    '严格输出如下 JSON 对象：',
    '{',
    '  "matched": [',
    '    {',
    '      "knowledge_id": "k_01",',
    '      "event_key": "简短规范标识",',
    `      "event_date": "${date}",`,
    '      "event_date_precision": "exact|inferred|published",',
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际",',
    '      "importance": 5,',
    '      "importance_reason": "15~35字说明（注明发生日依据）",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足具体数字与明确日期，严禁出现某报报道字样",',
    `      "sources": [{"article_id": "1926-12-16_大公报_第2版_a001", "paper_date": "${date}", "paper_name": "大公报", "edition": "第2版"}]`,
    '    }',
    '  ],',
    '  "unmatched_reevaluated": [',
    '    {',
    '      "knowledge_id": "k_02",',
    '      "title": "未命中线索标题",',
    '      "reevaluated_importance": 4,',
    '      "still_important": true,',
    '      "reason": "20~45字重估说明",',
    '      "fallback_papers": ["民国日报", "顺天时报"]',
    '    }',
    '  ],',
    '  "supplemental_paper_items": [',
    '    {',
    '      "event_key": "简短规范标识",',
    `      "event_date": "${date}",`,
    '      "event_date_precision": "exact|inferred|published",',
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际",',
    '      "importance": 4,',
    '      "importance_reason": "15~35字说明",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足具体数字，严禁出现某报报道字样",',
    `      "sources": [{"article_id": "1926-12-16_申报_第3版_a001", "paper_date": "${date}", "paper_name": "申报", "edition": "第3版"}]`,
    '    }',
    '  ],',
    '  "skipped_duplicates": [',
    '    {',
    '      "title": "被跳过的新闻或广告标题",',
    '      "duplicate_of_date": "YYYY-MM-DD",',
    '      "duplicate_of_title": "账本中已收录的对应标题",',
    '      "reason": "一句话说明为何属于重复报道或非当日发生"',
    '    }',
    '  ]',
    '}'
  );

  return { systemPrompt, userPrompt: userParts.join('\n') };
}

/**
 * 基于 SQLite 结构化史料库（替代多日全文直塞）完成当日历史事件核验、跨报合并与语义去重。
 */
export async function matchKnowledgeWithArchiveCandidates(
  date,
  minguoDate,
  knowledgeEvents,
  candidatesBundle,
  windowPages,
  options = {}
) {
  const validPagesFromCandidates = candidatesBundle.allCandidates.map((a) => ({
    paper_date: a.paper_date,
    paper_name: a.paper_name,
    edition: a.edition,
  }));
  const validIndex = buildValidPageIndex([...(windowPages || []), ...validPagesFromCandidates], date);
  const recentLedgerText = String(options.recentLedgerText || '').trim();

  const { systemPrompt, userPrompt } = buildArchiveMatchPrompt({
    date,
    minguoDate,
    candidatesBundle,
    knowledgeEvents,
    recentLedgerText,
  });

  const cfg = resolveLlmConfig();
  const preferredModel =
    String(options.model || process.env.ARCHIVE_MATCH_MODEL || process.env.LLM_TEXT_MODEL || '').trim() ||
    cfg.model;

  logger.info(
    `[知识核验·ArchiveDB] 正在基于 SQLite 召回的 ${candidatesBundle.allCandidates.length} 条结构化候选（发生日命中 ${candidatesBundle.groupEvent.length} + 线索反查 ${candidatesBundle.groupClue.length} + 当日商情民生 ${candidatesBundle.groupPublished.length}，跨见报日：${candidatesBundle.paperDates.join('、')}）与 ${knowledgeEvents.length} 条历史线索交叉核验（模型：${preferredModel}）...`
  );

  const { text, model, provider } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.12,
    model: preferredModel,
    label: `知识与结构化史料库核验 [${date}]`,
    timeoutMs: Math.max(180_000, Number(process.env.ARCHIVE_MATCH_TIMEOUT_MS) || 300_000),
  });

  const parsed = parseJsonObjectOrArray(text, '知识与结构化史料库核验');
  const codeDropped = [];
  const matched = sanitizeMatchedItems(
    parsed?.matched,
    validIndex,
    date,
    'knowledge_matched',
    codeDropped,
    candidatesBundle.candidateMap
  );
  const supplementalItems = sanitizeMatchedItems(
    parsed?.supplemental_paper_items,
    validIndex,
    date,
    'newspaper_supplement',
    codeDropped,
    candidatesBundle.candidateMap
  );
  const llmSkipped = sanitizeSkippedDuplicates(parsed?.skipped_duplicates);

  if (codeDropped.length > 0) {
    logger.info(
      `[日期硬校验] ${date} 代码层拦截 ${codeDropped.length} 条错日/跨日广告条目：${codeDropped
        .map((d) => `「${d.title}」(${d.reason})`)
        .join('；')}`
    );
  }

  return {
    matched,
    unmatchedReevaluated: sanitizeUnmatchedReevaluated(parsed?.unmatched_reevaluated),
    supplementalItems,
    skippedDuplicates: [...llmSkipped, ...codeDropped],
    model,
    provider,
  };
}

function buildFallbackMatchPrompt({ date, minguoDate, unmatchedEvents, fallbackPages }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const sourceText = formatMultiDayTranscript(fallbackPages, date);
  const systemPrompt = [
    '你是一位严谨的民国历史报刊核查专家。',
    `请在补充抓取得来的其他数据源报纸转录文字中，核查之前未能命中的确发生于 ${date} 的重要历史事件是否见于这些补充报纸。`,
    `仅当转录文字中明确载有该事件事实且确发生于 ${date} 当天时才输出到 matched，summary 遵循《新闻联播》正式新闻体（直接以当事方为主语陈述事实，不写“某报报道”），sources 必须严格填写输入中的 paper_date、paper_name 与 edition。`,
    '严格输出合法 JSON 对象：{"matched": [...]}。',
  ].join('\n');

  const eventsText = unmatchedEvents
    .map((ev) => `- ${ev.knowledge_id || ev.id} ${ev.title}（重估说明：${ev.reason || ev.summary || ''}）`)
    .join('\n');

  const userPrompt = [
    `目标事件发生日期：${date}${minguoLabel}`,
    '',
    '【待补充核查的重要历史线索】',
    eventsText,
    '',
    '【补充报纸转录文字】',
    sourceText,
    '',
    `输出 JSON：{"matched":[{"knowledge_id":"k_02","event_key":"...","event_date":"${date}","event_date_precision":"exact","title":"...","category":"...","importance":4,"importance_reason":"...","summary":"...","sources":[{"paper_date":"${date}","paper_name":"民国日报","edition":"第2版"}]}]}`,
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function matchUnmatchedWithFallbackPages(date, minguoDate, unmatchedEvents, fallbackPages) {
  if (!unmatchedEvents.length || !fallbackPages.length) return [];
  const validIndex = buildValidPageIndex(fallbackPages, date);
  const { systemPrompt, userPrompt } = buildFallbackMatchPrompt({
    date,
    minguoDate,
    unmatchedEvents,
    fallbackPages,
  });

  const cfg = resolveLlmConfig();
  const preferredModel = resolveReasoningModel(cfg);

  const { text } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.12,
    model: preferredModel,
    label: `补充数据源核查 [${date}]`,
  });

  const parsed = parseJsonObjectOrArray(text, '补充数据源核查');
  return sanitizeMatchedItems(parsed?.matched, validIndex, date, 'knowledge_fallback');
}

function findCodeSafetyDuplicate(item, ledger, targetDate) {
  const recentItems = Array.isArray(ledger?.recentItems) ? ledger.recentItems : [];
  const consumed = Array.isArray(ledger?.consumedTargetDateItems) ? ledger.consumedTargetDateItems : [];
  const itemKey = normalizeEventKey(item?.event_key);
  const title = String(item?.title || '').trim();
  const full = `${title}${String(item?.summary || '').trim()}`;

  // 1. 优先拦截已被前几天按发生日提前消费的 targetDate 报面事件
  for (const prev of consumed) {
    if (itemKey && prev.event_key && itemKey === prev.event_key) {
      return {
        date: prev.date,
        title: prev.title,
        similarity: 1,
        reason: '已被前日提前归档消费（同 event_key）',
      };
    }
    const tSim = bigramJaccard(title, prev.title);
    const sSim = bigramJaccard(full, `${prev.title}${prev.summary}`);
    if (tSim >= 0.28 || sSim >= 0.26) {
      return {
        date: prev.date,
        title: prev.title,
        similarity: Number(Math.max(tSim, sSim).toFixed(2)),
        reason: `已被 ${prev.date} 提前消费 ${targetDate} 报面`,
      };
    }
  }

  // 2. 近 14 天高置信度安全网（LLM 已执行语义去重，代码层仅硬拦同 event_key 或极高字面照抄，避免因主语相同误杀重大新里程碑）
  for (const prev of recentItems) {
    if (itemKey && prev.event_key && itemKey === prev.event_key) {
      return {
        date: prev.date,
        title: prev.title,
        similarity: 1,
        reason: '近14日同 event_key',
      };
    }
    const tSim = bigramJaccard(title, prev.title);
    const sSim = bigramJaccard(full, `${prev.title}${prev.summary}`);
    if (tSim >= 0.65 || sSim >= 0.55) {
      return {
        date: prev.date,
        title: prev.title,
        similarity: Number(Math.max(tSim, sSim).toFixed(2)),
        reason: '近14日极高字面重复安全网拦截',
      };
    }
  }
  return null;
}

function mergeAndSelectKnowledgeItems(matchedItems, supplementalItems, ledger, targetDate) {
  const merged = [];
  const seenKnowledgeIds = new Set();
  const seenEventKeys = new Set();
  const seenTitles = new Set();

  const sortedMatched = [...matchedItems].sort(
    (a, b) => b.importance - a.importance || b.sources.length - a.sources.length
  );
  for (const item of sortedMatched) {
    const tKey = normalizeTitleKey(item.title);
    if (item.knowledge_id && seenKnowledgeIds.has(item.knowledge_id)) continue;
    if (item.event_key && seenEventKeys.has(item.event_key)) continue;
    if (tKey && seenTitles.has(tKey)) continue;
    if (item.knowledge_id) seenKnowledgeIds.add(item.knowledge_id);
    if (item.event_key) seenEventKeys.add(item.event_key);
    if (tKey) seenTitles.add(tKey);
    merged.push(item);
  }

  const sortedSupp = [...supplementalItems].sort(
    (a, b) => b.importance - a.importance || b.sources.length - a.sources.length
  );
  for (const item of sortedSupp) {
    const tKey = normalizeTitleKey(item.title);
    if (item.event_key && seenEventKeys.has(item.event_key)) continue;
    if (tKey && seenTitles.has(tKey)) continue;
    if (item.event_key) seenEventKeys.add(item.event_key);
    if (tKey) seenTitles.add(tKey);
    merged.push(item);
  }

  if (merged.length === 0) {
    throw new Error('未能从多日报纸与知识核验中生成任何有效新闻条目。');
  }

  const withIds = merged.map((item, idx) => {
    const dup = findCodeSafetyDuplicate(item, ledger, targetDate);
    return {
      id: `item_${String(idx + 1).padStart(2, '0')}`,
      order: idx,
      selected: false,
      ...(dup ? { cross_day_duplicate: true, duplicate_of: dup } : {}),
      ...item,
    };
  });

  const maxSelect = Math.min(6, withIds.length);
  const selectedIds = new Set();
  const lifeCats = new Set(['金融商业', '社会民生', '广告物价']);
  // 民生/商业/广告类至少占 40%（6 条保 3 条、5 条保 2 条），先预留名额再补政军
  const lifeTarget = Math.max(2, Math.ceil(maxSelect * 0.4));
  const isFresh = (it) => !it.cross_day_duplicate;

  // 1. 先选非跨天重复的民生/商业/广告条目（重要度 >=3 优先，不足再用 >=2），最多 lifeTarget 条
  for (const it of withIds) {
    if (selectedIds.size >= lifeTarget) break;
    if (isFresh(it) && lifeCats.has(it.category) && it.importance >= 3) selectedIds.add(it.id);
  }
  for (const it of withIds) {
    if (selectedIds.size >= lifeTarget) break;
    if (isFresh(it) && lifeCats.has(it.category) && it.importance >= 2 && !selectedIds.has(it.id)) {
      selectedIds.add(it.id);
    }
  }

  // 2. 再用非跨天重复、知识命中且重要度 >=4 的政军/外交/国际条目补齐
  for (const it of withIds) {
    if (selectedIds.size >= maxSelect) break;
    if (
      isFresh(it) &&
      (it.origin === 'knowledge_matched' || it.origin === 'knowledge_fallback') &&
      it.importance >= 4 &&
      !lifeCats.has(it.category) &&
      !selectedIds.has(it.id)
    ) {
      selectedIds.add(it.id);
    }
  }

  // 3. 其余非跨天重复的高分条目按序补齐（不超出民生目标份额）
  for (const it of withIds) {
    if (selectedIds.size >= maxSelect) break;
    if (isFresh(it) && !lifeCats.has(it.category) && it.importance >= 3 && !selectedIds.has(it.id)) {
      selectedIds.add(it.id);
    }
  }

  // 4. 若非重复条目仍不足 5 条，先用非重复其余条目补齐，最后才允许跨天重复条目兜底
  for (const it of withIds) {
    if (selectedIds.size >= Math.min(5, withIds.length)) break;
    if (isFresh(it) && !selectedIds.has(it.id)) selectedIds.add(it.id);
  }
  for (const it of withIds) {
    if (selectedIds.size >= Math.min(5, withIds.length)) break;
    if (!selectedIds.has(it.id)) selectedIds.add(it.id);
  }

  const skippedDups = withIds.filter((it) => it.cross_day_duplicate && !selectedIds.has(it.id));
  if (skippedDups.length > 0) {
    logger.info(
      `[跨天去重安全网] 已避开 ${skippedDups.length} 条重复事件：${skippedDups
        .map((d) => `「${d.title}」(同 ${d.duplicate_of?.date}「${d.duplicate_of?.title}」· ${d.duplicate_of?.reason || ''})`)
        .join('；')}`
    );
  }

  return withIds.map((it) => ({
    ...it,
    selected: selectedIds.has(it.id),
  }));
}

function pickFallbackPapers(unmatchedList, alreadyScrapedPapers) {
  const candidates = [];
  for (const ev of unmatchedList) {
    for (const p of ev.fallback_papers || []) {
      if (FALLBACK_PAPER_POOL.includes(p) && !alreadyScrapedPapers.has(p) && !candidates.includes(p)) {
        candidates.push(p);
      }
    }
  }
  if (candidates.length === 0) {
    for (const p of DEFAULT_FALLBACK_PAPERS) {
      if (!alreadyScrapedPapers.has(p) && !candidates.includes(p)) {
        candidates.push(p);
      }
    }
  }
  return candidates.slice(0, 2);
}

/**
 * 知识为基点的完整新闻抽取与核验流水线（v3：按事件发生日归档 + T~T+2 多日采编窗口 + 14 天跨日语义去重）：
 * 近14日事件账本 -> 当日发生历史知识线索 -> T~T+2 多日报纸核验与语义去重 -> 未命中条目重估与补充报纸核查 -> 合并输出新闻条目
 */
export async function runKnowledgeAnchoredExtraction(date, options = {}) {
  const startMs = Date.now();
  const promptConfig = await loadDigestPromptConfig();
  const maxImages = Math.max(
    1,
    Math.min(16, Number(options.maxImages ?? promptConfig.defaultMaxImages) || 8)
  );
  const lookaheadDays = getEventLookaheadDays(options.lookaheadDays);
  const outputDir = getOutputDir();

  // 0. 加载近 14 日事件账本（含已被前几天提前消费的当日报面事件）
  const ledger = await loadRecentEventLedger(date, outputDir, LEDGER_LOOKBACK_DAYS);
  const recentLedgerText = formatEventLedgerForPrompt(ledger, date, 60);

  // 1. 收集 T ~ T+lookaheadDays 多日窗口报纸并确保 OCR 缓存
  const windowRes = await collectLookaheadWindowPages(date, {
    maxImages,
    forceOcr: Boolean(options.forceOcr),
    lookaheadDays,
  });
  const meta = windowRes.targetMeta;
  const minguoDate = meta?.minguo_date || toMinguoDate(date);

  // 1.5 默认将窗口内已转录版面完成全量单版结构化编目并入 SQLite 索引（已有缓存自动秒过）
  const useArchiveDb = options.useArchiveDb !== false && isArchiveDbEnabled();
  if (useArchiveDb) {
    const pagesByDate = new Map();
    for (const p of windowRes.windowPages) {
      const pDate = normalizeIsoDate(p.paper_date) || date;
      if (!pagesByDate.has(pDate)) pagesByDate.set(pDate, []);
      pagesByDate.get(pDate).push(p);
    }
    for (const [pDate, pList] of pagesByDate.entries()) {
      try {
        await catalogDatePages(pDate, {
          pages: pList,
          force: Boolean(options.forceCatalog),
          minguoDate: pDate === date ? minguoDate : toMinguoDate(pDate),
        });
      } catch (err) {
        logger.warn(`[全量编目] ${pDate} 入库失败，后续自动降级全文核验：${err.message}`);
      }
    }
  }

  // 2. 提取真实发生于 date 当天的历史知识线索（注入近 14 日账本防重复；已有 v3 缓存时除非显式 forceKnowledge 否则直接复用）
  const knowledgeRes = await extractHistoricalKnowledgeEvents(date, {
    minguoDate,
    lookaheadDays,
    recentLedgerText,
    force: Boolean(options.forceKnowledge),
  });

  // 3. 优先从 SQLite 结构化史料库按 event_date（支持 T~T+10 跨日滞后电讯）召回并核验；无库数据时降级多日全文
  let matchRes = null;
  let usedArchivePipeline = false;
  let archiveCandidatesBundle = null;

  if (useArchiveDb) {
    archiveCandidatesBundle = collectArchiveCandidatesForDate(date, knowledgeRes.knowledgeEvents, {
      maxLagDays: options.archiveMaxLagDays,
    });
    if (archiveCandidatesBundle.allCandidates.length >= 5) {
      matchRes = await matchKnowledgeWithArchiveCandidates(
        date,
        minguoDate,
        knowledgeRes.knowledgeEvents,
        archiveCandidatesBundle,
        windowRes.windowPages,
        { recentLedgerText }
      );
      usedArchivePipeline = true;
    } else {
      logger.warn(
        `[ArchiveDB] ${date} 召回候选不足（仅 ${archiveCandidatesBundle.allCandidates.length} 条），降级使用多日全文核验。`
      );
    }
  }

  if (!matchRes) {
    matchRes = await matchKnowledgeWithNewspapers(
      date,
      minguoDate,
      knowledgeRes.knowledgeEvents,
      windowRes.windowPages,
      { recentLedgerText }
    );
  }

  let allMatched = [...matchRes.matched];
  const unmatchedReevaluated = [...matchRes.unmatchedReevaluated];
  const fallbackPapersTried = [];

  // 4. 若仍有重估后确实重要且发生于当日的条目未命中，则在 T+1（优先，隔日见报率最高）与 T 抓取补充报纸交叉核验
  const stillImportant = unmatchedReevaluated.filter((e) => e.still_important);
  if (options.enableFallback !== false && stillImportant.length > 0) {
    const alreadyScraped = new Set(windowRes.windowPages.map((p) => p.paper_name).filter(Boolean));
    const fallbackTargets = pickFallbackPapers(stillImportant, alreadyScraped);
    const fallbackDates = lookaheadDays >= 1 ? [shiftIsoDate(date, 1), date].filter(Boolean) : [date];

    if (fallbackTargets.length > 0) {
      logger.info(
        `[补充数据源] ${date} 有 ${stillImportant.length} 条当日重大事件未在主报窗口命中，尝试检索补充报纸（${fallbackDates.join('、')} · ${fallbackTargets.join('、')}）...`
      );
      fallbackPapersTried.push(...fallbackTargets);

      const fallbackPages = [];
      for (const fbDate of fallbackDates) {
        try {
          await scrapeTimeline({
            targetDate: fbDate,
            targetPaper: fallbackTargets.join(','),
            editions: [2, 3],
            eventLabel: meta?.event || `补充数据源核查 (${date} -> ${fbDate})`,
            source: process.env.LIBRARY_SOURCE || 'auto',
            headless: true,
          });
        } catch (err) {
          logger.warn(`[补充数据源] ${fbDate} 抓取补充报纸时遇到异常（已跳过继续）：${err.message}`);
        }

        const fbMetaPath = path.join(outputDir, `${fbDate}_meta.json`);
        if (await fileExists(fbMetaPath)) {
          const fbMeta = await readJson(fbMetaPath);
          const refreshedPapers = Array.isArray(fbMeta.papers) ? fbMeta.papers : [];
          const fallbackCandidates = refreshedPapers.filter((p) => fallbackTargets.includes(p.paper_name));
          if (fallbackCandidates.length > 0) {
            const fbOcr = await ensureDateTranscript(fbDate, fallbackCandidates, {
              force: false,
              minguoDate: fbMeta.minguo_date || toMinguoDate(fbDate),
            });
            if (useArchiveDb && fbOcr.pages.length > 0) {
              try {
                await catalogDatePages(fbDate, {
                  pages: fbOcr.pages,
                  force: false,
                  minguoDate: fbMeta.minguo_date || toMinguoDate(fbDate),
                });
              } catch (err) {
                logger.warn(`[全量编目] 补充报 ${fbDate} 入库失败（忽略继续）：${err.message}`);
              }
            }
            for (const p of fbOcr.pages) {
              fallbackPages.push({ ...p, paper_date: fbDate });
            }
          }
        }
      }

      if (fallbackPages.length > 0) {
        try {
          const fallbackMatched = await matchUnmatchedWithFallbackPages(
            date,
            minguoDate,
            stillImportant,
            fallbackPages
          );
          if (fallbackMatched.length > 0) {
            logger.success(
              `[补充数据源] ${date} 在补充报纸中成功补全 ${fallbackMatched.length} 条当日历史事件！`
            );
            allMatched = [...allMatched, ...fallbackMatched];
          }
        } catch (err) {
          logger.warn(`[补充数据源] ${date} 补充报纸比对失败：${err.message}`);
        }
      }
    }
  }

  const matchedKnowledgeIds = new Set(allMatched.map((m) => m.knowledge_id).filter(Boolean));
  const finalUnmatched = unmatchedReevaluated.map((ev) => ({
    ...ev,
    status: matchedKnowledgeIds.has(ev.knowledge_id)
      ? 'matched_in_fallback'
      : ev.still_important
        ? 'not_in_available_papers'
        : 'downgraded_or_not_day_news',
  }));

  // 5. 更新知识线索档案文件
  const cluesPath = getKnowledgeCluesPath(date);
  await writeJsonAtomic(cluesPath, {
    date,
    minguo_date: minguoDate,
    clues_version: 'v3',
    lookahead_days: lookaheadDays,
    window_dates: windowRes.windowDates,
    model: knowledgeRes.model,
    provider: knowledgeRes.provider,
    updated_at: new Date().toISOString(),
    knowledge_events: knowledgeRes.knowledgeEvents,
    matched_knowledge_ids: [...matchedKnowledgeIds],
    fallback_papers_tried: fallbackPapersTried,
    unmatched_reevaluated: finalUnmatched,
  });

  // 6. 合并、安全网去重并保存 output/<date>_新闻条目.json
  const finalItems = mergeAndSelectKnowledgeItems(
    allMatched,
    matchRes.supplementalItems,
    ledger,
    date
  );
  const latestTranscript = await loadDateTranscript(date);
  const itemsPath = getNewsItemsPath(date);
  const elapsedMs = Date.now() - startMs;

  const effectiveWindowDates = usedArchivePipeline
    ? [...new Set([...windowRes.windowDates, ...(archiveCandidatesBundle?.paperDates || [])])].sort()
    : windowRes.windowDates;

  await writeJsonAtomic(itemsPath, {
    date,
    minguo_date: minguoDate,
    pipeline_version: usedArchivePipeline ? 'knowledge-v4-archive' : 'knowledge-v3',
    indexing_mode: 'event_date',
    lookahead_days: lookaheadDays,
    window_dates: effectiveWindowDates,
    ...(usedArchivePipeline
      ? {
          archive_candidates_count: archiveCandidatesBundle?.allCandidates?.length || 0,
          archive_event_hits: archiveCandidatesBundle?.groupEvent?.length || 0,
          archive_max_lag_days: archiveCandidatesBundle?.maxLagDays || DEFAULT_ARCHIVE_MAX_LAG_DAYS,
        }
      : {}),
    transcript_updated_at: latestTranscript?.updated_at || null,
    knowledge_clues_path: cluesPath,
    model: matchRes.model,
    provider: matchRes.provider,
    updated_at: new Date().toISOString(),
    skipped_duplicates: matchRes.skippedDuplicates,
    items: finalItems,
  });

  const fallbackHits = allMatched.filter((m) => m.origin === 'knowledge_fallback').length;
  const crossDaySelected = finalItems
    .filter((it) => it.selected && (it.sources || []).some((s) => s.paper_date && s.paper_date !== date))
    .map((it) => `${it.title}(${(it.sources || []).map((s) => formatSourceCitation(s, date)).join('、')})`);

  logger.success(
    `[知识锚定拆条 ${usedArchivePipeline ? 'v4-archive' : 'v3'}] ${date} 完成（覆盖见报日：${effectiveWindowDates.join('、')}）：知识命中 ${allMatched.length} 条（含补充报 ${fallbackHits} 条）+ 补充 ${
      finalItems.length - allMatched.length
    } 条，共 ${finalItems.length} 条，去重跳过 ${matchRes.skippedDuplicates.length} 条（耗时 ${(elapsedMs / 1000).toFixed(1)}s）`
  );
  if (crossDaySelected.length > 0) {
    logger.info(`[跨日出处归档] ${date} 含 ${crossDaySelected.length} 条来自后续报纸的当日事件：${crossDaySelected.join('；')}`);
  }

  return {
    itemsPath,
    cluesPath,
    date,
    minguo_date: minguoDate,
    window_dates: effectiveWindowDates,
    items: finalItems,
    skipped_duplicates: matchRes.skippedDuplicates,
    model: matchRes.model,
    provider: matchRes.provider,
    elapsedMs,
    reusedCache: false,
    ocrStats: windowRes.targetOcrStats,
    knowledgeStats: {
      totalKnowledgeEvents: knowledgeRes.knowledgeEvents.length,
      matchedCount: allMatched.length,
      fallbackMatchedCount: fallbackHits,
      fallbackPapersTried,
      unmatchedCount: finalUnmatched.filter((u) => !matchedKnowledgeIds.has(u.knowledge_id)).length,
      skippedDuplicatesCount: matchRes.skippedDuplicates.length,
    },
  };
}
