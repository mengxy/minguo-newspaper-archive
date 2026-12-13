import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import {
  applyClipAdjustments,
  buildContextRegion,
  computeCenteredCoverageBox,
  cropNewsClip,
  ensureGridOverlayImages,
  getImageDimensions,
  mapFullToLocal,
  mapLocalToFull,
  normalizeBox2d,
  refineVerticalNewsBox,
  renderRegionOverlay,
} from './clipper.js';
import { ensureEnhancedScan } from './image-enhance.js';
import { buildXhsCoverPrompt, extractCoverKeywords } from './cover-prompt.js';
import { runKnowledgeAnchoredExtraction } from './knowledge.js';
import { proofreadDigest } from './proofreader.js';
import {
  detectImageFormat,
  ensureDir,
  fileExists,
  isDirectRun,
  logger,
  readJson,
  sanitizeFilename,
  tryImportOptional,
  withRetry,
  writeJsonAtomic,
} from './utils.js';

const coverGeneratorMod = await tryImportOptional('./cover-generator.js', import.meta.url);
const generateXhsCover = coverGeneratorMod?.generateXhsCover || null;

const execFileAsync = promisify(execFile);

export function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getVisionCacheDir() {
  return path.resolve(process.cwd(), process.env.LLM_VISION_CACHE_DIR || './public-cache/llm-1280');
}

/**
 * 将送入多模态大模型的扫描大图压缩至 1280px 清晰 JPEG（兼顾文字可辨性与接口响应速度）
 */
async function prepareImageForVision(imagePath, maxWidth = Number(process.env.LLM_IMAGE_WIDTH) || 1280) {
  const absPath = path.resolve(imagePath);
  const enhanced = await ensureEnhancedScan(absPath);
  const effectivePath = enhanced.path;
  const effectiveStat = await fs.stat(effectivePath);
  const rawBytes = effectiveStat.size;

  const readOriginal = async () => {
    const buf = await fs.readFile(effectivePath);
    const detected = detectImageFormat(buf);
    return {
      buffer: buf,
      mimeType: detected?.mimeType || 'image/jpeg',
      rawBytes,
      sentBytes: buf.length,
    };
  };

  if (rawBytes <= 550 * 1024 || maxWidth <= 0) {
    return readOriginal();
  }

  const cacheDir = getVisionCacheDir();
  await ensureDir(cacheDir);
  const stem = sanitizeFilename(path.basename(absPath, path.extname(absPath)));
  const cachedJpg = path.join(cacheDir, `${stem}_${maxWidth}.jpg`);

  if (await fileExists(cachedJpg)) {
    const cacheStat = await fs.stat(cachedJpg);
    if (cacheStat.size > 0 && cacheStat.mtimeMs >= enhanced.mtimeMs) {
      const buf = await fs.readFile(cachedJpg);
      return { buffer: buf, mimeType: 'image/jpeg', rawBytes, sentBytes: buf.length };
    }
  }

  try {
    await execFileAsync('sips', [
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '82',
      '--resampleWidth',
      String(maxWidth),
      effectivePath,
      '--out',
      cachedJpg,
    ]);
    const buf = await fs.readFile(cachedJpg);
    if (buf.length > 0 && buf.length < rawBytes) {
      return { buffer: buf, mimeType: 'image/jpeg', rawBytes, sentBytes: buf.length };
    }
  } catch {
    await fs.rm(cachedJpg, { force: true }).catch(() => {});
  }

  const cachedWebp = path.join(cacheDir, `${stem}_${maxWidth}.webp`);
  try {
    await execFileAsync('cwebp', [
      '-resize',
      String(maxWidth),
      '0',
      '-q',
      '82',
      '-mt',
      '-quiet',
      effectivePath,
      '-o',
      cachedWebp,
    ]);
    const buf = await fs.readFile(cachedWebp);
    if (buf.length > 0 && buf.length < rawBytes) {
      return { buffer: buf, mimeType: 'image/webp', rawBytes, sentBytes: buf.length };
    }
  } catch {
    await fs.rm(cachedWebp, { force: true }).catch(() => {});
  }

  return readOriginal();
}

/**
 * 从图片文件名或元数据中解析日期与报纸名称，用于规范输出 Markdown 路径
 */
function resolveBriefIdentity(imagePath, metaData = {}) {
  const baseName = path.basename(imagePath, path.extname(imagePath));
  const match = /^(\d{4}-\d{2}-\d{2})_(.+?)_第\d+版$/.exec(baseName);

  const date = metaData.date || match?.[1] || 'unknown-date';
  const paperName = metaData.paperName || metaData.paper_name || match?.[2] || baseName;
  const event = metaData.event || '历史新闻节点';
  const minguoDate = metaData.minguo_date || metaData.minguoDate || '';
  const sourceUrl = metaData.source_url || metaData.sourceUrl || '';

  return { date, paperName, event, minguoDate, sourceUrl };
}

/**
 * 构造针对民国竖排繁体老报纸头版的多模态提示词
 */
function buildPrompts({ date, minguoDate, paperName, event }) {
  const systemPrompt = [
    '你是一位精通中国近现代史、新闻史及民国时期繁体竖排文献的史料整理专家。',
    '请仔细辨识用户提供的民国历史报纸头版高清影印图像（注意：民国报刊常为繁体字、竖排右起左行、含文言或半白话电讯体，并可能带有广告与边栏）。',
    '你的任务是准确提取核心版面信息，并用简练、客观、准确的现代汉语输出一份《当日历史新闻速览》Markdown 文档。',
  ].join('\n');

  const userPrompt = [
    `请分析这份历史报纸头版影印图片，并生成《当日历史新闻速览》：`,
    `- 报纸名称：《${paperName}》`,
    `- 出版日期：${date}${minguoDate ? `（${minguoDate}）` : ''}`,
    `- 关联历史节点：${event}`,
    '',
    '请严格按以下 Markdown 结构输出：',
    '1. **版面概览**：简述头版整体布局（如报头、社论/短评、核心要闻区、重大商业或政治广告位置）。',
    '2. **核心大标题转写**：逐条列出头版最醒目的主标题与副标题（尽量保留原繁体用词并在必要时附现代汉语括注）。',
    '3. **要闻与电讯摘要**：提炼头版主要报道与各路电讯（如北京电、汉口电、上海专电等）的核心事实，每条 1~3 句，标明电讯来源或时间线索。',
    '4. **史料价值与时代注记**：结合当日历史背景简评该头版反映的舆论风向或史料细节；若局部影印字迹模糊，请如实标注“[字迹漫漶待考]”，切勿杜撰原文未载内容。',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function isValidSecret(value) {
  const s = String(value || '').trim();
  return Boolean(s && s !== 'your_api_key_here' && s !== 'your_gemini_api_key_here');
}

/**
 * 解析多模态大模型接口配置（同时支持 Google Gemini 原生 generateContent 与 OpenAI 兼容格式）
 */
export function resolveLlmConfig() {
  const explicitProvider = (process.env.LLM_PROVIDER || 'auto').trim().toLowerCase();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const openaiKey = (process.env.LLM_API_KEY || '').trim();
  const llmBaseUrl = (process.env.LLM_BASE_URL || '').trim();
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS) || 120000;

  let provider = 'openai';
  if (explicitProvider === 'gemini') {
    provider = 'gemini';
  } else if (explicitProvider === 'openai') {
    provider = 'openai';
  } else if (isValidSecret(geminiKey) && !isValidSecret(openaiKey)) {
    provider = 'gemini';
  } else if (/generativelanguage\.googleapis\.com/i.test(llmBaseUrl) && !/\/openai\b/i.test(llmBaseUrl)) {
    provider = 'gemini';
  }

  if (provider === 'gemini') {
    const apiKey = isValidSecret(geminiKey) ? geminiKey : openaiKey;
    if (!isValidSecret(apiKey)) {
      throw new Error(
        '未配置有效的 GEMINI_API_KEY（或 LLM_API_KEY）。请在 .env 文件中设置 GEMINI_API_KEY=...（推荐模型 gemini-2.5-flash）。'
      );
    }
    const baseUrl = (
      process.env.GEMINI_BASE_URL ||
      (llmBaseUrl && /generativelanguage/i.test(llmBaseUrl) ? llmBaseUrl : 'https://generativelanguage.googleapis.com/v1beta')
    ).replace(/\/+$/, '');
    const llmModelEnv = (process.env.LLM_MODEL || '').trim();
    const model = (
      process.env.GEMINI_MODEL ||
      (/gemini/i.test(llmModelEnv) ? llmModelEnv : 'gemini-2.5-flash')
    ).trim();
    return { provider: 'gemini', apiKey, baseUrl, model, timeoutMs };
  }

  if (!isValidSecret(openaiKey)) {
    throw new Error(
      '未配置有效的 LLM_API_KEY 或 GEMINI_API_KEY。请在 .env 中填写 GEMINI_API_KEY（原生 Gemini）或 LLM_API_KEY（OpenAI 兼容接口）。'
    );
  }
  const baseUrl = (llmBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (process.env.LLM_MODEL || 'gpt-4o').trim();
  return { provider: 'openai', apiKey: openaiKey, baseUrl, model, timeoutMs };
}

export async function invokeLlm({
  systemPrompt,
  contentParts = [],
  userText = '',
  temperature = 0.25,
  label = '大模型调用',
  modelOverride = '',
  timeoutMs = 0,
  maxTokens = 0,
  cfgOverride = null,
  reasoningEffort = '',
}) {
  const cfg = { ...resolveLlmConfig(), ...(cfgOverride || {}) };
  const model = modelOverride || cfg.model;
  const reqTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : cfg.timeoutMs;

  const { text, usage } = await withRetry(
    async () => {
      let responseJson;
      if (cfg.provider === 'gemini') {
        const endpoint = `${cfg.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
        const geminiParts = userText
          ? [{ text: userText }]
          : contentParts.map((part) =>
              part.type === 'image'
                ? { inlineData: { mimeType: part.mimeType, data: part.base64 } }
                : { text: part.text }
            );
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cfg.apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: geminiParts }],
            generationConfig: { temperature },
          }),
          signal: AbortSignal.timeout(reqTimeoutMs),
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          const err = new Error(`Gemini API 请求失败 (HTTP ${response.status}): ${errorText.slice(0, 400)}`);
          err.status = response.status;
          throw err;
        }
        responseJson = await response.json();
      } else {
        const endpoint = cfg.baseUrl.endsWith('/chat/completions')
          ? cfg.baseUrl
          : `${cfg.baseUrl}/chat/completions`;
        const openaiContent = userText
          ? userText
          : contentParts.map((part) =>
              part.type === 'image'
                ? {
                    type: 'image_url',
                    image_url: { url: `data:${part.mimeType};base64,${part.base64}`, detail: 'high' },
                  }
                : { type: 'text', text: part.text }
            );
        const openaiBody = {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: openaiContent },
          ],
        };
        if (!/v4-pro|reasoner/i.test(model)) {
          openaiBody.temperature = temperature;
        }
        if (reasoningEffort && /gemini|gpt-|o[134]-|claude/i.test(model)) {
          openaiBody.reasoning_effort = reasoningEffort;
        }
        if (Number(maxTokens) > 0) {
          openaiBody.max_tokens = Number(maxTokens);
        }
        const sendOpenAiRequest = async (bodyObj) =>
          fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify(bodyObj),
            signal: AbortSignal.timeout(reqTimeoutMs),
          });
        let response = await sendOpenAiRequest(openaiBody);
        if (!response.ok && response.status === 400 && openaiBody.reasoning_effort) {
          const errPeek = await response.text().catch(() => '');
          if (/reasoning_effort|unknown|unrecognized|invalid/i.test(errPeek)) {
            const fallbackBody = { ...openaiBody };
            delete fallbackBody.reasoning_effort;
            response = await sendOpenAiRequest(fallbackBody);
          } else {
            const err = new Error(`LLM API 请求失败 (HTTP ${response.status}): ${errPeek.slice(0, 400)}`);
            err.status = response.status;
            throw err;
          }
        }

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          const err = new Error(`LLM API 请求失败 (HTTP ${response.status}): ${errorText.slice(0, 400)}`);
          err.status = response.status;
          throw err;
        }
        responseJson = await response.json();
      }

      let extractedText = '';
      let extractedUsage = null;
      if (cfg.provider === 'gemini') {
        const parts = responseJson?.candidates?.[0]?.content?.parts;
        extractedText = Array.isArray(parts) ? parts.map((p) => p?.text || '').join('\n').trim() : '';
        extractedUsage = responseJson?.usageMetadata || null;
      } else {
        const rawContent = responseJson?.choices?.[0]?.message?.content;
        extractedText = Array.isArray(rawContent)
          ? rawContent.map((part) => part?.text || '').join('\n').trim()
          : String(rawContent || '').trim();
        extractedUsage = responseJson?.usage || null;
      }

      if (!extractedText) {
        const finishReason = responseJson?.choices?.[0]?.finish_reason || responseJson?.candidates?.[0]?.finishReason || 'unknown';
        throw new Error(
          `大模型 (${cfg.provider}:${model}) 返回内容为空 (finish_reason=${finishReason})，请检查模型配置或请求内容。`
        );
      }

      return { text: extractedText, usage: extractedUsage };
    },
    {
      maxRetries: 3,
      baseDelayMs: 2500,
      label,
      shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500,
    }
  );

  return { text, usage, model, provider: cfg.provider };
}

/**
 * 统一调用多模态大模型（支持 Gemini 原生 generateContent 与 OpenAI Chat Completions Vision）
 */
export async function callVisionLlm({
  systemPrompt,
  contentParts,
  temperature = 0.25,
  label = '多模态分析',
  cfgOverride = null,
  reasoningEffort = '',
}) {
  return invokeLlm({ systemPrompt, contentParts, temperature, label, cfgOverride, reasoningEffort });
}

/**
 * 切片自检专用的模型配置：可用 CLIP_VERIFY_BASE_URL / CLIP_VERIFY_API_KEY / CLIP_VERIFY_MODEL
 * 让「读局部小字」与高精度定位走更强的视觉模型。
 */
function buildClipVerifyCfgOverride() {
  const baseUrl = String(process.env.CLIP_VERIFY_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.CLIP_VERIFY_API_KEY || '').trim();
  const model = String(process.env.CLIP_VERIFY_MODEL || '').trim();
  if (!baseUrl || !model) return null;
  return {
    provider: 'openai',
    baseUrl,
    apiKey: apiKey || 'sk-local',
    model,
  };
}

/**
 * 切片定位专用模型配置：优先读取 CLIP_LOCATE_*，未单独配置时自动复用强视觉模型 CLIP_VERIFY_*，
 * 避免用弱 flash 模型在整版密字上盲猜坐标导致偏框或串行。
 */
function buildClipLocateCfgOverride() {
  const baseUrl = String(process.env.CLIP_LOCATE_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.CLIP_LOCATE_API_KEY || '').trim();
  const model = String(process.env.CLIP_LOCATE_MODEL || '').trim();
  if (baseUrl && model) {
    return {
      provider: 'openai',
      baseUrl,
      apiKey: apiKey || 'sk-local',
      model,
    };
  }
  return buildClipVerifyCfgOverride();
}

function getClipReasoningEffort() {
  const raw = String(process.env.CLIP_REASONING_EFFORT ?? 'low').trim().toLowerCase();
  if (!raw || raw === 'none' || raw === 'off' || raw === 'default') return '';
  return raw;
}

/**
 * 纯文本调用大模型（阶段二汇稿专用：不传图片，仅基于阶段一缓存的版面文字进行编排）
 */
export async function callTextLlm({ systemPrompt, userPrompt, temperature = 0.25, label = '文本生成' }) {
  return invokeLlm({
    systemPrompt,
    userText: userPrompt,
    temperature,
    label,
    modelOverride: (process.env.LLM_TEXT_MODEL || '').trim(),
  });
}

/**
 * 推理/强文本模型调用（用于历史知识线索梳理与跨报核验，默认使用 deepseek-v4-pro）
 */
export async function callReasoningLlm({
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  label = '推理模型调用',
  model = '',
  timeoutMs = 240000,
  maxTokens = 0,
}) {
  const cfg = resolveLlmConfig();
  let targetModel = String(model || '').trim();
  if (!targetModel) {
    if (cfg.provider === 'openai' && /deepseek/i.test(cfg.baseUrl)) {
      targetModel = (process.env.KNOWLEDGE_MODEL || process.env.LLM_TEXT_MODEL || 'deepseek-v4-pro').trim();
    } else {
      targetModel = (process.env.KNOWLEDGE_MODEL || process.env.LLM_TEXT_MODEL || cfg.model).trim();
    }
  }
  return invokeLlm({
    systemPrompt,
    userText: userPrompt,
    temperature,
    label,
    modelOverride: targetModel,
    timeoutMs,
    maxTokens,
  });
}

/**
 * 调用多模态大模型 API（支持原生 Gemini 与兼容 OpenAI 格式）生成每日历史新闻摘要
 * @param {string} imagePath - 头版高清影印图片路径
 * @param {object} metaData - 关联元数据（可包含 date, minguo_date, event, paperName/paper_name, source_url）
 * @returns {Promise<{ markdownPath: string, content: string, usage: object | null }>}
 */
export async function generateDailyBrief(imagePath, metaData = {}) {
  const cfg = resolveLlmConfig();
  const absImagePath = path.resolve(imagePath);
  if (!(await fileExists(absImagePath))) {
    throw new Error(`找不到待分析的报纸影印图片：${absImagePath}`);
  }

  const prepared = await prepareImageForVision(absImagePath);
  const mimeType = prepared.mimeType || metaData.mime_type || 'image/jpeg';
  const base64Image = prepared.buffer.toString('base64');
  const identity = resolveBriefIdentity(absImagePath, metaData);
  const { systemPrompt, userPrompt } = buildPrompts(identity);

  logger.info(
    `正在调用 ${cfg.provider} (${cfg.model}) 解析 [${identity.date}] 《${identity.paperName}》版面（原图 ${(
      prepared.rawBytes / 1024
    ).toFixed(0)} KB ➔ 压缩 ${(prepared.sentBytes / 1024).toFixed(0)} KB）...`
  );

  const { text: briefContent, usage, model } = await callVisionLlm({
    systemPrompt,
    temperature: 0.2,
    label: `多模态摘要 [${identity.date} 《${identity.paperName}》]`,
    contentParts: [
      { type: 'text', text: userPrompt },
      { type: 'image', mimeType, base64: base64Image },
    ],
  });

  const outputDir = getOutputDir();
  await ensureDir(outputDir);
  const safePaper = sanitizeFilename(identity.paperName);
  const markdownPath = path.join(outputDir, `${identity.date}_${safePaper}_新闻速览.md`);

  const headerLines = [
    `# ${identity.date} 《${identity.paperName}》当日历史新闻速览`,
    '',
    `- **历史日期**：${identity.date}${identity.minguoDate ? `（${identity.minguoDate}）` : ''}`,
    `- **历史事件**：${identity.event}`,
    `- **头版影印图**：${path.basename(absImagePath)}`,
    identity.sourceUrl ? `- **来源 URL**：${identity.sourceUrl}` : null,
    `- **生成模型**：${model}`,
    `- **生成时间**：${new Date().toISOString()}`,
    '',
    '---',
    '',
    briefContent,
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  await fs.writeFile(markdownPath, headerLines, 'utf-8');
  logger.success(`新闻速览已生成并保存至：${markdownPath}`);

  return {
    markdownPath,
    content: headerLines,
    usage: usage || null,
  };
}

const DIGEST_PAPER_PRIORITY = [
  '申报',
  '大公报',
  '人民日报',
  '益世报',
  '中央日报',
  '新华日报',
  '解放日报',
  '晨报',
  '时报',
  '民国日报',
  '顺天时报',
  '世界日报',
  '大刚报',
  '华北日报',
];

function getEditionNewsOrder(item) {
  const edNum =
    Number(item?.edition_number) || Number(/^第(\d+)版$/.exec(item?.edition || '')?.[1]) || 1;
  const orderMap = { 2: 0, 3: 1, 1: 2, 4: 3 };
  return edNum in orderMap ? orderMap[edNum] : 10 + edNum;
}

/**
 * 平衡挑选同一天多份报纸的多版面影印图（优先第2、3版时政要闻，兼顾第1版报头与广告彩蛋）
 */
export function selectBalancedEditions(papers, maxImages = 8) {
  const byPaper = new Map();
  for (const p of papers) {
    if (!p?.image_path) continue;
    if (!byPaper.has(p.paper_name)) byPaper.set(p.paper_name, []);
    byPaper.get(p.paper_name).push(p);
  }

  for (const list of byPaper.values()) {
    list.sort((a, b) => getEditionNewsOrder(a) - getEditionNewsOrder(b));
  }

  const queues = Array.from(byPaper.entries())
    .sort(([nameA], [nameB]) => {
      const idxA = DIGEST_PAPER_PRIORITY.indexOf(nameA);
      const idxB = DIGEST_PAPER_PRIORITY.indexOf(nameB);
      const rankA = idxA === -1 ? 999 : idxA;
      const rankB = idxB === -1 ? 999 : idxB;
      return rankA - rankB || nameA.localeCompare(nameB, 'zh-CN');
    })
    .map(([, list]) => list);

  const selected = [];
  let round = 0;
  while (selected.length < maxImages) {
    let pushed = false;
    for (const q of queues) {
      if (round < q.length && selected.length < maxImages) {
        selected.push(q[round]);
        pushed = true;
      }
    }
    if (!pushed) break;
    round += 1;
  }
  return selected;
}

const PAGE_TRANSCRIBE_SYSTEM_PROMPT = [
  '你是一位极其严谨的民国历史文献转录员，专门把民国竖排繁体老报纸的单页影印图客观转录为纯文字档案。',
  '铁律：',
  '1. **直接写“发生了什么”，禁止目录式转述**：以事件当事方为主语写明实际发生的事情、时间、地点、行动或公告内容与金额价格；严禁写“报道……相关事宜”“内容涉及……”“提及……动向”“刊载……等事件”等空壳句。若某条正文糊掉只有大标题清晰，直接照抄原标题并注明“（正文模糊）”。',
  '2. **纯客观转录，零评论、零判断**：只照实记录版面上印了什么，严禁写任何“对比”“反差”“可见”“竟然”“反映出”之类的主观议论或修辞总结。',
  '3. **时政、商业、民生公告同等详实**：不要只摘大字时政新闻；凡字迹清晰可辨的金融行情、银行/公司启事、法律声明、学校招生、商号商品名与具体定价/折扣、戏院电影、房产租售都要一并认真转录。',
  '4. **宁缺毋滥，不猜字**：模糊、残缺或无法确定人名/地名/数字的细字直接略过，不杜撰、不脑补，也不要在正文里写“[?]”或校对说明。',
].join('\n');

function buildPageTranscribePrompt({ date, minguoDate, paperName, edition }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  return [
    `请将这份 ${date}${minguoLabel} 《${paperName}》 ${edition} 的影印图，严格按以下三栏客观转录为纯文字事实清单：`,
    '',
    '【版面属性】',
    '（一行简要写明报头/版面栏目名，如要闻版、本埠新闻版、商业/广告版等，若版面未标注则省略）',
    '',
    '【新闻与专电】',
    '（逐条转录清晰报道、电讯、政局消息实际发生的事：保留核心原词，写清发报地、时间、人物、机构、具体行动与关键数字。例：不要写“报道陈调元与齐燮元电报相关事宜”，应写“陈调元致电齐燮元称国民革命军已进入安徽，齐燮元将率部抵抗”；若只有标题清晰，直接抄原标题加“（正文模糊）”）',
    '',
    '【商业、金融、公告与广告】',
    '（同等详细地逐条转录银行/公司启事、法律声明、学校招生、金融公债汇率行情、书局/药房/百货商号广告、商品名、具体定价/折扣、戏院影片、房产租售等具体事项）',
    '',
    '只记录字迹清晰可辨的事实，不写总结、不加评语、不做对比。',
  ].join('\n');
}

function getTranscriptPath(date) {
  return path.join(getOutputDir(), `${date}_版面文字.json`);
}

function getPageTranscriptKey(item) {
  return `${item.paper_name}::${item.edition || '第1版'}`;
}

export async function loadDateTranscript(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const transcriptPath = getTranscriptPath(date);
  if (!(await fileExists(transcriptPath))) return null;
  try {
    const data = await readJson(transcriptPath);
    if (!data || !Array.isArray(data.pages)) return null;
    return { path: transcriptPath, ...data };
  } catch {
    return null;
  }
}

async function transcribeSinglePage(date, minguoDate, item) {
  if (!(await fileExists(item.image_path))) {
    throw new Error(`找不到版面图片：${item.image_path}`);
  }
  const stat = await fs.stat(item.image_path);
  const ocrMaxWidth = Number(process.env.LLM_OCR_IMAGE_WIDTH || process.env.LLM_IMAGE_WIDTH) || 1600;
  const prepared = await prepareImageForVision(item.image_path, ocrMaxWidth);
  const mimeType = prepared.mimeType || item.mime_type || 'image/jpeg';
  const edition = item.edition || '第1版';
  const prompt = buildPageTranscribePrompt({
    date,
    minguoDate,
    paperName: item.paper_name,
    edition,
  });

  logger.info(
    `[阶段一 OCR] 正在识图转录 ${date} 《${item.paper_name}》 ${edition}（${(
      prepared.rawBytes / 1024
    ).toFixed(0)} KB ➔ ${(prepared.sentBytes / 1024).toFixed(0)} KB）...`
  );

  const { text, model, provider } = await callVisionLlm({
    systemPrompt: PAGE_TRANSCRIBE_SYSTEM_PROMPT,
    temperature: 0.1,
    label: `单页转录 [${date} 《${item.paper_name}》 ${edition}]`,
    contentParts: [
      { type: 'text', text: prompt },
      { type: 'image', mimeType, base64: prepared.buffer.toString('base64') },
    ],
  });

  return {
    key: getPageTranscriptKey(item),
    paper_name: item.paper_name,
    edition,
    edition_number: Number(item.edition_number) || 1,
    image_path: item.image_path,
    image_size: stat.size,
    model,
    provider,
    extracted_at: new Date().toISOString(),
    text: text.trim(),
  };
}

/**
 * 阶段一：确保指定版面的客观文字转录结果已缓存在 output/<date>_版面文字.json
 * 仅对缺失或图片尺寸变化（或 force=true）的版面调视觉模型识图，已缓存版面零图片开销直接复用。
 */
export async function ensureDateTranscript(date, selectedPages, options = {}) {
  const force = Boolean(options.force);
  const minguoDate = String(options.minguoDate || '');
  const transcriptPath = getTranscriptPath(date);
  const existing = await loadDateTranscript(date);
  const pageMap = new Map();

  if (existing?.pages) {
    for (const p of existing.pages) {
      if (p?.key) pageMap.set(p.key, p);
    }
  }

  const pending = [];
  let cachedCount = 0;

  for (const item of selectedPages) {
    if (!item?.image_path || !(await fileExists(item.image_path))) continue;
    const key = getPageTranscriptKey(item);
    const cached = pageMap.get(key);
    const stat = await fs.stat(item.image_path);
    const isFresh =
      !force &&
      cached &&
      typeof cached.text === 'string' &&
      cached.text.trim().length > 0 &&
      Number(cached.image_size) === stat.size;

    if (isFresh) {
      cachedCount += 1;
    } else {
      pending.push(item);
    }
  }

  let freshlyOcrdPages = 0;
  if (pending.length > 0) {
    const concurrency = Math.max(1, Math.min(3, Number(options.concurrency) || 3));
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
      while (cursor < pending.length) {
        const current = pending[cursor++];
        const transcribed = await transcribeSinglePage(date, minguoDate, current);
        pageMap.set(transcribed.key, transcribed);
        freshlyOcrdPages += 1;
      }
    });
    await Promise.all(workers);

    const allPages = Array.from(pageMap.values()).sort(
      (a, b) =>
        (DIGEST_PAPER_PRIORITY.indexOf(a.paper_name) === -1
          ? 999
          : DIGEST_PAPER_PRIORITY.indexOf(a.paper_name)) -
          (DIGEST_PAPER_PRIORITY.indexOf(b.paper_name) === -1
            ? 999
            : DIGEST_PAPER_PRIORITY.indexOf(b.paper_name)) ||
        (Number(a.edition_number) || 1) - (Number(b.edition_number) || 1)
    );

    await writeJsonAtomic(transcriptPath, {
      date,
      minguo_date: minguoDate,
      updated_at: new Date().toISOString(),
      pages: allPages,
    });
    logger.success(`[阶段一 OCR] ${date} 已更新文字缓存：${transcriptPath}（新增 ${freshlyOcrdPages} 版，复用 ${cachedCount} 版）`);
  }

  const orderedSelectedPages = selectedPages
    .map((item) => pageMap.get(getPageTranscriptKey(item)))
    .filter((p) => p && p.text);

  return {
    transcriptPath,
    pages: orderedSelectedPages,
    allPages: Array.from(pageMap.values()),
    ocrStats: {
      totalPages: orderedSelectedPages.length,
      cachedPages: cachedCount,
      freshlyOcrdPages,
      reusedCache: freshlyOcrdPages === 0,
    },
  };
}

/**
 * 单独执行阶段一：提取并缓存某天所选版面的纯文字档案（不写汇稿、不做观点加工）
 */
export async function transcribeDatePages(date, options = {}) {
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
  const meta = await readJson(metaPath);
  const allPapers = Array.isArray(meta.papers) ? meta.papers : [];
  const selected = selectBalancedEditions(allPapers, maxImages);
  if (selected.length === 0) {
    throw new Error(`${date} 尚无可用的已下载版面图片。`);
  }
  return ensureDateTranscript(date, selected, {
    force: Boolean(options.force),
    minguoDate: meta.minguo_date || '',
  });
}

export function formatTranscriptForDigest(pages, date) {
  return pages
    .map((p) => `=== ${date} 《${p.paper_name}》 ${p.edition} ===\n${p.text}`)
    .join('\n\n');
}

const NEWS_ITEM_CATEGORIES = ['时政', '军事', '外交', '金融商业', '社会民生', '广告物价', '国际'];

export function getNewsItemsPath(date) {
  return path.join(getOutputDir(), `${date}_新闻条目.json`);
}

const NEWS_PARSE_SYSTEM_PROMPT = [
  '你是一位民国历史报刊史料编目员，负责把已经转录好的报纸版面文字拆解为一条条清晰、独立、可核查的新闻与公告条目 JSON 清单，并评估每条的历史信息重要度。',
  '拆解与评分原则：',
  '1. **直接写“发生了什么”，严禁“报纸报道了什么”式目录腔**：`summary` 必须以事件当事方（人物、部队、机构、商号）为主语直接陈述发生了什么事实；严禁以“《XX报》第X版载/刊/报道…”开头，严禁出现“内容涉及…”“相关事宜”“等事件”“该版记载…”等空洞概括语（报纸出处一律只放在 `sources` 数组里）。',
  '2. **事实忠实，跨报合并**：同一天不同报纸报道同一事件（例如两份报纸都报了张宗昌抵津），请合并为一条，在 `sources` 中列出所有见报出处；不同事件切勿硬拼成一条。',
  '3. **政军要闻与商业生活同等尊重，且民生/广告须占足比例**：政治、军事、外交电讯，与银行清理、股东会、物价定价、书局/药房/影戏院/招生/法律声明同样属于当天真实历史切片，均需认真拆出并客观评分；报社广告版、本埠新闻、商情行情、各类启事要逐条拆出，**金融商业 + 社会民生 + 广告物价合计不得少于全部条目的 40%**，不得只盯军政头条，也不要做地域对比或加主观评语。',
  '4. **重要度 1~5 分标尺**：',
  '   - 5 分：当日核心重大动态，且版面事实完整清楚（知名人物重要动向/逝世、重大政军决策或战事变化、影响广泛的金融/工商事件、重大国际新闻）；',
  '   - 4 分：具体充实的重要动态（明确人名/时间/地点的军政调动、外交交涉、大型企业/银行/法院公告、带具体定价或折扣的典型商号与文教广告）；',
  '   - 3 分：事实清晰的地方专电、社团/学校启事、常规商号与文娱讯息；',
  '   - 2 分：细节较少的短讯或局部不清的条目；',
  '   - 1 分：只有泛泛标题或“正文模糊/仅见名目”而写不出具体事实的条目（**凡原文缺少具体行动细节的条目一律不得高于 2 分**）。',
  '5. **输出格式**：严格只输出合法 JSON 数组（16~26 条左右），其中金融商业/社会民生/广告物价类应达到约 40%；**材料确实不足时按实际可核实条目输出、不得虚构或重复**，不要输出 Markdown 说明或前后多余文字。',
].join('\n');

function buildNewsParsePrompt({ date, minguoDate, sourceText }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  return [
    `请根据以下 ${date}${minguoLabel} 多份民国报纸的客观转录文字，提取所有字迹清晰、事实完整的独立新闻、专电、公告与商业广告条目，输出 JSON 数组。`,
    '',
    '每个 JSON 对象严格包含如下字段：',
    '- "title": 10~28字客观短标题，直接写人/事/公告/定价（不带句号，不加评论或对比）；',
    `- "category": 从 [${NEWS_ITEM_CATEGORIES.join(', ')}] 中选一个最贴切的分类（银行/公司/股债/行情=金融商业，商会/工会/学校/社团/慈善/市政=社会民生，商品定价/折扣/医药/书业/影戏=广告物价）；`,
    '- "importance": 1 到 5 的整数；',
    '- "importance_reason": 15~35字简要说明评分依据（例如“多家大报刊载且涉及主要政军人物行程”或“写明银行清理期限与具体业务细则”）；',
    '- "summary": 50~120字客观事件事实，必须直接写清谁做了什么、何时何地、公告要求或价格数字；民生/商业/广告条要写足具体数字（价格、期限、数量、折扣、地址等）；**严禁**写“某报报道……”“内容涉及……”“……等事件”，不要把报纸名写入 summary；',
    '- "sources": 数组，元素为 {"paper_name": "大公报", "edition": "第2版"}，列出所有报道该条目的报刊与版次。',
    '',
    '【已转录版面文字】',
    sourceText,
  ].join('\n');
}

export function normalizeNewsCategory(raw) {
  const s = String(raw || '').trim();
  if (NEWS_ITEM_CATEGORIES.includes(s)) return s;
  if (/军|战|兵/.test(s)) return '军事';
  if (/外|俄|英|法|日|国际|使/.test(s)) return /国际/.test(s) ? '国际' : '外交';
  if (/金|银|商|股|市|债/.test(s)) return '金融商业';
  if (/广|价|药|书|戏|影/.test(s)) return '广告物价';
  if (/政|阁|会|省|电/.test(s)) return '时政';
  return '社会民生';
}

function parseNewsItemsJson(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const arrMatch = /\[[\s\S]*\]/.exec(cleaned);
    if (!arrMatch) {
      throw new Error('AI 未返回合法的 JSON 新闻条目数组，请重试解析。');
    }
    parsed = JSON.parse(arrMatch[0]);
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : [];

  const sanitized = rawList
    .map((item) => {
      const title = String(item?.title || '').trim();
      const summary = String(item?.summary || '').trim();
      if (!title || !summary) return null;
      const impRaw = Math.round(Number(item?.importance) || 3);
      const importance = Math.max(1, Math.min(5, impRaw));
      const rawSources = Array.isArray(item?.sources) ? item.sources : [];
      const seenSources = new Set();
      const sources = [];
      for (const src of rawSources) {
        const paperName = String(src?.paper_name || src?.paperName || '').replace(/[《》\s]/g, '').trim();
        const edition = String(src?.edition || '第1版').trim() || '第1版';
        if (!paperName) continue;
        const k = `${paperName}::${edition}`;
        if (seenSources.has(k)) continue;
        seenSources.add(k);
        sources.push({ paper_name: paperName, edition });
      }
      return {
        title,
        category: normalizeNewsCategory(item?.category),
        importance,
        importance_reason: String(item?.importance_reason || item?.reason || '').trim(),
        summary,
        sources,
      };
    })
    .filter(Boolean);

  if (sanitized.length === 0) {
    throw new Error('未能从版面文字中解析出有效新闻条目。');
  }

  sanitized.sort((a, b) => b.importance - a.importance || b.sources.length - a.sources.length);

  return sanitized.map((item, idx) => ({
    id: `item_${String(idx + 1).padStart(2, '0')}`,
    order: idx,
    selected: false,
    ...item,
  }));
}

function applyDefaultItemSelection(items) {
  const maxDefault = Math.min(6, items.length);
  const selectedIds = new Set();
  const commercialCats = new Set(['金融商业', '社会民生', '广告物价']);
  // 民生/商业/广告类至少占 40%：5 条保 2 条、6 条保 3 条
  const commercialTarget = Math.max(2, Math.ceil(maxDefault * 0.4));

  // 先预留足够的商业/社会民生/广告定价名额（>=3 优先，不足再用 >=2），避免政军占满
  for (const it of items) {
    if (selectedIds.size >= commercialTarget) break;
    if (commercialCats.has(it.category) && it.importance >= 3) selectedIds.add(it.id);
  }
  for (const it of items) {
    if (selectedIds.size >= commercialTarget) break;
    if (commercialCats.has(it.category) && it.importance >= 2 && !selectedIds.has(it.id)) {
      selectedIds.add(it.id);
    }
  }

  // 再按重要度从高到低补齐政军/外交等条目直至默认上限（民生类名额已预留，不再扩张）
  for (const it of items) {
    if (selectedIds.size >= maxDefault) break;
    if (!commercialCats.has(it.category) && it.importance >= 4 && !selectedIds.has(it.id)) {
      selectedIds.add(it.id);
    }
  }

  // 其余高分条目按序补齐（同样不扩充民生类，避免超出目标份额）
  for (const it of items) {
    if (selectedIds.size >= maxDefault) break;
    if (!commercialCats.has(it.category) && it.importance >= 3 && !selectedIds.has(it.id)) {
      selectedIds.add(it.id);
    }
  }

  // 若仍不足 5 条，按序补齐
  for (const it of items) {
    if (selectedIds.size >= Math.min(5, items.length)) break;
    selectedIds.add(it.id);
  }

  return items.map((it) => ({
    ...it,
    selected: selectedIds.has(it.id),
  }));
}

export async function loadDateNewsItems(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const itemsPath = getNewsItemsPath(date);
  if (!(await fileExists(itemsPath))) return null;
  try {
    const data = await readJson(itemsPath);
    if (!data || !Array.isArray(data.items)) return null;
    return { path: itemsPath, ...data };
  } catch {
    return null;
  }
}

/**
 * 阶段二：以历史知识为基点结合当日报纸转录文字，提取、核验、重估并补充结构化新闻条目，缓存于 output/<date>_新闻条目.json
 */
export async function extractDateNewsItems(date, options = {}) {
  const transcriptMeta = await loadDateTranscript(date);
  const itemsPath = getNewsItemsPath(date);
  const existing = await loadDateNewsItems(date);

  const canReuse =
    !options.force &&
    !options.forceOcr &&
    !options.forceKnowledge &&
    existing &&
    existing.pipeline_version === 'knowledge-v2' &&
    Array.isArray(existing.items) &&
    existing.items.length > 0 &&
    (!transcriptMeta?.updated_at || existing.transcript_updated_at === transcriptMeta.updated_at);

  if (canReuse) {
    return {
      itemsPath,
      date,
      minguo_date: existing.minguo_date || transcriptMeta?.minguo_date || '',
      items: existing.items,
      model: existing.model || null,
      provider: existing.provider || null,
      elapsedMs: 0,
      reusedCache: true,
      ocrStats: null,
    };
  }

  if (options.legacyParse !== true) {
    return runKnowledgeAnchoredExtraction(date, options);
  }

  const ocrResult = await transcribeDatePages(date, {
    maxImages: options.maxImages,
    force: Boolean(options.forceOcr),
  });
  const latestTranscriptMeta = await loadDateTranscript(date);
  const sourceText = formatTranscriptForDigest(ocrResult.pages, date);
  const minguoDate = latestTranscriptMeta?.minguo_date || '';
  const cfg = resolveLlmConfig();
  const textModelName = (process.env.LLM_TEXT_MODEL || '').trim() || cfg.model;

  logger.info(
    `[阶段二拆条] 正在调用 ${cfg.provider} (${textModelName}) 将 ${date} 共 ${ocrResult.pages.length} 版转录文字解析为结构化新闻条目并评估重要度...`
  );

  const startMs = Date.now();
  const { text: rawJson, model, provider } = await callTextLlm({
    systemPrompt: NEWS_PARSE_SYSTEM_PROMPT,
    userPrompt: buildNewsParsePrompt({ date, minguoDate, sourceText }),
    temperature: 0.1,
    label: `结构化新闻拆条 [${date}]`,
  });
  const elapsedMs = Date.now() - startMs;

  const parsedItems = applyDefaultItemSelection(parseNewsItemsJson(rawJson));
  const payload = {
    date,
    minguo_date: minguoDate,
    transcript_updated_at: latestTranscriptMeta?.updated_at || null,
    model,
    provider,
    updated_at: new Date().toISOString(),
    items: parsedItems,
  };
  await writeJsonAtomic(itemsPath, payload);
  logger.success(
    `[阶段二拆条] ${date} 共解析 ${parsedItems.length} 条新闻/公告，已保存至：${itemsPath}（耗时 ${(
      elapsedMs / 1000
    ).toFixed(1)}s）`
  );

  return {
    itemsPath,
    date,
    minguo_date: minguoDate,
    items: parsedItems,
    model,
    provider,
    elapsedMs,
    reusedCache: false,
    ocrStats: ocrResult.ocrStats,
  };
}

/**
 * 保存用户在工作台勾选与排序后的新闻条目状态
 */
export async function saveDateNewsItemsSelection(date, payload = {}) {
  const existing = await loadDateNewsItems(date);
  if (!existing) {
    throw new Error(`尚未解析 ${date} 的新闻条目，请先执行「解析新闻条目」。`);
  }

  let items = existing.items.map((it) => ({ ...it }));
  if (Array.isArray(payload.orderedIds) && payload.orderedIds.length > 0) {
    const byId = new Map(items.map((it) => [it.id, it]));
    const reordered = [];
    for (const id of payload.orderedIds) {
      const found = byId.get(id);
      if (found) {
        reordered.push(found);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) {
      reordered.push(rest);
    }
    items = reordered;
  }

  if (Array.isArray(payload.selectedIds)) {
    const selectedSet = new Set(payload.selectedIds.map((id) => String(id)));
    items = items.map((it) => ({ ...it, selected: selectedSet.has(it.id) }));
  }

  items = items.map((it, idx) => ({ ...it, order: idx }));

  const updated = {
    date: existing.date || date,
    minguo_date: existing.minguo_date || '',
    transcript_updated_at: existing.transcript_updated_at || null,
    model: existing.model || null,
    provider: existing.provider || null,
    updated_at: new Date().toISOString(),
    items,
  };
  await writeJsonAtomic(getNewsItemsPath(date), updated);
  return updated;
}

function buildLocatePageItemsPrompt({ date, paperName, edition, entries }) {
  const listText = entries
    .map((e, i) => `${i + 1}. id="${e.item.id}" | 标题：${e.item.title}\n   摘要：${e.item.summary}`)
    .join('\n');

  return [
    `这是 ${date} 《${paperName}》${edition} 的高清整版图，已叠加红色 0~1000 标尺网格（横轴 x100~x900 从左到右、纵轴 y100~y900 从上到下，另有虚线边标 x50/x950/y50/y950）。`,
    `请仔细阅读版面，逐一找出以下条目在版面上的精确主体区域 core_box = [ymin, xmin, ymax, xmax]（0~1000 整数）：`,
    '重要排印与语义匹配规则：',
    '- 民国报纸竖排右起左行：大字标题在本条最右侧，正文小字紧贴标题左侧（可能向下续到下一横栏）；广告/启事常为独立边框或竖条。',
    '- **宽松语义匹配（关键）**：待定位的标题和摘要是现代汉语改写/多报汇总，且可能含少量 OCR 形近错字（如把“莫德惠”误作“霍济钧”）或他报补充细节。只要版面上出现**同一核心人物/同一核心事件/同一核心机构**的对应报道或公告（如“道胜银行清理处开始办公”对应“上海道勝銀行清理處廣告第五號”，“杨宇霆会商军事”对应“楊宇霆莫德惠赴津參預張作霖召開之重要會議”），即视为命中！',
    '- 仅当主角与事件完全无关（如拿报社广告充电影新闻），或整版太小实在看不清时，才将 found 设为 false（程序会自动切 2x2 高清瓦片重找）。',
    '- core_box 应完整包住本条大字标题（含副标题）与全部正文主体，宁可略包完整也不要切掉半边标题或只框标题。',
    '',
    '待定位条目：',
    listText,
    '',
    '只输出严格合法的 JSON 数组，每项格式：{"id":"item_01","found":true,"printed_headline":"图上繁体原标题","headline_box":[hy1,hx1,hy2,hx2],"core_box":[ymin,xmin,ymax,xmax]}。',
  ].join('\n');
}

function parseLocateJson(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  let parsed = [];
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const arrMatch = /\[[\s\S]*\]/.exec(cleaned);
    if (!arrMatch) return [];
    try {
      parsed = JSON.parse(arrMatch[0]);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : [];
  const isValidBox = (b) =>
    Array.isArray(b) && b.length === 4 && b.every((n) => Number.isFinite(Number(n)));
  return list
    .filter((row) => row?.id)
    .map((row) => {
      const box = isValidBox(row.core_box)
        ? row.core_box.map((n) => Number(n))
        : isValidBox(row.box_2d)
          ? row.box_2d.map((n) => Number(n))
          : null;
      const found = row.found === false ? false : Boolean(box);
      const printed =
        typeof row.printed_headline === 'string' && row.printed_headline.trim()
          ? row.printed_headline.trim()
          : typeof row.matched_headline === 'string'
            ? row.matched_headline.trim()
            : '';
      return {
        id: String(row.id).trim(),
        found,
        matched_headline: printed || undefined,
        printed_headline: printed || undefined,
        headline_box: isValidBox(row.headline_box) ? row.headline_box.map((n) => Number(n)) : null,
        box_2d: box,
      };
    });
}

const CLIP_VERIFY_SYSTEM_PROMPT = [
  '你是民国历史报纸切片质量审查员。',
  '你的任务是对照目标新闻的标题与首段摘要，检查当前裁剪出的局部报纸图片是否完整包含该条新闻、且未混入其他无关新闻。',
  '只根据你在局部图中清晰看得见的文字、黑体标题、电头收尾和排版边线判断，绝对不要臆测图外内容。',
  '只输出严格合法的 JSON，不要输出任何 Markdown 解释或多余文字。',
].join('\n');

function buildClipVerifyPrompt({ box2d, headline, summary, paperName, edition }) {
  const [y1, x1, y2, xmax] = box2d;
  const boxW = Math.max(1, xmax - x1);
  const boxH = Math.max(1, y2 - y1);
  const summaryLead = String(summary || '').trim().slice(0, 80);

  return [
    `这是一张从《${paperName}》${edition} 原图裁剪出来的局部新闻切片。`,
    `- 目标新闻标题：${headline || '（未提供）'}`,
    `- 首段正文参考：${summaryLead || '（未提供）'}`,
    `- 当前切片在整版 0~1000 归一化坐标为 [ymin=${y1}, xmin=${x1}, ymax=${y2}, xmax=${xmax}]（当前切片宽约 ${boxW}‰ 整版宽、高约 ${boxH}‰ 整版高；作为刻度参考：该切片自身宽度的 1/2 约等于 ${Math.round(
      boxW / 2
    )}‰，1/4 约等于 ${Math.round(boxW / 4)}‰，一列竖排小字通常约 15~25‰）。`,
    '',
    '请严格按以下民国报纸排印规则逐边检查（只根据看得见的文字判断，不要臆测）：',
    '1. 排印方向与边界：民国报纸为**竖排右起左行**，大字标题在本条最右侧，正文小字紧贴标题左侧；正文常以「本報…電」「…專電」等电头开头、以「…云」「…云云」「…矣」等收尾为界，上下以横栏线分隔。',
    '2. 缺漏（missing）：',
    '   - 如果切片左边第一列是半截字、句子在左侧边缘截断未完，或仍属于本条正文却紧挨左边缘（尚无「…云」等收尾且未见下一条标题），说明还缺 left（missing.left > 0）。',
    '   - 如果切片右边未完整包住本条大字标题（标题被切半），说明缺 right；如果上/下边缘切掉本条标题或正文半截字，说明缺 top / bottom。',
    '3. 混入（extra）：',
    '   - 如果切片右边（本条标题更右侧）出现了另一条黑体标题的整列文字、花边框内其他新闻或「…云」收尾，说明混入了无关新闻（extra.right > 0）。',
    '   - 如果切片左边越过了本条收尾并出现另一条新的黑体大字标题及其正文，说明 extra.left > 0；如果上下横栏线外包含明显属于别条的多行文字，说明 extra.top / extra.bottom > 0。',
    '   - 仅保留 1~2 像素边框线或极窄空白不算混入。',
    '',
    '只输出严格合法的 JSON：',
    '{"verdict":"complete"|"need_adjust"|"wrong_target","matched_headline":"切片上实际看到的这条新闻的繁体原标题（若能看到）","missing":{"left":0,"right":0,"top":0,"bottom":0},"extra":{"left":0,"right":0,"top":0,"bottom":0},"reason":"..."}',
    '说明：',
    '- missing.X 表示该侧还缺少属于本条内容的宽度/高度，占整版宽/高的千分比，范围 0~300 整数；',
    '- extra.X 表示该侧混入了不属于本条的其他新闻宽度/高度，占整版宽/高的千分比，范围 0~300 整数；',
    '- 若当前切片已完整且无明显混入，verdict 填 "complete" 且 missing、extra 全部填 0。',
    '- **重要**：如果切片里根本看不到目标新闻（标题对不上，或看到的明显是另一条不同事件的新闻），必须填 "wrong_target" 并把切片上实际的标题写进 matched_headline，不要用 missing 去尝试"找回来"。',
  ].join('\n');
}

function parseClipVerifyJson(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (!objMatch) {
      throw new Error('切片自检模型未返回合法 JSON 对象');
    }
    parsed = JSON.parse(objMatch[0]);
  }

  const verdictRaw = String(parsed?.verdict || '').trim().toLowerCase();
  if (verdictRaw !== 'complete' && verdictRaw !== 'need_adjust' && verdictRaw !== 'wrong_target') {
    throw new Error(`切片自检 verdict 非法：${verdictRaw || 'empty'}`);
  }

  const readSideObj = (obj) => ({
    left: Number.isFinite(Number(obj?.left)) ? Math.max(0, Math.min(300, Math.round(Number(obj.left)))) : 0,
    right: Number.isFinite(Number(obj?.right)) ? Math.max(0, Math.min(300, Math.round(Number(obj.right)))) : 0,
    top: Number.isFinite(Number(obj?.top)) ? Math.max(0, Math.min(300, Math.round(Number(obj.top)))) : 0,
    bottom: Number.isFinite(Number(obj?.bottom)) ? Math.max(0, Math.min(300, Math.round(Number(obj.bottom)))) : 0,
  });

  return {
    verdict: verdictRaw,
    matched_headline: String(parsed?.matched_headline || '').trim(),
    missing: readSideObj(parsed?.missing),
    extra: readSideObj(parsed?.extra),
    reason: String(parsed?.reason || '').trim(),
  };
}

function getClipVerifyCacheDir() {
  return path.resolve(process.cwd(), process.env.CLIP_VERIFY_CACHE_DIR || './.cache/clip-verify');
}

async function pruneStaleCacheFiles(dirPath, maxAgeDays = 7) {
  const days = Number(maxAgeDays);
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  let removed = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const fullPath = path.join(dirPath, ent.name);
      try {
        const st = await fs.stat(fullPath);
        if (st.mtimeMs < cutoffMs) {
          await fs.unlink(fullPath);
          removed += 1;
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore missing dir
  }
  return removed;
}

/**
 * 裁后自检 + 迭代修正闭环：在高清局部切片上让视觉模型检查残缺/混入并修正 box_2d
 * @param {{ imagePath: string, box2d: number[], headline?: string, summary?: string, paperName?: string, edition?: string, maxIterations?: number, debugLabel?: string }} params
 */
export async function verifyAndRefineClip({
  imagePath,
  box2d,
  headline = '',
  summary = '',
  paperName = '',
  edition = '第1版',
  maxIterations = 2,
  debugLabel = '',
}) {
  const initBox = normalizeBox2d(box2d);
  let currentBox = [...initBox];
  const roundsLimit = Math.max(0, Math.min(4, Number(maxIterations) || 0));
  const safeLabel = sanitizeFilename(debugLabel || `${paperName}_${edition}_${Date.now()}`);
  const verifyCacheDir = getClipVerifyCacheDir();
  await ensureDir(verifyCacheDir);

  const history = [];
  let iterations = 0;
  let complete = false;
  let totalAdjustment = 0;
  let lastVerdict = null;
  let verified = false;
  let mismatch = false;

  for (let round = 1; round <= roundsLimit; round += 1) {
    const oldBox = [...currentBox];
    const tmpPath = path.join(verifyCacheDir, `${safeLabel}_r${round}.jpg`);
    try {
      await cropNewsClip({
        imagePath,
        box2d: oldBox,
        outPath: tmpPath,
        padX: 0,
        padY: 0,
      });

      const imgBuf = await fs.readFile(tmpPath);
      const prompt = buildClipVerifyPrompt({
        box2d: oldBox,
        headline,
        summary,
        paperName,
        edition,
      });

      const { text } = await callVisionLlm({
        systemPrompt: CLIP_VERIFY_SYSTEM_PROMPT,
        temperature: 0.05,
        label: `切片自检 [${safeLabel} r${round}]`,
        cfgOverride: buildClipVerifyCfgOverride(),
        contentParts: [
          { type: 'text', text: prompt },
          { type: 'image', mimeType: 'image/jpeg', base64: imgBuf.toString('base64') },
        ],
      });

      const parsed = parseClipVerifyJson(text);
      verified = true;
      iterations = round;
      lastVerdict = parsed.verdict;

      if (parsed.verdict === 'wrong_target') {
        history.push({
          round,
          oldBox,
          newBox: oldBox,
          verdict: parsed.verdict,
          matched_headline: parsed.matched_headline,
          missing: parsed.missing,
          extra: parsed.extra,
          deltas: { top: 0, left: 0, bottom: 0, right: 0 },
          maxDelta: 0,
          stepTotal: 0,
          reason: parsed.reason,
          clipPath: tmpPath,
        });
        logger.warn(
          `[切片自检 ${safeLabel}] 第 ${round}/${roundsLimit} 轮: 目标不匹配，切片上实际标题=「${
            parsed.matched_headline || '未知'
          }」，疑似条目标题与版面原文不符；保留当前框 [${oldBox.join(',')}]，建议人工复核。reason=${
            parsed.reason || '-'
          }`
        );
        mismatch = true;
        break;
      }

      if (parsed.verdict === 'complete') {
        history.push({
          round,
          oldBox,
          newBox: oldBox,
          verdict: parsed.verdict,
          missing: parsed.missing,
          extra: parsed.extra,
          deltas: { top: 0, left: 0, bottom: 0, right: 0 },
          maxDelta: 0,
          stepTotal: 0,
          reason: parsed.reason,
          clipPath: tmpPath,
        });
        logger.info(
          `[切片自检 ${safeLabel}] 第 ${round}/${roundsLimit} 轮: verdict=complete | box=[${oldBox.join(',')}] | missing=${JSON.stringify(
            parsed.missing
          )} | extra=${JSON.stringify(parsed.extra)} | reason=${parsed.reason || '完整'}`
        );
        complete = true;
        break;
      }

      const adj = applyClipAdjustments(oldBox, parsed.missing, parsed.extra, {
        maxStep: 240,
        minDelta: 12,
        missingScale: 1.5,
        extraScale: 1.2,
      });
      const nextBox = adj.box2d;
      totalAdjustment += adj.stepTotal;

      history.push({
        round,
        oldBox,
        newBox: nextBox,
        verdict: parsed.verdict,
        missing: adj.missing,
        extra: adj.extra,
        deltas: adj.deltas,
        maxDelta: adj.maxDelta,
        stepTotal: adj.stepTotal,
        reason: parsed.reason,
        clipPath: tmpPath,
      });

      logger.info(
        `[切片自检 ${safeLabel}] 第 ${round}/${roundsLimit} 轮: verdict=${parsed.verdict} | old=[${oldBox.join(
          ','
        )}] -> new=[${nextBox.join(',')}] | missing=${JSON.stringify(adj.missing)} | extra=${JSON.stringify(
          adj.extra
        )} | reason=${parsed.reason || '-'}`
      );

      currentBox = nextBox;
      if (adj.converged) {
        complete = true;
        break;
      }
    } catch (err) {
      logger.warn(
        `[切片自检 ${safeLabel}] 第 ${round}/${roundsLimit} 轮失败，保留当前框 [${oldBox.join(',')}]：${err.message}`
      );
      history.push({
        round,
        oldBox,
        newBox: oldBox,
        error: err.message,
        clipPath: tmpPath,
      });
      break;
    }
  }

  if (roundsLimit >= 2 && iterations >= roundsLimit && !complete && lastVerdict === 'need_adjust') {
    logger.warn(
      `[切片自检 ${safeLabel}] 自检未收敛，建议人工复核（iterations=${iterations}, totalAdjustment=${totalAdjustment}‰, final=[${currentBox.join(
        ','
      )}]）`
    );
  }

  const historySummary = history
    .map((h) =>
      h.error
        ? `r${h.round}:err(${h.error})`
        : `r${h.round}:${h.verdict}(d=${h.maxDelta},m=${h.missing.top}/${h.missing.left}/${h.missing.bottom}/${h.missing.right},e=${h.extra.top}/${h.extra.left}/${h.extra.bottom}/${h.extra.right})`
    )
    .join(' -> ');
  logger.info(
    `[切片自检摘要 ${safeLabel}] complete=${complete} | iterations=${iterations} | totalAdj=${totalAdjustment}‰ | init=[${initBox.join(
      ','
    )}] -> final=[${currentBox.join(',')}] | history=[${historySummary}]`
  );

  return {
    box2d: currentBox,
    iterations,
    history,
    complete,
    totalAdjustment,
    lastVerdict,
    verified,
    mismatch,
  };
}

/**
 * 放大重定位：把粗框周边裁出来放大，再让视觉模型在这块局部里找目标新闻。
 * 整版图字小又密，模型读 0-1000 标尺容易漂到邻条；局部放大后同等注意力下判位准得多。
 * 返回 0-1000 全版坐标（已映射回整版），失败返回 null。
 */
async function zoomRelocateClip({
  imagePath,
  box2d,
  headline,
  summary,
  paperName = '',
  edition = '',
  label = '',
  maxOutWidth = 1600,
}) {
  const init = normalizeBox2d(box2d);
  const [y1, x1, y2, x2] = init;
  const h = Math.max(30, y2 - y1);
  const w = Math.max(30, x2 - x1);
  const region = [
    Math.max(0, Math.round(y1 - h * 0.55)),
    Math.max(0, Math.round(x1 - w * 0.75)),
    Math.min(1000, Math.round(y2 + h * 0.45)),
    Math.min(1000, Math.round(x2 + w * 0.75)),
  ];
  if (region[2] - region[0] < 40 || region[3] - region[1] < 40) return null;

  const safeLabel = sanitizeFilename(label || `zoom_${Date.now()}`);
  const dir = getClipVerifyCacheDir();
  await ensureDir(dir);
  const cropPath = path.join(dir, `${safeLabel}_zoom.jpg`);
  await cropNewsClip({
    imagePath,
    box2d: region,
    outPath: cropPath,
    padX: 0,
    padY: 0,
    maxOutWidth,
  });
  const gridMap = await ensureGridOverlayImages([cropPath], { maxWidth: maxOutWidth });
  const gridPath = gridMap.get(path.resolve(cropPath)) || cropPath;
  const buf = await fs.readFile(gridPath);

  // 第一轮：只问标题锚点，先确认这块局部里到底有没有这条新闻
  const prompt = [
    `这张图是 ${paperName}${edition} 版面的一块局部放大图，图上叠加了红色 0~1000 标尺（横轴 x、纵轴 y，只针对这张局部图）。`,
    `目标新闻标题：${headline}`,
    summary ? `摘要：${summary}` : '',
    '',
    '请判断：这块局部里有没有这条新闻？',
    '- 如果只有相邻的其他新闻（例如标题、正文都讲别的事），found 给 false；',
    '- 如果找到了，给出这条新闻（标题+本条正文主体，尽量不含邻条）在本局部图里的矩形 box_local = [ymin,xmin,ymax,xmax]（0~1000），并给出图上读到的印刷标题。',
    '',
    '只输出 JSON：{"found":true|false,"printed_headline":"","box_local":[ymin,xmin,ymax,xmax],"why":"一句话"}',
  ]
    .filter(Boolean)
    .join('\n');

  const { text } = await callVisionLlm({
    systemPrompt: '你是民国报刊版面的精确定位员，只依据图上可见文字判断，严格输出 JSON。',
    temperature: 0.05,
    label: `放大重定位 [${label || headline}]`,
    cfgOverride: buildClipVerifyCfgOverride(),
    contentParts: [
      { type: 'text', text: prompt },
      { type: 'image', mimeType: 'image/jpeg', base64: buf.toString('base64') },
    ],
  });

  const raw = String(text || '').replace(/```(?:json)?/gi, '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed || !parsed.found || !Array.isArray(parsed.box_local) || parsed.box_local.length !== 4) {
    logger.info(`[放大重定位 ${label}] 局部未找到目标，放弃：${(parsed?.why || raw).slice(0, 120)}`);
    return null;
  }

  const [ly1, lx1, ly2, lx2] = parsed.box_local.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)));
  if (ly2 - ly1 < 20 || lx2 - lx1 < 20) {
    logger.info(`[放大重定位 ${label}] 局部框过小，放弃：[${parsed.box_local.join(',')}]`);
    return null;
  }
  const ry1 = region[0];
  const rx1 = region[1];
  const rh = region[2] - region[0];
  const rw = region[3] - region[1];
  const mapped = [
    Math.round(ry1 + (ly1 / 1000) * rh),
    Math.round(rx1 + (lx1 / 1000) * rw),
    Math.round(ry1 + (ly2 / 1000) * rh),
    Math.round(rx1 + (lx2 / 1000) * rw),
  ];
  logger.info(
    `[放大重定位 ${label}] 局部命中「${parsed.printed_headline || ''}」局部框=[${parsed.box_local.join(
      ','
    )}] → 全版框=[${mapped.join(',')}]（原框=[${init.join(',')}]）`
  );
  return { box2d: mapped, printedHeadline: parsed.printed_headline || '', why: parsed.why || '' };
}

function parseJsonObjectLoose(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (!objMatch) return null;
    try {
      return JSON.parse(objMatch[0]);
    } catch {
      return null;
    }
  }
}

const CLIP_TILES_2X2 = [
  { name: 'TL', region: [0, 0, 600, 600] },
  { name: 'TR', region: [0, 400, 600, 1000] },
  { name: 'BL', region: [400, 0, 1000, 600] },
  { name: 'BR', region: [400, 400, 1000, 1000] },
];

/**
 * 高清 2×2 重叠瓦片全版并发搜索：
 * 当整版图太小看不清豆腐块小启事，或局部上下文核查判定目标错位时，将高清原图切为 4 块重叠瓦片（每块 1600px）并发地毯式搜寻。
 */
async function tiledSearchNewsClip({
  enhancedPath,
  item,
  paperName,
  edition,
  cacheDir,
  label,
  cfgOverride,
  reasoningEffort,
}) {
  const safeLabel = sanitizeFilename(label || `${paperName}_${edition}_${item.id}`);
  logger.info(`[2x2 瓦片搜索 ${safeLabel}] 正在对《${paperName}》${edition} 4 块高清重叠瓦片并发搜寻「${item.title}」...`);

  const results = await Promise.all(
    CLIP_TILES_2X2.map(async (tile) => {
      const tilePath = path.join(cacheDir, `${safeLabel}_tile_${tile.name}.jpg`);
      try {
        await renderRegionOverlay({
          imagePath: enhancedPath,
          alreadyEnhanced: true,
          region: tile.region,
          outPath: tilePath,
          maxWidth: 1600,
          gridStep: 100,
        });
        const buf = await fs.readFile(tilePath);
        const prompt = [
          `这是《${paperName}》${edition} 版面的一个高清局部瓦片（叠加了红色 0~1000 标尺网格，仅针对当前局部图）。`,
          '请仔细搜寻下面这条新闻/启事是否出现在这张局部图中：',
          `- 条目标题（现代汉语概括，原报为繁体竖排）：${item.title}`,
          `- 内容摘要：${item.summary || '（未提供）'}`,
          '',
          '注意：',
          '1. 民国报纸竖排右起左行：大字标题在最右侧，正文小字紧贴标题左侧（广告/启事常为独立边框或竖条）。',
          '2. 语义匹配原则：待查标题/摘要是现代汉语概括或多报综合，可能含个别 OCR 形近错字或他报细节；只要本局部图出现同一核心人物/核心事件/核心机构的对应报道或公告即算命中（found=true）。仅当人物、机构与事件完全无关（或明显是同商号毫不相干的另一类事项，如把“大廉价卖药”冒充“股东创立会”）时才填 found=false。',
          '3. 若目标新闻的主体或完整内容确实出现在本局部图中，给出它在**本局部图**上的坐标 box_local = [ymin, xmin, ymax, xmax]（0~1000），完整包住大标题和正文主体；否则 found 填 false。',
          '',
          '只输出严格 JSON：{"found":true|false,"confidence":0.0,"printed_headline":"图上实际繁体标题","box_local":[ymin,xmin,ymax,xmax],"reason":"一句话"}',
        ].join('\n');

        const { text } = await callVisionLlm({
          systemPrompt: '你是民国报纸高清定位专家，只根据图上清晰可见的真实文字判断，严格输出合法 JSON。',
          temperature: 0.05,
          label: `瓦片搜索 [${safeLabel} ${tile.name}]`,
          cfgOverride,
          reasoningEffort,
          contentParts: [
            { type: 'text', text: prompt },
            { type: 'image', mimeType: 'image/jpeg', base64: buf.toString('base64') },
          ],
        });

        const parsed = parseJsonObjectLoose(text);
        if (
          parsed?.found &&
          Array.isArray(parsed.box_local) &&
          parsed.box_local.length === 4 &&
          parsed.box_local.every((n) => Number.isFinite(Number(n)))
        ) {
          const fullBox = mapLocalToFull(tile.region, parsed.box_local);
          if (fullBox[2] - fullBox[0] >= 18 && fullBox[3] - fullBox[1] >= 18) {
            return {
              tile: tile.name,
              confidence: Number.isFinite(Number(parsed.confidence)) ? Number(parsed.confidence) : 0.6,
              printedHeadline: String(parsed.printed_headline || '').trim(),
              coreBox: fullBox,
              reason: String(parsed.reason || '').trim(),
            };
          }
        }
      } catch (err) {
        logger.warn(`[2x2 瓦片搜索 ${safeLabel} ${tile.name}] 失败：${err.message}`);
      }
      return null;
    })
  );

  const hits = results.filter(Boolean).sort((a, b) => b.confidence - a.confidence);
  if (!hits.length) {
    logger.info(`[2x2 瓦片搜索 ${safeLabel}] 4 块瓦片均未找到目标新闻`);
    return null;
  }
  const best = hits[0];
  logger.info(
    `[2x2 瓦片搜索 ${safeLabel}] 命中瓦片 ${best.tile} (conf=${best.confidence.toFixed(2)}) 原题=「${
      best.printedHeadline || '-'
    }」全版框=[${best.coreBox.join(',')}]`
  );
  return best;
}

/**
 * 可视化上下文画框精定位（Visual-In-Context Refinement）：
 * 把候选框画在大幅外扩的高清上下文局部图上（带 0~1000 红网格），让视觉模型眼见为实精准重标 core_box；
 * 若结果紧贴非版边视窗边界（说明长报道跨栏超出当前视窗），自动扩大视窗续追一次。
 */
async function refineClipInContext({
  enhancedPath,
  initBox,
  item,
  paperName,
  edition,
  cacheDir,
  label,
  cfgOverride,
  reasoningEffort,
  roundTag = 'r1',
  allowExpandFollowup = true,
  regionScale = 1.15,
}) {
  const safeLabel = sanitizeFilename(label || `${paperName}_${edition}_${item.id}`);
  const region = buildContextRegion(initBox, { scale: regionScale });
  const initLocal = mapFullToLocal(region, initBox);
  const ctxPath = path.join(cacheDir, `${safeLabel}_ctx_${roundTag}.jpg`);

  await renderRegionOverlay({
    imagePath: enhancedPath,
    alreadyEnhanced: true,
    region,
    outPath: ctxPath,
    maxWidth: 1800,
    minWidth: 1200,
    gridStep: 100,
    boxes: [{ box: initLocal, color: 'blue', label: 'CURRENT' }],
  });

  const buf = await fs.readFile(ctxPath);
  const prompt = [
    `这是《${paperName}》${edition} 的高清放大局部图（已叠加红色 0~1000 标尺网格；蓝色矩形框 CURRENT 是上一轮候选范围）。`,
    '目标新闻信息：',
    `- 条目标题（现代汉语概括，原报为繁体竖排）：${item.title}`,
    `- 内容摘要：${item.summary || '（未提供）'}`,
    '',
    '请在这张高清局部图里，眼见为实地完成精确核查与框选：',
    '1. 先确认目标新闻是否出现在这张局部图中：待定位标题/摘要是现代汉语概括或多报汇总，可能含少量 OCR 错字或他报细节，只要局部图中有**同一核心人物/事件/机构**的对应报道或公告（例如“开始办公”对应“清理处广告第X号”，或同战事不同电讯角度）即视为命中！仅当整张局部图里完全没有相关事件/机构（全部是无关报道）时，才将 found 填 false、status 填 "wrong_target"。',
    '2. 如果找到了目标新闻，请忽略不准的蓝框，对照红色 0~1000 网格刻度，直接给出能**完整覆盖目标新闻（大字标题 + 副标题 + 本条全部正文主体）**的精确矩形 core_box_local = [ymin, xmin, ymax, xmax]：',
    '   - 民国报竖排右起左行：大字标题在最右，正文小字紧贴标题左侧；请确保右侧完整包住大字标题最右一列（宁可略宽 10 格，绝不切半个标题字！），左侧完整包住本条正文最后一列，上下完整包住标题字头与正文底行。',
    '   - 只需框住目标新闻主体本身（不要把明显属于上下/左右其他独立新闻的大块内容包进 core_box_local；后续程序会自动围绕 core_box 对称外扩安全留白并保证目标居中）。',
    '',
    '只输出严格 JSON：{"found":true|false,"printed_headline":"图上实际繁体原标题","core_box_local":[ymin,xmin,ymax,xmax],"status":"good"|"adjusted"|"wrong_target","reason":"一句话说明"}',
  ].join('\n');

  const { text } = await callVisionLlm({
    systemPrompt: '你是民国历史报纸高精度视觉定位专家，必须根据图中清晰可见的文字和红色网格精确读数，只输出合法 JSON。',
    temperature: 0.05,
    label: `上下文精定位 [${safeLabel} ${roundTag}]`,
    cfgOverride,
    reasoningEffort,
    contentParts: [
      { type: 'text', text: prompt },
      { type: 'image', mimeType: 'image/jpeg', base64: buf.toString('base64') },
    ],
  });

  const parsed = parseJsonObjectLoose(text);
  if (
    !parsed ||
    !parsed.found ||
    String(parsed.status || '').toLowerCase() === 'wrong_target' ||
    !Array.isArray(parsed.core_box_local) ||
    parsed.core_box_local.length !== 4 ||
    parsed.core_box_local.some((n) => !Number.isFinite(Number(n)))
  ) {
    logger.info(
      `[上下文精定位 ${safeLabel} ${roundTag}] 判定局部未命中/错目标：${String(parsed?.reason || 'parse_failed').slice(0, 120)}`
    );
    return {
      found: false,
      wrongTarget: true,
      reason: String(parsed?.reason || 'not_found').trim(),
    };
  }

  const localBox = normalizeBox2d(parsed.core_box_local);
  const fullCore = mapLocalToFull(region, localBox);
  const printedHeadline = String(parsed.printed_headline || '').trim();
  logger.info(
    `[上下文精定位 ${safeLabel} ${roundTag}] 命中「${printedHeadline || '-'}」status=${parsed.status || 'adjusted'} | core=[${fullCore.join(
      ','
    )}]（原=[${normalizeBox2d(initBox).join(',')}]）`
  );

  // 若精定位框紧贴局部视窗非版边一侧，说明长报道可能延伸出当前视窗，自动扩大视窗续追 1 轮
  const hugsNonPageEdge =
    (localBox[0] <= 38 && region[0] > 5) ||
    (localBox[1] <= 38 && region[1] > 5) ||
    (localBox[2] >= 962 && region[2] < 995) ||
    (localBox[3] >= 962 && region[3] < 995);

  if (allowExpandFollowup && hugsNonPageEdge) {
    logger.info(`[上下文精定位 ${safeLabel}] 检测到新闻主体触及局部视窗边界，扩大视窗续追 1 轮...`);
    const expanded = await refineClipInContext({
      enhancedPath,
      initBox: fullCore,
      item,
      paperName,
      edition,
      cacheDir,
      label,
      cfgOverride,
      reasoningEffort,
      roundTag: `${roundTag}_expand`,
      allowExpandFollowup: false,
      regionScale: 1.45,
    });
    if (expanded.found && expanded.coreBox) {
      return expanded;
    }
  }

  return {
    found: true,
    wrongTarget: false,
    printedHeadline,
    coreBox: fullCore,
    status: String(parsed.status || 'adjusted').trim(),
    reason: String(parsed.reason || '').trim(),
  };
}

/**
 * 双框可视化终审（Visual Sanity Check）：
 * 将最终裁剪框 FINAL_CROP（绿框）与核心主体框 CORE（蓝框）同时画在高清上下文图上，
 * 验收三条核心标准：① 目标新闻无误；② 标题与正文主体完整落在绿框内不切字；③ 目标主体位于绿框中心位置。
 */
async function visualSanityCheckClip({
  enhancedPath,
  coreBox,
  frameBox,
  item,
  paperName,
  edition,
  cacheDir,
  label,
  cfgOverride,
  reasoningEffort,
}) {
  const safeLabel = sanitizeFilename(label || `${paperName}_${edition}_${item.id}`);
  const region = buildContextRegion(frameBox, { scale: 1.05 });
  const coreLocal = mapFullToLocal(region, coreBox);
  const frameLocal = mapFullToLocal(region, frameBox);
  const checkPath = path.join(cacheDir, `${safeLabel}_sanity.jpg`);

  await renderRegionOverlay({
    imagePath: enhancedPath,
    alreadyEnhanced: true,
    region,
    outPath: checkPath,
    maxWidth: 1800,
    minWidth: 1200,
    gridStep: 100,
    boxes: [
      { box: frameLocal, color: 'green', label: 'FINAL_CROP' },
      { box: coreLocal, color: 'blue', label: 'CORE' },
    ],
  });

  const buf = await fs.readFile(checkPath);
  const prompt = [
    `这是《${paperName}》${edition} 的高清局部图。绿色粗框 FINAL_CROP 是即将输出的最终新闻截图范围，蓝色框 CORE 是识别出的目标新闻主体区域。`,
    `目标新闻：${item.title}`,
    `摘要：${item.summary || '（未提供）'}`,
    '',
    '请做最终质量验收（我们不要求把邻条抠死，允许绿框稍微大一点带出周边上下文，核心要求只有三条）：',
    '1. 绿框内确实包含目标新闻或其同源对应报道/公告（允许标题为现代汉语改写或正文略有详略差异；仅当绿框里明显是完全无关的其他新闻/广告时，wrong_target 才填 true）；',
    '2. 目标新闻的大字标题和正文主体都**完整落在绿框内部**（没有标题被切半截或大段正文漏在绿框外）；',
    '3. 目标新闻主体大致位于**绿框中心位置**（没有严重偏在一角）。',
    '',
    '如果全部满足，pass 填 true。如果有遗漏、切字或严重偏心，pass 填 false，并对照图中 0~1000 红色网格在 core_box_local 中给出修正后的目标新闻主体框。',
    '只输出严格 JSON：{"pass":true|false,"wrong_target":false,"centered":true|false,"fully_covered":true|false,"core_box_local":[ymin,xmin,ymax,xmax],"reason":"一句话"}',
  ].join('\n');

  const { text } = await callVisionLlm({
    systemPrompt: '你是民国报纸截图质检员，只根据图中绿框与文字真实位置判断，严格输出合法 JSON。',
    temperature: 0.05,
    label: `双框终审 [${safeLabel}]`,
    cfgOverride,
    reasoningEffort,
    contentParts: [
      { type: 'text', text: prompt },
      { type: 'image', mimeType: 'image/jpeg', base64: buf.toString('base64') },
    ],
  });

  const parsed = parseJsonObjectLoose(text);
  if (!parsed) {
    return { pass: false, wrongTarget: false, centered: false, fullyCovered: false, correctedCoreBox: null, reason: 'parse_failed' };
  }
  const hasCorrectedBox =
    !parsed.pass &&
    !parsed.wrong_target &&
    Array.isArray(parsed.core_box_local) &&
    parsed.core_box_local.length === 4 &&
    parsed.core_box_local.every((n) => Number.isFinite(Number(n)));

  const res = {
    pass: Boolean(parsed.pass),
    wrongTarget: Boolean(parsed.wrong_target),
    centered: Boolean(parsed.centered),
    fullyCovered: Boolean(parsed.fully_covered),
    correctedCoreBox: hasCorrectedBox ? mapLocalToFull(region, parsed.core_box_local) : null,
    reason: String(parsed.reason || '').trim(),
  };
  logger.info(
    `[双框终审 ${safeLabel}] pass=${res.pass} covered=${res.fullyCovered} centered=${res.centered} wrong=${res.wrongTarget} | ${res.reason}`
  );
  return res;
}

/**
 * 阶段 2.5：为已拆条的新闻条目在原报版面图上定位坐标并裁剪独立区块截图（output/clips/<date>/）
 * 新版架构：
 * 1) 强视觉模型（优先 CLIP_LOCATE_* / CLIP_VERIFY_*）2200px 全版高清定位
 * 2) 高清上下文画框精修（Visual-In-Context Refinement，含超长报道边界续追）
 * 3) 漏检或错位自动触发 2×2 高清重叠瓦片全版并发搜寻（确实不在本版则诚实跳过，不切假图）
 * 4) 居中覆盖安全裁切（computeCenteredCoverageBox：完整覆盖、宁大勿缺、新闻主体居中）
 * 5) 双框所见即所得视觉终审（FINAL_CROP 绿框 + CORE 蓝框）
 * @param {string} date
 * @param {{ force?: boolean, onlySelected?: boolean, itemIds?: string[], concurrency?: number }} options
 */
export async function locateDateNewsClips(date, options = {}) {
  const existing = await loadDateNewsItems(date);
  if (!existing || !Array.isArray(existing.items) || existing.items.length === 0) {
    throw new Error(`尚未解析 ${date} 的新闻条目，请先执行「AI 拆条与重要度评分」。`);
  }

  const outputDir = getOutputDir();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  if (!(await fileExists(metaPath))) {
    throw new Error(`未找到 ${date} 的元数据文件（${metaPath}）。`);
  }
  const meta = await readJson(metaPath);
  const pageImageMap = new Map();
  for (const p of meta.papers || []) {
    if (!p?.paper_name || !p?.image_path) continue;
    pageImageMap.set(`${p.paper_name}::${p.edition || '第1版'}`, p.image_path);
  }

  const clipsDir = path.join(outputDir, 'clips', date);
  const onlySelected = Boolean(options.onlySelected);
  const onlyItemIds = Array.isArray(options.itemIds) && options.itemIds.length
    ? new Set(options.itemIds.map((v) => String(v).trim()))
    : null;
  const force = Boolean(options.force);
  const items = existing.items.map((it) => ({
    ...it,
    sources: Array.isArray(it.sources) ? it.sources.map((s) => ({ ...s })) : [],
  }));

  const pageGroups = new Map();
  let skippedCount = 0;

  for (const item of items) {
    if (onlySelected && !item.selected) continue;
    if (onlyItemIds && !onlyItemIds.has(String(item.id))) continue;
    for (let sIdx = 0; sIdx < item.sources.length; sIdx += 1) {
      const src = item.sources[sIdx];
      const pageKey = `${src.paper_name}::${src.edition || '第1版'}`;
      const imagePath = pageImageMap.get(pageKey);
      if (!imagePath || !(await fileExists(imagePath))) continue;

      if (!force && src.clip_file && (await fileExists(path.join(clipsDir, src.clip_file)))) {
        skippedCount += 1;
        continue;
      }

      if (!pageGroups.has(pageKey)) {
        pageGroups.set(pageKey, {
          paperName: src.paper_name,
          edition: src.edition || '第1版',
          imagePath,
          entries: [],
        });
      }
      pageGroups.get(pageKey).entries.push({ item, sourceIdx: sIdx, source: src });
    }
  }

  if (pageGroups.size === 0) {
    return { date, locatedCount: 0, skippedCount, itemsData: existing };
  }

  const gridMap = await ensureGridOverlayImages(
    Array.from(pageGroups.values()).map((g) => g.imagePath),
    { maxWidth: Number(process.env.GRID_VISION_MAX_WIDTH) || 2200 }
  );

  const verifyCacheDir = getClipVerifyCacheDir();
  await ensureDir(verifyCacheDir);
  const locateCfgOverride = buildClipLocateCfgOverride();
  const verifyCfgOverride = buildClipVerifyCfgOverride() || locateCfgOverride;
  const reasoningEffort = getClipReasoningEffort();
  const verifyEnabled = process.env.NEWS_CLIP_VERIFY !== '0';
  const tileFallbackEnabled = process.env.NEWS_CLIP_TILE_FALLBACK !== '0';

  const groups = Array.from(pageGroups.values());
  const pageConcurrency = Math.max(1, Math.min(4, Number(options.concurrency) || 3));
  const itemConcurrency = Math.max(1, Math.min(4, Number(process.env.NEWS_CLIP_ITEM_CONCURRENCY) || 3));
  let cursor = 0;
  let locatedCount = 0;
  let notFoundCount = 0;

  const workers = Array.from({ length: Math.min(pageConcurrency, groups.length) }, async () => {
    while (cursor < groups.length) {
      const group = groups[cursor++];
      const absImage = path.resolve(group.imagePath);
      const gridPath = gridMap.get(absImage);
      if (!gridPath) continue;

      const enhanced = await ensureEnhancedScan(group.imagePath);
      const dims = await getImageDimensions(enhanced.path);
      const gridB64 = (await fs.readFile(gridPath)).toString('base64');
      const prompt = buildLocatePageItemsPrompt({
        date,
        paperName: group.paperName,
        edition: group.edition,
        entries: group.entries,
      });

      logger.info(
        `[阶段 2.5 定位裁剪] 正在定位 ${date} 《${group.paperName}》${group.edition} 上的 ${group.entries.length} 条新闻块（模型=${
          locateCfgOverride?.model || process.env.LLM_MODEL || 'default'
        }）...`
      );

      let located = [];
      try {
        const { text } = await callVisionLlm({
          systemPrompt: '你是精确的民国报刊坐标标定员，请严格对照图中红色 x/y 刻度读数，只输出合法 JSON 数组。',
          temperature: 0.05,
          label: `版块定位 [${date} 《${group.paperName}》${group.edition}]`,
          cfgOverride: locateCfgOverride,
          reasoningEffort,
          contentParts: [
            { type: 'text', text: prompt },
            { type: 'image', mimeType: 'image/jpeg', base64: gridB64 },
          ],
        });
        located = parseLocateJson(text);
      } catch (err) {
        logger.warn(`[阶段 2.5 定位裁剪] ${date} 《${group.paperName}》${group.edition} 整版定位失败：${err.message}`);
      }
      const byId = new Map(located.map((r) => [r.id, r]));

      let entryCursor = 0;
      const entryWorkers = Array.from({ length: Math.min(itemConcurrency, group.entries.length) }, async () => {
        while (entryCursor < group.entries.length) {
          const entry = group.entries[entryCursor++];
          const debugLabel = `${date}_${entry.item.id}_${entry.sourceIdx}`;
          const loc = byId.get(entry.item.id);
          let coreBox = null;
          let printedHeadline = loc?.printed_headline || loc?.matched_headline || '';
          let usedTile = false;
          let notFoundReason = '';

          if (loc?.found && Array.isArray(loc.box_2d) && loc.box_2d.length === 4) {
            const peerBoxes = located
              .filter((r) => r.id !== entry.item.id && r.found && Array.isArray(r.box_2d))
              .map((r) => r.box_2d);
            coreBox = refineVerticalNewsBox(loc.box_2d, loc.headline_box, peerBoxes);
          }

          // Stage 2.5a: 整版未命中 → 启动 2×2 高清重叠瓦片全版并发搜索
          if (!coreBox && tileFallbackEnabled) {
            const hit = await tiledSearchNewsClip({
              enhancedPath: enhanced.path,
              item: entry.item,
              paperName: group.paperName,
              edition: group.edition,
              cacheDir: verifyCacheDir,
              label: debugLabel,
              cfgOverride: verifyCfgOverride,
              reasoningEffort,
            });
            if (hit) {
              coreBox = hit.coreBox;
              if (hit.printedHeadline) printedHeadline = hit.printedHeadline;
              usedTile = true;
            } else {
              notFoundReason = '整版与 2x2 高清瓦片均未找到目标新闻';
            }
          }

          // Stage 2: 可视化上下文画框精修（含超长报道边界续追）
          if (verifyEnabled && coreBox) {
            try {
              let refineRes = await refineClipInContext({
                enhancedPath: enhanced.path,
                initBox: coreBox,
                item: entry.item,
                paperName: group.paperName,
                edition: group.edition,
                cacheDir: verifyCacheDir,
                label: debugLabel,
                cfgOverride: verifyCfgOverride,
                reasoningEffort,
                roundTag: 'r1',
              });

              if (!refineRes.found && !usedTile && tileFallbackEnabled) {
                logger.info(`[阶段 2.5 定位裁剪] ${debugLabel} 上下文核查判定错目标，启动 2x2 高清瓦片全版重搜...`);
                const hit = await tiledSearchNewsClip({
                  enhancedPath: enhanced.path,
                  item: entry.item,
                  paperName: group.paperName,
                  edition: group.edition,
                  cacheDir: verifyCacheDir,
                  label: debugLabel,
                  cfgOverride: verifyCfgOverride,
                  reasoningEffort,
                });
                if (hit) {
                  usedTile = true;
                  coreBox = hit.coreBox;
                  if (hit.printedHeadline) printedHeadline = hit.printedHeadline;
                  refineRes = await refineClipInContext({
                    enhancedPath: enhanced.path,
                    initBox: coreBox,
                    item: entry.item,
                    paperName: group.paperName,
                    edition: group.edition,
                    cacheDir: verifyCacheDir,
                    label: debugLabel,
                    cfgOverride: verifyCfgOverride,
                    reasoningEffort,
                    roundTag: 'r2_tile',
                  });
                } else {
                  coreBox = null;
                  notFoundReason = refineRes.reason || '上下文核查与 2x2 瓦片均未找到目标新闻';
                }
              } else if (!refineRes.found && usedTile) {
                coreBox = null;
                notFoundReason = refineRes.reason || '2x2 瓦片命中候选在高清上下文复核中判定不匹配';
              }

              if (refineRes?.found && refineRes.coreBox) {
                coreBox = refineRes.coreBox;
                if (refineRes.printedHeadline) printedHeadline = refineRes.printedHeadline;
              }
            } catch (err) {
              logger.warn(`[上下文精定位] ${debugLabel} 异常，保留当前框继续：${err.message}`);
            }
          }

          if (!coreBox) {
            notFoundCount += 1;
            logger.warn(
              `[定位未命中] ${date} ${entry.item.id} (${group.paperName}${group.edition})「${entry.item.title}」：${
                notFoundReason || '版面未找到对应报道'
              }，跳过错误裁剪`
            );
            entry.source.clip_status = 'not_found';
            entry.source.clip_note = notFoundReason || '版面未找到对应报道';
            if (force) {
              delete entry.source.box_2d;
              delete entry.source.core_box;
              delete entry.source.core_in_clip;
              delete entry.source.clip_file;
              delete entry.source.clip_url;
              entry.source.clip_verified = false;
            }
            continue;
          }

          // Stage 3: 居中覆盖安全裁切（完整覆盖 + 宁大勿缺 + 目标严格居中）
          let framing = computeCenteredCoverageBox(coreBox, {
            imgWidth: dims.width,
            imgHeight: dims.height,
          });

          // Stage 4: 双框所见即所得视觉终审
          let sanity = null;
          if (verifyEnabled) {
            try {
              sanity = await visualSanityCheckClip({
                enhancedPath: enhanced.path,
                coreBox,
                frameBox: framing.frameBox,
                item: entry.item,
                paperName: group.paperName,
                edition: group.edition,
                cacheDir: verifyCacheDir,
                label: debugLabel,
                cfgOverride: verifyCfgOverride,
                reasoningEffort,
              });

              if (!sanity.pass && sanity.wrongTarget && !usedTile && tileFallbackEnabled) {
                const hit = await tiledSearchNewsClip({
                  enhancedPath: enhanced.path,
                  item: entry.item,
                  paperName: group.paperName,
                  edition: group.edition,
                  cacheDir: verifyCacheDir,
                  label: `${debugLabel}_rescue`,
                  cfgOverride: verifyCfgOverride,
                  reasoningEffort,
                });
                if (hit) {
                  usedTile = true;
                  const reRefined = await refineClipInContext({
                    enhancedPath: enhanced.path,
                    initBox: hit.coreBox,
                    item: entry.item,
                    paperName: group.paperName,
                    edition: group.edition,
                    cacheDir: verifyCacheDir,
                    label: `${debugLabel}_rescue`,
                    cfgOverride: verifyCfgOverride,
                    reasoningEffort,
                    roundTag: 'r3_rescue',
                  });
                  if (reRefined.found && reRefined.coreBox) {
                    coreBox = reRefined.coreBox;
                    if (reRefined.printedHeadline) printedHeadline = reRefined.printedHeadline;
                    framing = computeCenteredCoverageBox(coreBox, {
                      imgWidth: dims.width,
                      imgHeight: dims.height,
                    });
                    sanity = await visualSanityCheckClip({
                      enhancedPath: enhanced.path,
                      coreBox,
                      frameBox: framing.frameBox,
                      item: entry.item,
                      paperName: group.paperName,
                      edition: group.edition,
                      cacheDir: verifyCacheDir,
                      label: `${debugLabel}_rescue`,
                      cfgOverride: verifyCfgOverride,
                      reasoningEffort,
                    });
                  }
                }
              } else if (!sanity.pass && sanity.correctedCoreBox) {
                coreBox = sanity.correctedCoreBox;
                framing = computeCenteredCoverageBox(coreBox, {
                  imgWidth: dims.width,
                  imgHeight: dims.height,
                });
                logger.info(
                  `[双框终审修正 ${debugLabel}] 更新 core=[${coreBox.join(',')}] -> frame=[${framing.frameBox.join(',')}]`
                );
              }
            } catch (err) {
              logger.warn(`[双框终审] ${debugLabel} 异常，保留居中安全框继续：${err.message}`);
            }
          }

          // Stage 5: 高清无损裁剪落盘
          const clipFile = `${entry.item.id}_${entry.sourceIdx}.jpg`;
          const outPath = path.join(clipsDir, clipFile);
          try {
            const cropped = await cropNewsClip({
              imagePath: enhanced.path,
              alreadyEnhanced: true,
              box2d: framing.frameBox,
              outPath,
              padX: 0,
              padY: 0,
            });
            entry.source.box_2d = cropped.box2d;
            entry.source.core_box = coreBox;
            entry.source.core_in_clip = framing.coreInClip;
            if (printedHeadline) entry.source.printed_headline = printedHeadline;
            entry.source.clip_file = clipFile;
            entry.source.clip_url = `/clips/${date}/${clipFile}`;
            entry.source.clip_status = 'ok';
            entry.source.clip_verified = Boolean(sanity?.pass);
            entry.source.clip_method = usedTile ? 'v2_tiled_centered' : 'v2_context_centered';
            delete entry.source.clip_note;
            locatedCount += 1;
            logger.info(
              `[裁剪完成 ${debugLabel}] core=[${coreBox.join(',')}] frame=[${cropped.box2d.join(',')}] centerOffset=(${
                framing.centerOffset.x
              },${framing.centerOffset.y})‰ verified=${Boolean(sanity?.pass)}`
            );
          } catch (err) {
            logger.warn(`裁剪 ${entry.item.id} (${group.paperName}${group.edition}) 失败：${err.message}`);
          }
        }
      });

      await Promise.all(entryWorkers);
    }
  });

  await Promise.all(workers);

  // 同版不同条目 box_2d 重叠度自检（防止两张卡片误切同一区域）
  const boxIoU = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 4 || b.length !== 4) return 0;
    const y1 = Math.max(a[0], b[0]);
    const x1 = Math.max(a[1], b[1]);
    const y2 = Math.min(a[2], b[2]);
    const x2 = Math.min(a[3], b[3]);
    const inter = Math.max(0, y2 - y1) * Math.max(0, x2 - x1);
    if (inter <= 0) return 0;
    const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
    const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
    return inter / (areaA + areaB - inter);
  };
  const selectedForCheck = items.filter((it) => !onlySelected || it.selected);
  for (let i = 0; i < selectedForCheck.length; i += 1) {
    for (let j = i + 1; j < selectedForCheck.length; j += 1) {
      for (const sa of selectedForCheck[i].sources || []) {
        for (const sb of selectedForCheck[j].sources || []) {
          if (sa.paper_name === sb.paper_name && (sa.edition || '') === (sb.edition || '')) {
            const iou = boxIoU(sa.core_box || sa.box_2d, sb.core_box || sb.box_2d);
            if (iou > 0.65) {
              logger.warn(
                `[切片重叠告警] ${date} 《${sa.paper_name}》${sa.edition || ''} 条目「${selectedForCheck[i].title}」与「${selectedForCheck[j].title}」主体区域高度重叠 (IoU=${iou.toFixed(2)})`
              );
            }
          }
        }
      }
    }
  }

  const updated = {
    date: existing.date || date,
    minguo_date: existing.minguo_date || '',
    transcript_updated_at: existing.transcript_updated_at || null,
    model: existing.model || null,
    provider: existing.provider || null,
    updated_at: new Date().toISOString(),
    items,
  };
  await writeJsonAtomic(getNewsItemsPath(date), updated);
  const retentionDays = Number(process.env.CLIP_CACHE_RETENTION_DAYS ?? 7);
  const prunedCount = await pruneStaleCacheFiles(verifyCacheDir, retentionDays);
  if (prunedCount > 0) {
    logger.info(`[阶段 2.5 定位裁剪] 已自动清理 ${prunedCount} 张超过 ${retentionDays} 天的临时送检图`);
  }
  logger.success(
    `[阶段 2.5 定位裁剪] ${date} 完成：新裁剪 ${locatedCount} 个新闻块（复用跳过 ${skippedCount} 个，版面未命中跳过 ${notFoundCount} 个）`
  );

  return {
    date,
    locatedCount,
    skippedCount,
    notFoundCount,
    itemsData: { path: getNewsItemsPath(date), ...updated },
  };
}

function formatSelectedItemsForDigest(items) {
  return items
    .map((item, idx) => {
      const srcStr =
        Array.isArray(item.sources) && item.sources.length > 0
          ? item.sources.map((s) => `《${s.paper_name}》${s.edition || '第1版'}`).join('、')
          : '出处见原报';
      return `${idx + 1}. [${item.category} | 重要度 ${item.importance}/5] ${item.title}（出处：${srcStr}）\n   事实摘要：${item.summary}`;
    })
    .join('\n\n');
}

const DEFAULT_DIGEST_SYSTEM_PROMPT = [
  '你是《百年前的今天》栏目的资深新闻主笔，严格采用《新闻联播》式的正式新闻播报体裁，以客观、庄重、简练、准确的标准书面语撰写当日百年前的重大历史新闻与经济民生动态。',
  '写作铁律：',
  '1. **《新闻联播》正式新闻体与事件直述（最高优先级）**：',
  '   - 每条新闻必须直接以事件当事方（人物、部队、政府部门、银行、机构、商号）为主语，写清“何人/何机构在何地发生了何事、采取何举措或取得何进展”，讲清时间、地点、行动与关键数据；',
  '   - **严禁**出现“《XX报》第X版报道/载/刊……”“据《XX报》第X版消息”“该版记载”“内容涉及……”“……等事件”等目录式转述腔，报刊来源一律只用半角/全角括号附于句末，格式严格为：`（《报纸名》第X版）`。',
  '   - 反例：《大公报》第2版报道了孙传芳赴济南以及汉口罢工的相关事宜。',
  '   - 正例：孙传芳七日抵达济南会晤张宗昌，双方就合力应对北伐军战事进行军事磋商（《申报》第3版）；汉口租界工人举行罢工，期间发生外人开枪致工人伤亡事件（《晨报》第2版）。',
  '2. **权威庄重，零点评、零对比、零煽情**：',
  '   - 保持国家台正式新闻的克制口吻，**严禁**制造地域或议题对比（如“一边…一边…”“北方打仗而上海却…”“反差感”“歌舞升平”等），严禁网络热词、口语化感叹或编者元评论（如“写得很具体”“可见当时…”“站在历史十字路口”等）。',
  '3. **重大政军外交与金融商业民生并重，民生/广告须占足比例**：时政、军事、外交要闻与银行公告、工商金融、社会民生事实均应客观并列；每日要闻中金融商业、社会民生、广告物价类合计不少于 2 条，且占当日要闻不低于 40%，不得让政军外交占满版面；民生/商业条目要写足价格、期限、数量、折扣、地址等具体数字。**若输入所选条目中此类事实不足，按实际所选如实成稿，不得虚构补足**。',
  '4. **严格忠实已选定条目，绝不杜撰**：仅依据输入核定的条目事实与出处进行编排，逐条覆盖所选条目，不遗漏也不增补未见于材料的细节或虚构报纸版次；正文中不出现“[?]”或校对说明。',
].join('\n');

const DEFAULT_DIGEST_USER_PROMPTS = {
  xiaohongshu: [
    '请严格仅根据下方提供的 {{date}}{{minguoDateLabel}} {{papersLabel}} 已核定事实材料，按《新闻联播》正式新闻通稿规范撰写一篇《百年前的今天》每日新闻公报：',
    '请严格使用如下 Markdown 小节标题与顺序输出：',
    '### 3个备选推文标题',
    '（仅输出 1. 2. 3. 共3行正式新闻标题，第1条作核心主标题，不超过22字；直接陈述当日核心人/事/决策/数据，采用庄重书面语，严禁煽情词、对比句式或空泛大词）',
    '### 卷首导语',
    '（采用新闻联播提要口吻，平实凝练综述当日2~3项核心动态与要闻，直接以当事方为主语，严禁出现“今日各报刊载……”或对比句式，不超过85字；须至少包含 1 项民生、商业或广告动态，若所选材料确无此类，则以实际为准，不虚构）',
    '### 时代背景速览',
    '（以简明客观语言交代当日报道涉及人物的职务身份或相关机构背景，不超过75字，不抒情、不重复导语）',
    '### 今日要闻',
    '（按输入所选条目顺序逐条写成正式新闻短讯：每条配简洁新闻小标题，正文直接陈述“何人/何机构在何地发生了何事”，严禁“某报几版报道了某事”或“内容涉及……”，每条不超过95字，仅在句末用括号标明出处 `（《报纸名》第X版）`；其中金融商业/社会民生/广告物价类应不少于 2 条，须写足价格、期限、数量等具体数字；若所选条目确不足 2 条，按实际数量如实写，不虚构补足）',
    '### 推荐配图顺序与话题标签',
    '（列出建议配图对应的《报纸名》第X版及条目名称，附 #百年前的今天 等 5~8 个事实向标签）',
    '### 封面关键词',
    '（仅输出1行纯文本，不要加反引号或引号，用“ · ”分隔2个当天独有的具体4~6字实词，例如：英对华宣言 · 奉军南下入豫，禁用空泛大词或对比词）',
  ].join('\n'),
  x: [
    '请严格仅根据下方提供的 {{date}}{{minguoDateLabel}} {{papersLabel}} 已核定事实材料，按《新闻联播》正式新闻通稿规范撰写一篇适合发布为 X (Twitter) 长文的《百年前的今天》每日新闻公报：',
    '请严格使用如下 Markdown 小节标题与顺序输出：',
    '### 3个备选推文标题',
    '（仅输出 1. 2. 3. 共3行正式新闻标题，第1条作长文主标题；庄重概括当日2~3项核心政军、外交或金融民生事实，严禁对比反差句式或空泛大词）',
    '### 卷首导语',
    '（采用新闻联播提要口吻，平实直陈当日2~4项主要动态，以事件当事方为主语，不写“今日各报载……”之类转述套话，不加价值评判；须至少包含 1 项民生、商业或广告动态）',
    '### 时代背景速览',
    '（纯事实补充当日见报主要人物职务与涉事机构背景，避免重复卷首导语）',
    '## 一、今日要闻',
    '（按输入所选条目顺序逐条写成完整清晰的正式新闻段落，每条配简明新闻小标题；写清人物、时间、地点、行动、电文或公告内容与关键数字，每条 60~140 字，严禁“《XX报》第X版载/报道……”“内容涉及……”“……等事件”，出处仅以括号附在句末：`（《报纸名》第X版）`；金融商业/社会民生/广告物价类应不少于 2 条，须写足价格、期限、数量等具体数字；若所选条目确不足 2 条，按实际数量如实写，不虚构补足）',
    '## 二、其余简讯与社会公告',
    '（如材料中仍有补充简讯、地方专电或商号启事，直接以正式新闻体陈述并于句末附 `（《报纸名》第X版）`；若所选条目已全部在上方写完，可省略本节）',
    '### 封面关键词',
    '（仅输出1行纯文本，不要加反引号或引号，用“ · ”分隔2个当天独有的具体实词，每词4~6字，例如：英对华宣言 · 奉军南下入豫）',
  ].join('\n'),
};

export function normalizeDigestStyle(style) {
  return style === 'x' ? 'x' : 'xiaohongshu';
}

function getPromptConfigPath() {
  return path.resolve(process.cwd(), process.env.DIGEST_PROMPT_PATH || './data/digest_prompts.json');
}

export function getDefaultDigestPrompts() {
  return {
    systemPrompt: DEFAULT_DIGEST_SYSTEM_PROMPT,
    userPrompts: { ...DEFAULT_DIGEST_USER_PROMPTS },
    defaultMaxImages: 8,
    defaultTemperature: 0.3,
  };
}

export async function loadDigestPromptConfig() {
  const defaults = getDefaultDigestPrompts();
  const cfgPath = getPromptConfigPath();
  if (!(await fileExists(cfgPath))) {
    return {
      ...defaults,
      isCustomized: false,
      updatedAt: null,
      defaults,
    };
  }
  try {
    const saved = await readJson(cfgPath);
    return {
      systemPrompt:
        typeof saved?.systemPrompt === 'string' && saved.systemPrompt.trim()
          ? saved.systemPrompt
          : defaults.systemPrompt,
      userPrompts: {
        xiaohongshu:
          typeof saved?.userPrompts?.xiaohongshu === 'string' &&
          saved.userPrompts.xiaohongshu.trim()
            ? saved.userPrompts.xiaohongshu
            : defaults.userPrompts.xiaohongshu,
        x:
          typeof saved?.userPrompts?.x === 'string' && saved.userPrompts.x.trim()
            ? saved.userPrompts.x
            : defaults.userPrompts.x,
      },
      defaultMaxImages:
        Number(saved?.defaultMaxImages) >= 1 && Number(saved?.defaultMaxImages) <= 16
          ? Number(saved.defaultMaxImages)
          : defaults.defaultMaxImages,
      defaultTemperature:
        Number.isFinite(Number(saved?.defaultTemperature)) &&
        Number(saved?.defaultTemperature) >= 0 &&
        Number(saved?.defaultTemperature) <= 1.5
          ? Number(saved.defaultTemperature)
          : defaults.defaultTemperature,
      isCustomized: true,
      updatedAt: saved?.updatedAt || null,
      defaults,
    };
  } catch {
    return {
      ...defaults,
      isCustomized: false,
      updatedAt: null,
      defaults,
    };
  }
}

export async function saveDigestPromptConfig(payload = {}) {
  const current = await loadDigestPromptConfig();
  const systemPrompt = String(payload.systemPrompt ?? current.systemPrompt ?? '').trim();
  if (!systemPrompt) {
    throw new Error('System Prompt 不能为空');
  }
  const xiaohongshu = String(
    payload.userPrompts?.xiaohongshu ??
      payload.userPromptXiaohongshu ??
      current.userPrompts.xiaohongshu ??
      ''
  ).trim();
  const x = String(
    payload.userPrompts?.x ?? payload.userPromptX ?? current.userPrompts.x ?? ''
  ).trim();
  if (!xiaohongshu || !x) {
    throw new Error('User Prompt 模板不能为空');
  }
  const defaultMaxImages = Math.max(
    1,
    Math.min(16, Number(payload.defaultMaxImages ?? current.defaultMaxImages) || 8)
  );
  const rawTemp = Number(payload.defaultTemperature ?? current.defaultTemperature);
  const defaultTemperature = Number.isFinite(rawTemp)
    ? Math.max(0, Math.min(1.5, rawTemp))
    : 0.3;

  const toSave = {
    systemPrompt,
    userPrompts: { xiaohongshu, x },
    defaultMaxImages,
    defaultTemperature,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(getPromptConfigPath(), toSave);
  return loadDigestPromptConfig();
}

export async function resetDigestPromptConfig() {
  const cfgPath = getPromptConfigPath();
  if (await fileExists(cfgPath)) {
    await fs.unlink(cfgPath);
  }
  return loadDigestPromptConfig();
}

export function renderDigestPromptTemplate(template, vars = {}) {
  const minguoDate = String(vars.minguoDate || '').trim();
  const minguoDateLabel = minguoDate ? `（${minguoDate}）` : '';
  const paperNames = Array.isArray(vars.paperNames) ? vars.paperNames : [];
  const papersLabel = vars.papersLabel || paperNames.map((n) => `《${n}》`).join('、');
  const map = {
    '{{date}}': String(vars.date || ''),
    '{{minguoDate}}': minguoDate,
    '{{minguoDateLabel}}': minguoDateLabel,
    '{{papersLabel}}': papersLabel,
    '{{event}}': String(vars.event || ''),
    '{{sourceText}}': String(vars.sourceText || ''),
  };
  let out = String(template || '');
  for (const [token, val] of Object.entries(map)) {
    out = out.split(token).join(val);
  }
  return out;
}

export async function previewDigestSelection(date, maxImages = 8) {
  const outputDir = getOutputDir();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  if (!(await fileExists(metaPath))) {
    throw new Error(`未找到 ${date} 的元数据文件，请先抓取该日期报纸。`);
  }
  const meta = await readJson(metaPath);
  const allPapers = Array.isArray(meta.papers) ? meta.papers : [];
  const limit = Math.max(1, Math.min(16, Number(maxImages) || 8));
  const selected = selectBalancedEditions(allPapers, limit);
  const paperNames = [...new Set(selected.map((p) => p.paper_name))];
  const transcript = await loadDateTranscript(date);
  const cachedKeys = new Set((transcript?.pages || []).map((p) => p.key).filter(Boolean));
  const cachedCount = selected.filter((item) => cachedKeys.has(getPageTranscriptKey(item))).length;
  const newsItems = await loadDateNewsItems(date);
  const selectedItemCount = Array.isArray(newsItems?.items)
    ? newsItems.items.filter((it) => it.selected).length
    : 0;
  return {
    date,
    minguoDate: meta.minguo_date || '',
    event: meta.event || '',
    totalAvailable: allPapers.length,
    paperNames,
    selected: selected.map((item) => ({
      paper_name: item.paper_name,
      edition: item.edition || '第1版',
      edition_number: Number(item.edition_number) || 1,
    })),
    transcript: {
      exists: Boolean(transcript),
      path: transcript?.path || null,
      cached_count: cachedCount,
      total_selected: selected.length,
      cached_total_pages: transcript?.pages?.length || 0,
      updated_at: transcript?.updated_at || null,
    },
    news_items: {
      exists: Boolean(newsItems),
      total_count: newsItems?.items?.length || 0,
      selected_count: selectedItemCount,
      updated_at: newsItems?.updated_at || null,
    },
  };
}

export async function saveManualHundredYearsDigest(date, markdownContent, options = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    throw new Error('请提供有效的 YYYY-MM-DD 日期');
  }
  const clean = String(markdownContent || '').trim();
  if (!clean) {
    throw new Error('汇总稿正文不能为空');
  }
  const outputDir = getOutputDir();
  await ensureDir(outputDir);
  const markdownPath = path.join(outputDir, `${date}_百年前的今天_汇总稿.md`);
  const fullContent = `${clean}\n`;
  await fs.writeFile(markdownPath, fullContent, 'utf-8');
  logger.success(`《百年前的今天》手动采纳汇总稿已保存至：${markdownPath}`);

  let xhsCover = null;
  if (generateXhsCover) {
    try {
      xhsCover = await generateXhsCover(date, {
        digestMarkdown: fullContent,
        force: true,
        promptOnly: Boolean(options.skipCoverImage),
      });
    } catch (err) {
      logger.warn(`自动生成小红书封面头图失败（汇总稿已保存）：${err.message}`);
    }
  }

  return { markdownPath, content: fullContent, xhsCover };
}

async function buildRecentDigestsHint(targetDate, outputDir, lookbackCount = 3) {
  if (!(await fileExists(outputDir))) return '';
  const files = await fs.readdir(outputDir).catch(() => []);
  const prevDates = files
    .map((f) => /^(\d{4}-\d{2}-\d{2})_百年前的今天_汇总稿\.md$/.exec(f)?.[1])
    .filter((d) => d && d < targetDate)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, lookbackCount);

  if (prevDates.length === 0) return '';

  const hints = [];
  for (const prevDate of prevDates) {
    const md = await fs
      .readFile(path.join(outputDir, `${prevDate}_百年前的今天_汇总稿.md`), 'utf-8')
      .catch(() => '');
    if (!md) continue;
    const titleMatch =
      /^#{1,4}\s*.*备选.*标题[^\r\n]*\r?\n+1\.\s*(?:\*\*)?([^\r\n*]+)(?:\*\*)?/m.exec(md) ||
      /^\s*1\.\s+\*\*《?([^*\r\n》]+?)》?\*\*/m.exec(md);
    const title = titleMatch ? titleMatch[1].replace(/^《|》$/g, '').trim() : '';
    const kws = extractCoverKeywords(md, title);
    if (title || kws.length) {
      hints.push(`- ${prevDate}：主标题「${title || '无'}」，封面关键词「${kws.join(' · ')}」`);
    }
  }

  if (hints.length === 0) return '';
  return [
    '',
    '【近期已发标题与关键词（请务必避开相同句式、相同宏观角度与重复词，今天只写今日的新进展与新切片）】',
    ...hints,
  ].join('\n');
}

/**
 * 综合同一天多份报纸的多张版面（如 1~4 版）生成《百年前的今天》跨报每日新闻汇总稿
 * @param {string} date - YYYY-MM-DD
 * @param {{ style?: 'xiaohongshu'|'x', maxImages?: number, temperature?: number, systemPrompt?: string, userPrompt?: string, previewOnly?: boolean }} options
 */
function sanitizeDigestMarkdown(md) {
  let text = String(md || '').trim();
  // 清除泄露内部工作流术语的元评论行（如“今日核定新闻涉及……”“本日报道涉及……”）
  text = text
    .replace(/^(?:今日|本日)(?:核定新闻|报道)涉及[^\r\n]*\r?\n*/gm, '')
    .replace(/(?:，|；|。)(?:并|就)?接洽相关事宜/g, '，并接洽有关事项')
    .replace(/内容涉及/g, '涉及');

  // 统一 ### 今日要闻 下条目标题格式为 `N. **标题**`（去掉加粗内序号与标题末尾句号）
  const lines = text.split(/\r?\n/);
  let inNewsSection = false;
  let newsSeq = 0;
  const normalized = lines.map((line) => {
    const trimmed = line.trim();
    if (/^###\s*今日要闻/.test(trimmed)) {
      inNewsSection = true;
      newsSeq = 0;
      return line;
    }
    if (inNewsSection && /^###\s+/.test(trimmed)) {
      inNewsSection = false;
      return line;
    }
    if (!inNewsSection || !trimmed) return line;

    // 匹配 "**1. 标题**" / "**标题**" / "1. **标题。**" 等形式（仅标题行或标题+正文同行）
    const mInline = /^(?:\d+\.\s*)?\*\*(?:\d+\.\s*)?([^*]+?)[。.]?\*\*(\s+.+)$/.exec(trimmed);
    if (mInline) {
      newsSeq += 1;
      return `${newsSeq}. **${mInline[1].trim()}**\n${mInline[2].trim()}`;
    }
    const mHeaderOnly = /^(?:\d+\.\s*)?\*\*(?:\d+\.\s*)?([^*]+?)[。.]?\*\*$/.exec(trimmed);
    if (mHeaderOnly) {
      newsSeq += 1;
      return `${newsSeq}. **${mHeaderOnly[1].trim()}**`;
    }
    return line;
  });

  return normalized.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function generateHundredYearsDigest(date, options = {}) {
  const promptConfig = await loadDigestPromptConfig();
  const style = normalizeDigestStyle(options.style);
  const maxImages = Math.max(
    1,
    Math.min(16, Number(options.maxImages ?? promptConfig.defaultMaxImages) || 8)
  );
  const rawTemp = Number(options.temperature ?? promptConfig.defaultTemperature);
  const temperature = Number.isFinite(rawTemp) ? Math.max(0, Math.min(1.5, rawTemp)) : 0.3;
  const previewOnly = Boolean(options.previewOnly);
  const cfg = resolveLlmConfig();

  const outputDir = getOutputDir();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  if (!(await fileExists(metaPath))) {
    throw new Error(`未找到 ${date} 的元数据文件（${metaPath}），请先抓取该日期报纸。`);
  }

  const meta = await readJson(metaPath);
  const allPapers = Array.isArray(meta.papers) ? meta.papers : [];
  const selected = selectBalancedEditions(allPapers, maxImages);
  if (selected.length === 0) {
    throw new Error(`${date} 尚无可用的已下载版面图片。`);
  }

  const ocrResult = await ensureDateTranscript(date, selected, {
    force: Boolean(options.forceOcr),
    minguoDate: meta.minguo_date || '',
  });
  let usedImages = ocrResult.pages.map((p) => `${p.paper_name} ${p.edition || '第1版'}`);
  if (usedImages.length === 0) {
    throw new Error(`${date} 的版面图片文件在磁盘中不存在，请重新抓取。`);
  }

  let sourceText = '';
  let sourceMode = 'raw_transcript';
  let selectedItemsCount = 0;
  let itemsPath = null;
  let chosenItems = [];
  let paperNames = [...new Set(ocrResult.pages.map((p) => p.paper_name))];

  if (options.useCuratedItems !== false) {
    let itemsData = await loadDateNewsItems(date);
    if (!itemsData && !Array.isArray(options.selectedItemIds)) {
      const parsed = await extractDateNewsItems(date, {
        maxImages,
        force: false,
        forceOcr: false,
        enableFallback: options.enableFallback !== false,
      });
      itemsData = { path: parsed.itemsPath, items: parsed.items };
    }

    if (itemsData && Array.isArray(itemsData.items) && itemsData.items.length > 0) {
      let chosen = [];
      if (Array.isArray(options.selectedItemIds)) {
        if (options.selectedItemIds.length === 0) {
          throw new Error('请至少勾选 1 条新闻后再生成汇总稿。');
        }
        const byId = new Map(itemsData.items.map((it) => [it.id, it]));
        chosen = options.selectedItemIds.map((id) => byId.get(id)).filter(Boolean);
        if (chosen.length === 0) {
          throw new Error('未找到匹配的已选新闻条目，请刷新条目列表后重试。');
        }
      } else {
        chosen = itemsData.items
          .filter((it) => it.selected)
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (chosen.length === 0) {
          chosen = itemsData.items.slice(0, 6);
        }
      }

      chosenItems = chosen;
      sourceMode = 'curated_items';
      selectedItemsCount = chosen.length;
      itemsPath = itemsData.path || getNewsItemsPath(date);
      sourceText = formatSelectedItemsForDigest(chosen);

      const citedSet = new Set();
      const citedPapers = new Set();
      for (const it of chosen) {
        for (const src of it.sources || []) {
          if (src?.paper_name) {
            citedSet.add(`${src.paper_name} ${src.edition || '第1版'}`);
            citedPapers.add(src.paper_name);
          }
        }
      }
      if (citedSet.size > 0) usedImages = [...citedSet];
      if (citedPapers.size > 0) paperNames = [...citedPapers];
    }
  }

  if (sourceMode === 'raw_transcript') {
    sourceText = formatTranscriptForDigest(ocrResult.pages, date);
  }

  const templateVars = {
    date,
    minguoDate: meta.minguo_date || '',
    paperNames,
    event: meta.event || '',
    sourceText,
  };
  const systemTemplate =
    typeof options.systemPrompt === 'string' && options.systemPrompt.trim()
      ? options.systemPrompt.trim()
      : promptConfig.systemPrompt;
  const userTemplate =
    typeof options.userPrompt === 'string' && options.userPrompt.trim()
      ? options.userPrompt.trim()
      : promptConfig.userPrompts[style];

  const systemPrompt = renderDigestPromptTemplate(systemTemplate, templateVars);
  let baseUserPrompt = renderDigestPromptTemplate(userTemplate, templateVars);
  if (!userTemplate.includes('{{sourceText}}')) {
    const materialHeader =
      sourceMode === 'curated_items'
        ? `【已选定新闻条目清单（共 ${selectedItemsCount} 条，请按此顺序逐条客观整理成稿，不遗漏也不引入未选条目）】`
        : `【已转录版面文字材料（共 ${usedImages.length} 版，以下为纯客观原文摘录，请严格仅基于以下材料整理，绝不杜撰）】`;
    baseUserPrompt = [baseUserPrompt, '', materialHeader, '', sourceText].join('\n');
  }
  const recentHint = await buildRecentDigestsHint(date, outputDir, 3);
  const userPrompt = recentHint ? `${baseUserPrompt}\n${recentHint}` : baseUserPrompt;

  const textModelName = (process.env.LLM_TEXT_MODEL || '').trim() || cfg.model;
  const ocrNote =
    sourceMode === 'curated_items'
      ? `阶段三定稿 · 基于 ${selectedItemsCount} 条精选条目（纯文本）`
      : ocrResult.ocrStats.reusedCache
        ? `纯文本生成 · 复用 ${ocrResult.ocrStats.cachedPages} 版文字缓存`
        : `阶段一新识图 ${ocrResult.ocrStats.freshlyOcrdPages} 版 + 复用 ${ocrResult.ocrStats.cachedPages} 版`;

  logger.info(
    `[阶段三汇稿] 正在调用 ${cfg.provider} (${textModelName}) 为 ${date} 生成《百年前的今天》${
      previewOnly ? '测试预览稿' : '汇总稿'
    }（风格：${style} | ${ocrNote}）...`
  );

  const startMs = Date.now();
  const { text: rawDigestBody, usage, model, provider } = await callTextLlm({
    systemPrompt,
    userPrompt,
    temperature,
    label: `百年前的今天纯文本${previewOnly ? '测试' : '汇总稿'} [${date}]`,
  });
  let digestBody = rawDigestBody;
  let proofreadInfo = null;
  if (options.skipProofread !== true) {
    proofreadInfo = await proofreadDigest({
      date,
      minguoDate: meta.minguo_date || '',
      draftMarkdown: digestBody,
      items: chosenItems,
      provider: options.proofreadProvider,
      saveReport: !previewOnly,
    });
    if (proofreadInfo?.revisedMarkdown) {
      digestBody = proofreadInfo.revisedMarkdown;
    }
  }
  digestBody = sanitizeDigestMarkdown(digestBody);
  const elapsedMs = Date.now() - startMs;

  const fullMarkdown = [
    `# 百年前的今天：${date}${meta.minguo_date ? `（${meta.minguo_date}）` : ''}`,
    '',
    `- **采编报刊与版次**：${usedImages.join(' / ')}`,
    `- **排版风格**：${style === 'x' ? 'X (Twitter) 长文' : '小红书短图文'}`,
    `- **生成模型**：${model}`,
    proofreadInfo ? `- **校对模型**：${proofreadInfo.provider}:${proofreadInfo.model}` : null,
    `- **生成时间**：${new Date().toISOString()}`,
    '',
    '---',
    '',
    digestBody,
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  let markdownPath = null;
  let xhsCover = null;
  if (!previewOnly) {
    await ensureDir(outputDir);
    markdownPath = path.join(outputDir, `${date}_百年前的今天_汇总稿.md`);
    await fs.writeFile(markdownPath, fullMarkdown, 'utf-8');
    logger.success(`《百年前的今天》汇总稿已保存至：${markdownPath}`);
    if (generateXhsCover) {
      try {
        xhsCover = await generateXhsCover(date, {
          digestMarkdown: fullMarkdown,
          force: true,
          promptOnly: Boolean(options.skipCoverImage),
        });
      } catch (err) {
        logger.warn(`自动生成小红书封面头图失败（汇总稿已保存）：${err.message}`);
        xhsCover = buildXhsCoverPrompt({
          date,
          minguoDate: meta.minguo_date || '',
          digestMarkdown: fullMarkdown,
        });
      }
    } else {
      xhsCover = buildXhsCoverPrompt({
        date,
        minguoDate: meta.minguo_date || '',
        digestMarkdown: fullMarkdown,
      });
    }
  } else {
    xhsCover = buildXhsCoverPrompt({
      date,
      minguoDate: meta.minguo_date || '',
      digestMarkdown: fullMarkdown,
    });
    logger.success(`Prompt 测试预览完成（耗时 ${(elapsedMs / 1000).toFixed(1)}s，未覆盖正式稿）`);
  }

  return {
    markdownPath,
    transcriptPath: ocrResult.transcriptPath,
    itemsPath,
    sourceMode,
    selectedItemsCount,
    ocrStats: ocrResult.ocrStats,
    content: fullMarkdown,
    usage: usage || null,
    usedImages,
    model,
    provider,
    proofread: proofreadInfo,
    elapsedMs,
    previewOnly,
    renderedSystemPrompt: systemPrompt,
    renderedUserPrompt: userPrompt,
    xhsCover,
  };
}

/**
 * 支持单独通过 CLI 对已有头版图片或指定日期元数据批量生成新闻速览 / 阶段一 OCR / 阶段二拆条 / 阶段三汇稿
 */
async function runCli() {
  const { values } = parseArgs({
    options: {
      image: { type: 'string' },
      meta: { type: 'string' },
      date: { type: 'string' },
      ocr: { type: 'string' },
      'parse-items': { type: 'string' },
      'clip-items': { type: 'string' },
      digest: { type: 'string' },
      style: { type: 'string', default: 'xiaohongshu' },
      'max-images': { type: 'string' },
      'force-ocr': { type: 'boolean', default: false },
      'force-items': { type: 'boolean', default: false },
      'force-knowledge': { type: 'boolean', default: false },
      'force-clips': { type: 'boolean', default: false },
      'only-selected': { type: 'boolean', default: false },
      item: { type: 'string' },
      'no-fallback': { type: 'boolean', default: false },
      'no-proofread': { type: 'boolean', default: false },
      'proofread-provider': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  node src/summarizer.js --ocr <YYYY-MM-DD> [--max-images 8] [--force-ocr]                 # 阶段一：仅提取并缓存当日各版面纯文字
  node src/summarizer.js --parse-items <YYYY-MM-DD> [--max-images 8] [--force-items] [--no-fallback] # 阶段二：知识锚定拆条与补充报核验
  node src/summarizer.js --clip-items <YYYY-MM-DD> [--only-selected] [--force-clips]        # 阶段2.5：定位新闻块并裁剪独立截图
  node src/summarizer.js --digest <YYYY-MM-DD> [--style xiaohongshu|x] [--no-proofread] [--proofread-provider auto|agy|codex|deepseek] # 阶段三：新闻联播体成稿+跨模型校对
  node src/summarizer.js --date <YYYY-MM-DD>                                               # 为当日每张图片单独生成速览
  node src/summarizer.js --image <图片路径> [--meta <meta.json路径>]
`);
    return;
  }

  if (values.ocr) {
    const res = await transcribeDatePages(values.ocr, {
      maxImages: values['max-images'] ? Number(values['max-images']) : undefined,
      force: Boolean(values['force-ocr']),
    });
    logger.success(
      `OCR 文字档案已就绪：${res.transcriptPath}（共 ${res.ocrStats.totalPages} 版，本次新识别 ${res.ocrStats.freshlyOcrdPages} 版）`
    );
    return;
  }

  if (values['parse-items']) {
    const res = await extractDateNewsItems(values['parse-items'], {
      maxImages: values['max-images'] ? Number(values['max-images']) : undefined,
      force: Boolean(values['force-items']),
      forceOcr: Boolean(values['force-ocr']),
      forceKnowledge: Boolean(values['force-knowledge']),
      enableFallback: !values['no-fallback'],
    });
    const selectedCount = res.items.filter((it) => it.selected).length;
    logger.success(
      `新闻条目解析完成：${res.itemsPath}（共 ${res.items.length} 条，默认预选 ${selectedCount} 条，缓存复用：${res.reusedCache}）`
    );
    return;
  }

  if (values['clip-items']) {
    const res = await locateDateNewsClips(values['clip-items'], {
      force: Boolean(values['force-clips']),
      onlySelected: Boolean(values['only-selected']),
      itemIds: values.item ? String(values.item).split(',').map((v) => v.trim()).filter(Boolean) : undefined,
    });
    logger.success(
      `新闻块裁剪完成 [${res.date}]：新裁剪 ${res.locatedCount} 张，复用 ${res.skippedCount} 张`
    );
    return;
  }

  if (values.digest) {
    await generateHundredYearsDigest(values.digest, {
      style: normalizeDigestStyle(values.style),
      maxImages: values['max-images'] ? Number(values['max-images']) : undefined,
      forceOcr: Boolean(values['force-ocr']),
      enableFallback: !values['no-fallback'],
      skipProofread: Boolean(values['no-proofread']),
      proofreadProvider: values['proofread-provider'],
    });
    return;
  }

  if (values.image) {
    let metaData = {};
    if (values.meta) {
      metaData = await readJson(path.resolve(values.meta));
    }
    await generateDailyBrief(values.image, metaData);
    return;
  }

  if (values.date) {
    const metaPath = path.join(getOutputDir(), `${values.date}_meta.json`);
    const meta = await readJson(metaPath);
    const papers = Array.isArray(meta.papers) ? meta.papers : [];
    if (papers.length === 0) {
      throw new Error(`${metaPath} 中未包含任何已抓取的报纸记录。`);
    }
    for (const paper of papers) {
      await generateDailyBrief(paper.image_path, {
        ...meta,
        paperName: paper.paper_name,
        source_url: paper.source_url,
        mime_type: paper.mime_type,
      });
    }
    return;
  }

  throw new Error('请指定 --image <图片路径> 或 --date <YYYY-MM-DD>，使用 --help 查看说明。');
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((error) => {
    logger.error(`摘要生成失败：${error.message}`);
    process.exit(1);
  });
}
