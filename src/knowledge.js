import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { scrapeTimeline } from './scraper.js';
import {
  callReasoningLlm,
  ensureDateTranscript,
  formatTranscriptForDigest,
  getNewsItemsPath,
  getOutputDir,
  loadDateNewsItems,
  loadDateTranscript,
  loadDigestPromptConfig,
  normalizeNewsCategory,
  resolveLlmConfig,
  selectBalancedEditions,
} from './summarizer.js';
import {
  ensureDir,
  fileExists,
  logger,
  readJson,
  writeJsonAtomic,
} from './utils.js';

const FALLBACK_PAPER_POOL = ['民国日报', '时报', '顺天时报', '世界日报', '华北日报'];
const DEFAULT_FALLBACK_PAPERS = ['民国日报', '顺天时报'];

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

function buildKnowledgePrompt({ date, minguoDate }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const systemPrompt = [
    '你是一位精通中国近现代史、民国政治军事外交史及二十世纪世界史的历史学者。',
    '请以严谨的历史年表知识为起点，梳理某一天见诸报端的最重要历史事件线索，供后续在真实历史报纸影印转录文本中逐一核验。',
    '严格原则：',
    '1. 仅依据确凿历史事实，聚焦“在当天（含前1~2日因电讯/排版时差而在当天见报）发生并具有重大历史影响的中国国内政军外交经济事件与国际重大事件”。',
    '2. 严禁把不同月份或年份的事件错置到该日；若某事发生日期不确定，宁缺毋滥，不要硬凑。',
    '3. 每条给出可在民国报纸中检索的关键词（人名、地名、机构、电报/会议名称）以及最可能刊载的报刊推荐。',
    '4. 严格只输出合法 JSON 对象，不加额外 Markdown 说明。',
  ].join('\n');

  const userPrompt = [
    `请根据历史知识，列出 ${date}${minguoLabel} 当日报纸最值得核查的最重要 6~10 条历史事件线索（涵盖当日及前1~2日见报的中外重大政局、军事、外交、经济与社会事件）。`,
    '',
    '严格输出如下 JSON 结构：',
    '{',
    '  "knowledge_events": [',
    '    {',
    '      "id": "k_01",',
    '      "title": "10~26字简明事件标题",',
    '      "event_date": "YYYY-MM-DD",',
    '      "category": "时政|军事|外交|金融商业|社会民生|国际",',
    '      "initial_importance": 5,',
    '      "summary": "40~80字客观历史事实简述，直接写明何人何机构在何地做何事",',
    '      "search_keywords": ["关键词1", "关键词2", "关键词3"],',
    '      "recommended_papers": ["申报", "大公报", "益世报", "晨报", "民国日报", "顺天时报"]',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function sanitizeKnowledgeEvents(rawParsed) {
  const rawList = Array.isArray(rawParsed)
    ? rawParsed
    : Array.isArray(rawParsed?.knowledge_events)
      ? rawParsed.knowledge_events
      : Array.isArray(rawParsed?.events)
        ? rawParsed.events
        : [];

  return rawList
    .map((ev, idx) => {
      const title = String(ev?.title || '').trim();
      const summary = String(ev?.summary || '').trim();
      if (!title || !summary) return null;
      const imp = Math.max(1, Math.min(5, Math.round(Number(ev?.initial_importance || ev?.importance) || 4)));
      const keywords = Array.isArray(ev?.search_keywords)
        ? ev.search_keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 6)
        : [];
      const recPapers = Array.isArray(ev?.recommended_papers)
        ? ev.recommended_papers.map((p) => String(p || '').replace(/[《》\s]/g, '').trim()).filter(Boolean)
        : [];
      return {
        id: String(ev?.id || `k_${String(idx + 1).padStart(2, '0')}`).trim(),
        title,
        event_date: String(ev?.event_date || '').trim(),
        category: normalizeNewsCategory(ev?.category),
        initial_importance: imp,
        summary,
        search_keywords: keywords,
        recommended_papers: recPapers,
      };
    })
    .filter(Boolean);
}

/**
 * 第一步：从历史知识出发，获取某一天最重要的 6~10 条历史事件线索
 */
export async function extractHistoricalKnowledgeEvents(date, options = {}) {
  const minguoDate = String(options.minguoDate || '');
  const existing = await loadDateKnowledgeClues(date);
  if (!options.force && existing && existing.knowledge_events.length > 0) {
    logger.info(`[知识线索] 复用 ${date} 已缓存的历史知识线索（${existing.knowledge_events.length} 条）。`);
    return {
      cluesPath: existing.path,
      knowledgeEvents: existing.knowledge_events,
      model: existing.model || null,
      provider: existing.provider || null,
      reusedCache: true,
    };
  }

  const { systemPrompt, userPrompt } = buildKnowledgePrompt({ date, minguoDate });
  const cfg = resolveLlmConfig();
  const preferredModel =
    (process.env.KNOWLEDGE_MODEL || '').trim() ||
    (cfg.provider === 'openai' && /deepseek/i.test(cfg.baseUrl) ? 'deepseek-v4-pro' : '');

  logger.info(`[知识线索] 正在梳理 ${date} 历史上的今天最重要新闻事件线索...`);
  const { text, model, provider } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.2,
    model: preferredModel,
    label: `历史知识线索 [${date}]`,
  });

  const parsed = parseJsonObjectOrArray(text, '历史知识线索');
  const knowledgeEvents = sanitizeKnowledgeEvents(parsed);
  if (knowledgeEvents.length === 0) {
    throw new Error(`未能生成 ${date} 的有效历史知识线索。`);
  }

  const cluesPath = getKnowledgeCluesPath(date);
  await ensureDir(getOutputDir());
  await writeJsonAtomic(cluesPath, {
    date,
    minguo_date: minguoDate,
    model,
    provider,
    updated_at: new Date().toISOString(),
    knowledge_events: knowledgeEvents,
  });

  logger.success(`[知识线索] ${date} 已生成 ${knowledgeEvents.length} 条历史事件线索（模型：${model}）。`);
  return {
    cluesPath,
    knowledgeEvents,
    model,
    provider,
    reusedCache: false,
  };
}

function buildValidPageSet(pages) {
  const set = new Set();
  for (const p of pages) {
    if (!p?.paper_name) continue;
    set.add(`${p.paper_name}::${p.edition || '第1版'}`);
  }
  return set;
}

function sanitizeSourcesAgainstPages(rawSources, validPageSet) {
  const list = Array.isArray(rawSources) ? rawSources : [];
  const seen = new Set();
  const out = [];
  for (const src of list) {
    const paperName = String(src?.paper_name || src?.paperName || '').replace(/[《》\s]/g, '').trim();
    const edition = String(src?.edition || '第1版').trim() || '第1版';
    if (!paperName) continue;
    const key = `${paperName}::${edition}`;
    if (validPageSet.size > 0 && !validPageSet.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ paper_name: paperName, edition });
  }
  return out;
}

function sanitizeMatchedItems(rawList, validPageSet, defaultOrigin = 'knowledge_matched') {
  const list = Array.isArray(rawList) ? rawList : [];
  return list
    .map((item) => {
      const title = String(item?.title || '').trim();
      const summary = String(item?.summary || '').trim();
      const sources = sanitizeSourcesAgainstPages(item?.sources, validPageSet);
      if (!title || !summary || sources.length === 0) return null;
      return {
        knowledge_id: item?.knowledge_id ? String(item.knowledge_id).trim() : null,
        origin: defaultOrigin,
        title,
        category: normalizeNewsCategory(item?.category),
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

function buildMatchAndReevalPrompt({ date, minguoDate, knowledgeEvents, sourceText }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const systemPrompt = [
    '你是一位严谨的民国历史报刊主编与史料核查专家。',
    '你的任务是将【历史知识事件线索】逐条与【当日报纸实际转录文字】核对匹配，并对未命中的线索重新评估其对“当天见报新闻”的真实重要度，同时补充抽取当天报纸上的重要头条与典型社会经济条目。',
    '铁律：',
    '1. **严格实证匹配**：只有当报纸转录文字中明确出现了该事件的核心事实与人名/行动时，才可放入 `matched`；严禁牵强附会，更严禁杜撰报纸出处。`sources` 必须严格使用输入中实际出现的《报纸名》和第X版。',
    '2. **《新闻联播》正式新闻叙事**：无论是 `matched` 还是 `supplemental_paper_items`，`summary` 必须以事件当事方（人物、部队、政府机构、银行、商号）为主语，庄重、简练、客观地陈述“何人/何机构在何地发生了何事、结果如何”，写足关键数字（价格、期限、数量、折扣、地址）；**严禁**写“《XX报》报道/载/刊……”“内容涉及……”“……等事件”，不要把报纸名写入 `summary`（报纸出处只放在 `sources` 数组中）。',
    '3. **未命中线索重新评估（unmatched_reevaluated）**：对于未在当前报纸文字中找到的历史线索，重新评定 `reevaluated_importance`（1~5分）：',
    '   - 若该事件实际上发生在其他日期、属于次日/数日后才见报的滞后消息、或本身史料分量有限，应调低评分并设 `still_important: false`；',
    '   - 只有确属当天见报概率极高且具有全国重大影响（`reevaluated_importance >= 4`）时，才设 `still_important: true`，并在 `fallback_papers` 中推荐最可能刊载的其他民国报刊（从：民国日报、时报、顺天时报、世界日报、华北日报 中选择）。',
    '4. **补充当日报纸重要新闻（supplemental_paper_items）**：从当前报纸转录文字中再补充 8~12 条未在知识线索中提及、但确实显著刊载的条目；其中金融商业、社会民生、广告物价类合计不少于补充条目的 40%——报社广告版、本埠新闻、商情行情、银行/公司启事、学校招生、药房书局戏院广告要逐条补出，不得只补军政要闻。',
    '5. **严格输出合法 JSON 对象**，不要附带任何 Markdown 说明文字。',
  ].join('\n');

  const eventsText = knowledgeEvents
    .map(
      (ev) =>
        `- ${ev.id} [${ev.category} | 初始重要度 ${ev.initial_importance}/5 | 事件日期 ${ev.event_date || date}] ${ev.title}\n  简介：${ev.summary}\n  关键词：${(ev.search_keywords || []).join('、')}`
    )
    .join('\n');

  const userPrompt = [
    `请对照以下 ${date}${minguoLabel} 的【历史知识事件线索】与【当日报纸实际转录文字】，输出核验与拆条 JSON：`,
    '',
    '【历史知识事件线索】',
    eventsText,
    '',
    '【当日报纸实际转录文字】',
    sourceText,
    '',
    '严格输出如下 JSON 对象：',
    '{',
    '  "matched": [',
    '    {',
    '      "knowledge_id": "k_01",',
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际（银行/公司/股债/行情=金融商业；商会/工会/学校/社团/慈善/市政=社会民生；商品定价/折扣/医药/书业/影戏=广告物价；补充条目判据相同）",',
    '      "importance": 5,',
    '      "importance_reason": "15~35字说明",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足价格/期限/数量等具体数字，严禁出现某报报道字样",',
    '      "sources": [{"paper_name": "申报", "edition": "第3版"}]',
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
    '      "title": "10~26字客观新闻标题",',
    '      "category": "时政|军事|外交|金融商业|社会民生|广告物价|国际（银行/公司/股债/行情=金融商业；商会/工会/学校/社团/慈善/市政=社会民生；商品定价/折扣/医药/书业/影戏=广告物价；补充条目判据相同）",',
    '      "importance": 4,',
    '      "importance_reason": "15~35字说明",',
    '      "summary": "50~120字新闻联播正式新闻体事实陈述，写足价格/期限/数量等具体数字，严禁出现某报报道字样",',
    '      "sources": [{"paper_name": "大公报", "edition": "第2版"}]',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

/**
 * 第二步：将历史知识线索与报纸转录文字比对匹配，重估未命中条目的重要度，并抽取补充报面条目
 */
export async function matchKnowledgeWithNewspapers(date, minguoDate, knowledgeEvents, pages, options = {}) {
  const sourceText = formatTranscriptForDigest(pages, date);
  const validPageSet = buildValidPageSet(pages);
  const { systemPrompt, userPrompt } = buildMatchAndReevalPrompt({
    date,
    minguoDate,
    knowledgeEvents,
    sourceText,
  });

  const cfg = resolveLlmConfig();
  const preferredModel =
    (process.env.KNOWLEDGE_MODEL || process.env.LLM_TEXT_MODEL || '').trim() ||
    (cfg.provider === 'openai' && /deepseek/i.test(cfg.baseUrl) ? 'deepseek-v4-pro' : '');

  logger.info(
    `[知识核验] 正在将 ${knowledgeEvents.length} 条历史线索与 ${pages.length} 版报纸转录文本比对核查...`
  );
  const { text, model, provider } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.15,
    model: preferredModel,
    label: `知识与报纸比对 [${date}]`,
  });

  const parsed = parseJsonObjectOrArray(text, '知识与报纸比对');
  return {
    matched: sanitizeMatchedItems(parsed?.matched, validPageSet, 'knowledge_matched'),
    unmatchedReevaluated: sanitizeUnmatchedReevaluated(parsed?.unmatched_reevaluated),
    supplementalItems: sanitizeMatchedItems(parsed?.supplemental_paper_items, validPageSet, 'newspaper_supplement'),
    model,
    provider,
  };
}

function buildFallbackMatchPrompt({ date, minguoDate, unmatchedEvents, fallbackPages }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const sourceText = formatTranscriptForDigest(fallbackPages, date);
  const systemPrompt = [
    '你是一位严谨的民国历史报刊核查专家。',
    '请在补充抓取得来的其他数据源报纸转录文字中，核查之前未能命中的重要历史事件是否见于这些补充报纸。',
    '仅当转录文字中明确载有该事件事实时才输出到 matched，summary 遵循《新闻联播》正式新闻体（直接以当事方为主语陈述事实，不写“某报报道”），sources 必须严格匹配输入里的《报纸名》与版次。',
    '严格输出合法 JSON 对象：{"matched": [...]}。',
  ].join('\n');

  const eventsText = unmatchedEvents
    .map((ev) => `- ${ev.knowledge_id || ev.id} ${ev.title}（重估说明：${ev.reason || ev.summary || ''}）`)
    .join('\n');

  const userPrompt = [
    `日期：${date}${minguoLabel}`,
    '',
    '【待补充核查的重要历史线索】',
    eventsText,
    '',
    '【补充报纸转录文字】',
    sourceText,
    '',
    '输出 JSON：{"matched":[{"knowledge_id":"k_02","title":"...","category":"...","importance":4,"importance_reason":"...","summary":"...","sources":[{"paper_name":"民国日报","edition":"第2版"}]}]}',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function matchUnmatchedWithFallbackPages(date, minguoDate, unmatchedEvents, fallbackPages) {
  if (!unmatchedEvents.length || !fallbackPages.length) return [];
  const validPageSet = buildValidPageSet(fallbackPages);
  const { systemPrompt, userPrompt } = buildFallbackMatchPrompt({
    date,
    minguoDate,
    unmatchedEvents,
    fallbackPages,
  });

  const cfg = resolveLlmConfig();
  const preferredModel =
    (process.env.KNOWLEDGE_MODEL || process.env.LLM_TEXT_MODEL || '').trim() ||
    (cfg.provider === 'openai' && /deepseek/i.test(cfg.baseUrl) ? 'deepseek-v4-pro' : '');

  const { text } = await callReasoningLlm({
    systemPrompt,
    userPrompt,
    temperature: 0.15,
    model: preferredModel,
    label: `补充数据源核查 [${date}]`,
  });

  const parsed = parseJsonObjectOrArray(text, '补充数据源核查');
  return sanitizeMatchedItems(parsed?.matched, validPageSet, 'knowledge_fallback');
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

async function loadRecentSelectedItems(targetDate, outputDir, lookbackDays = 5) {
  if (!(await fileExists(outputDir))) return [];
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

  const recent = [];
  for (const prevDate of prevDates) {
    const data = await readJson(path.join(outputDir, `${prevDate}_新闻条目.json`)).catch(() => null);
    const list = Array.isArray(data?.items) ? data.items : [];
    for (const it of list) {
      if (!it?.selected) continue;
      recent.push({
        date: prevDate,
        title: String(it.title || '').trim(),
        summary: String(it.summary || '').trim(),
      });
    }
  }
  return recent;
}

function findCrossDayDuplicate(item, recentItems = []) {
  const title = String(item?.title || '').trim();
  const full = `${title}${String(item?.summary || '').trim()}`;
  for (const prev of recentItems) {
    const tSim = bigramJaccard(title, prev.title);
    const sSim = bigramJaccard(full, `${prev.title}${prev.summary}`);
    if (tSim >= 0.36 || sSim >= 0.32) {
      return {
        date: prev.date,
        title: prev.title,
        similarity: Number(Math.max(tSim, sSim).toFixed(2)),
      };
    }
  }
  return null;
}

function mergeAndSelectKnowledgeItems(matchedItems, supplementalItems, recentSelectedItems = []) {
  const merged = [];
  const seenKnowledgeIds = new Set();
  const seenTitles = new Set();

  const sortedMatched = [...matchedItems].sort(
    (a, b) => b.importance - a.importance || b.sources.length - a.sources.length
  );
  for (const item of sortedMatched) {
    const tKey = normalizeTitleKey(item.title);
    if (item.knowledge_id && seenKnowledgeIds.has(item.knowledge_id)) continue;
    if (tKey && seenTitles.has(tKey)) continue;
    if (item.knowledge_id) seenKnowledgeIds.add(item.knowledge_id);
    if (tKey) seenTitles.add(tKey);
    merged.push(item);
  }

  const sortedSupp = [...supplementalItems].sort(
    (a, b) => b.importance - a.importance || b.sources.length - a.sources.length
  );
  for (const item of sortedSupp) {
    const tKey = normalizeTitleKey(item.title);
    if (tKey && seenTitles.has(tKey)) continue;
    if (tKey) seenTitles.add(tKey);
    merged.push(item);
  }

  if (merged.length === 0) {
    throw new Error('未能从报纸与知识核验中生成任何有效新闻条目。');
  }

  const withIds = merged.map((item, idx) => {
    const dup = findCrossDayDuplicate(item, recentSelectedItems);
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

  // 2. 再用非跨天重复、知识命中且重要度 >=4 的政军/外交条目补齐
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

  // 3. 其余非跨天重复的高分条目按序补齐（不再扩充民生类，避免超出目标份额）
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
      `[跨天去重] 已避开 ${skippedDups.length} 条近5日重复事件：${skippedDups
        .map((d) => `「${d.title}」(同 ${d.duplicate_of?.date}「${d.duplicate_of?.title}」)`)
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
 * 知识为基点的完整新闻抽取与核验流水线：
 * 历史知识线索 -> 当日核心报纸核验 -> 未命中条目重要度重估 -> 必要时抓取补充报纸交叉核查 -> 合并输出新闻条目
 */
export async function runKnowledgeAnchoredExtraction(date, options = {}) {
  const startMs = Date.now();
  const promptConfig = await loadDigestPromptConfig();
  const maxImages = Math.max(
    1,
    Math.min(16, Number(options.maxImages ?? promptConfig.defaultMaxImages) || 8)
  );
  const outputDir = getOutputDir();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  if (!(await fileExists(metaPath))) {
    throw new Error(`未找到 ${date} 的元数据文件（${metaPath}），请先抓取该日期报纸。`);
  }

  let meta = await readJson(metaPath);
  const minguoDate = meta.minguo_date || '';
  const allPapers = Array.isArray(meta.papers) ? meta.papers : [];
  const selectedCorePages = selectBalancedEditions(allPapers, maxImages);
  if (selectedCorePages.length === 0) {
    throw new Error(`${date} 尚无可用的已下载版面图片。`);
  }

  // 1. 确保核心报纸文字已 OCR 缓存
  const ocrResult = await ensureDateTranscript(date, selectedCorePages, {
    force: Boolean(options.forceOcr),
    minguoDate,
  });

  // 2. 提取当日历史知识线索
  const knowledgeRes = await extractHistoricalKnowledgeEvents(date, {
    minguoDate,
    force: Boolean(options.forceKnowledge || options.force),
  });

  // 3. 在核心报纸文字中匹配核验并重估未命中条目
  const matchRes = await matchKnowledgeWithNewspapers(
    date,
    minguoDate,
    knowledgeRes.knowledgeEvents,
    ocrResult.pages
  );

  let allMatched = [...matchRes.matched];
  let unmatchedReevaluated = [...matchRes.unmatchedReevaluated];
  const fallbackPapersTried = [];

  // 4. 若仍有重估后确实重要的条目未命中，则尝试抓取补充数据源报纸
  const stillImportant = unmatchedReevaluated.filter((e) => e.still_important);
  if (options.enableFallback !== false && stillImportant.length > 0) {
    const alreadyScraped = new Set(allPapers.map((p) => p.paper_name).filter(Boolean));
    const fallbackTargets = pickFallbackPapers(stillImportant, alreadyScraped);

    if (fallbackTargets.length > 0) {
      logger.info(
        `[补充数据源] ${date} 有 ${stillImportant.length} 条重要历史事件未在主报命中，尝试检索补充报纸：${fallbackTargets.join('、')}...`
      );
      fallbackPapersTried.push(...fallbackTargets);
      try {
        await scrapeTimeline({
          targetDate: date,
          targetPaper: fallbackTargets.join(','),
          editions: [2, 3],
          eventLabel: meta.event || `补充数据源核查 (${date})`,
          source: process.env.LIBRARY_SOURCE || 'auto',
          headless: true,
        });
      } catch (err) {
        logger.warn(`[补充数据源] ${date} 抓取补充报纸时遇到异常（已跳过继续）：${err.message}`);
      }

      if (await fileExists(metaPath)) {
        meta = await readJson(metaPath);
        const refreshedPapers = Array.isArray(meta.papers) ? meta.papers : [];
        const fallbackCandidates = refreshedPapers.filter((p) => fallbackTargets.includes(p.paper_name));
        if (fallbackCandidates.length > 0) {
          const fallbackOcr = await ensureDateTranscript(date, fallbackCandidates, {
            force: Boolean(options.forceOcr),
            minguoDate,
          });
          if (fallbackOcr.pages.length > 0) {
            try {
              const fallbackMatched = await matchUnmatchedWithFallbackPages(
                date,
                minguoDate,
                stillImportant,
                fallbackOcr.pages
              );
              if (fallbackMatched.length > 0) {
                logger.success(
                  `[补充数据源] ${date} 在补充报纸中成功补全 ${fallbackMatched.length} 条历史事件！`
                );
                allMatched = [...allMatched, ...fallbackMatched];
              }
            } catch (err) {
              logger.warn(`[补充数据源] ${date} 补充报纸比对失败：${err.message}`);
            }
          }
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
    model: knowledgeRes.model,
    provider: knowledgeRes.provider,
    updated_at: new Date().toISOString(),
    knowledge_events: knowledgeRes.knowledgeEvents,
    matched_knowledge_ids: [...matchedKnowledgeIds],
    fallback_papers_tried: fallbackPapersTried,
    unmatched_reevaluated: finalUnmatched,
  });

  // 6. 合并、跨天去重并保存 output/<date>_新闻条目.json
  const recentSelectedItems = await loadRecentSelectedItems(date, outputDir, 5);
  const finalItems = mergeAndSelectKnowledgeItems(
    allMatched,
    matchRes.supplementalItems,
    recentSelectedItems
  );
  const latestTranscript = await loadDateTranscript(date);
  const itemsPath = getNewsItemsPath(date);
  const elapsedMs = Date.now() - startMs;

  await writeJsonAtomic(itemsPath, {
    date,
    minguo_date: minguoDate,
    pipeline_version: 'knowledge-v2',
    transcript_updated_at: latestTranscript?.updated_at || null,
    knowledge_clues_path: cluesPath,
    model: matchRes.model,
    provider: matchRes.provider,
    updated_at: new Date().toISOString(),
    items: finalItems,
  });

  const fallbackHits = allMatched.filter((m) => m.origin === 'knowledge_fallback').length;
  logger.success(
    `[知识锚定拆条] ${date} 完成：知识命中 ${allMatched.length} 条（含补充报 ${fallbackHits} 条）+ 报面补充 ${
      finalItems.length - allMatched.length
    } 条，共 ${finalItems.length} 条（耗时 ${(elapsedMs / 1000).toFixed(1)}s）`
  );

  return {
    itemsPath,
    cluesPath,
    date,
    minguo_date: minguoDate,
    items: finalItems,
    model: matchRes.model,
    provider: matchRes.provider,
    elapsedMs,
    reusedCache: false,
    ocrStats: ocrResult.ocrStats,
    knowledgeStats: {
      totalKnowledgeEvents: knowledgeRes.knowledgeEvents.length,
      matchedCount: allMatched.length,
      fallbackMatchedCount: fallbackHits,
      fallbackPapersTried,
      unmatchedCount: finalUnmatched.filter((u) => !matchedKnowledgeIds.has(u.knowledge_id)).length,
    },
  };
}
