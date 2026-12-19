import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ensureDir,
  fileExists,
  formatSourceCitation,
  logger,
  withRetry,
  writeJsonAtomic,
} from '../shared/utils.js';

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getProofreadReportPath(date) {
  return path.join(getOutputDir(), `${date}_校对报告.json`);
}

function formatVerifiedItemsForProofread(items = [], date = '') {
  return items
    .map((item, idx) => {
      const srcStr =
        Array.isArray(item.sources) && item.sources.length > 0
          ? item.sources.map((s) => formatSourceCitation(s, date)).filter(Boolean).join('、')
          : '出处见原报';
      const evTag = item.event_date ? ` | 核定发生日 ${item.event_date}` : '';
      return [
        `${idx + 1}. [${item.category || '时政'} | 重要度 ${item.importance || 3}/5${evTag}] ${item.title}`,
        `   核定出处：${srcStr}`,
        `   核定事实：${item.summary}`,
      ].join('\n');
    })
    .join('\n\n');
}

function buildProofreadPrompts({ date, minguoDate, draftMarkdown, items, imagePaths = [] }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const hasImages = Array.isArray(imagePaths) && imagePaths.length > 0;
  const systemPrompt = [
    '你是一位极其严谨的《新闻联播》级历史新闻资深编审与文字校对专家。',
    '你的任务是对另一位模型撰写的《百年前的今天》新闻通稿进行事实核查、体裁规范与措辞润色。',
    '核心核查标准：',
    '1. **事实、发生日与出处零差错**：逐条对照【已核定新闻条目】，核查人名、地名、机构名、官职、时间、数字以及括号内报纸出处是否与核定条目完全一致。当日见报写 `（《XX报》第X版）`；若核定出处为隔日/后续见报（如 `12月26日《大公报》第2版`），则必须完整保留见报日期 `（12月26日《大公报》第2版）`，绝不可删去日期。严禁编造未出现的事实、人名、数字或报纸版次。',
    hasImages
      ? '   - **看图交叉核验**：若提供原报影印图片路径，请务必直接读取图片核对关键数字（如行情价格、兵力、日期）、人名（注意区分多姓合称如“寇田王”非单人“寇田玉”）、使节国别（如英使蓝浦森/蓝森）与地点，发现原条目因 OCR 误识或模型臆造导致的事实错误时，必须以原报图片为准在 revised_markdown 中直接纠正，并在 issues_found 中列出。'
      : '',
    '2. **严格遵循《新闻联播》正式新闻体**：',
    '   - 语体庄重、简练、客观、权威，采用标准新闻播报书面语（讲清何人/何机构在何地发生了何事、产生何结果）。',
    '   - **彻底清除“某报报道体”与目录腔**：绝不允许出现“《XX报》第X版报道/载/刊……”“据《XX报》称”“该版记载”“内容涉及……”“……等事件”“相关事宜”“今日/本日核定新闻涉及……”等表达；必须改为直接叙事，将报纸出处仅以括号附在句末，格式为 `（《报纸名》第X版）`。',
    '   - **相对时间折算**：正文与标题中的“昨日/今日/本月/下月”等相对时间应尽量按报道日期折算为明确日期（如“12月2日”“12月16日”）。',
    '   - 清除口语化表达、网感煽情词、夸张感叹（如“震撼”“竟然”“反差感”“彩蛋”）及“一边…一边…”等地域对比套话。',
    '3. **完整保留 Markdown 结构**：必须保留并按原顺序输出以下小节标题：`### 3个备选推文标题`、`### 卷首导语`、`### 时代背景速览`、`### 今日要闻`、`### 推荐配图顺序与话题标签`、`### 封面关键词`（若原稿为 X 长文风格含 `## 一、今日要闻` / `## 二、其余简讯与社会公告`，亦保持对应标题层级）。`### 今日要闻` 下每条标题统一使用 `1. **标题**` 格式（序号在加粗外，标题末尾不加句号）。',
    '4. **输出格式**：严格只输出一个合法 JSON 对象，不要附加解释文字：',
    '   {"revised_markdown": "校对修订后的完整正文Markdown", "issues_found": ["问题1", "问题2"], "summary": "一句话校对结论"}',
  ]
    .filter(Boolean)
    .join('\n');

  const imageSection = hasImages
    ? [
        '',
        '【供交叉核验的原报影印图（请读取核对关键数字、人名、地名与版面事实）】',
        ...imagePaths.map((p) => `- ${p}`),
      ].join('\n')
    : '';

  const userPrompt = [
    `请校对以下 ${date}${minguoLabel} 《百年前的今天》新闻汇总稿正文（已去掉顶部元信息头），对照【已核定新闻条目】${
      hasImages ? '与【原报影印图】' : ''
    }查验事实准确性、出处一致性与《新闻联播》正式新闻措辞：`,
    '',
    '【已核定新闻条目（参考依据，若与原报影印图冲突则以原报图片为准）】',
    formatVerifiedItemsForProofread(items, date),
    imageSection,
    '',
    '【待校对新闻稿正文】',
    draftMarkdown,
    '',
    '请直接输出严格合法的 JSON 对象（包含 revised_markdown、issues_found、summary 三个字段）。若原稿已完全合格，issues_found 可为空数组 []，revised_markdown 仍需返回完整正文。',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function parseProofreadJson(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (!objMatch) {
      throw new Error('校对模型未返回合法 JSON 对象');
    }
    parsed = JSON.parse(objMatch[0]);
  }

  const revisedMarkdown = String(parsed?.revised_markdown || '').trim();
  if (!revisedMarkdown) {
    throw new Error('校对模型返回的 revised_markdown 为空');
  }
  const issuesFound = Array.isArray(parsed?.issues_found)
    ? parsed.issues_found.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const summary = String(parsed?.summary || '').trim() || (issuesFound.length ? `修正 ${issuesFound.length} 处问题` : '事实与措辞核对通过');

  return { revisedMarkdown, issuesFound, summary };
}

async function resolveAgyBinary() {
  const candidates = [
    (process.env.AGY_BIN || '').trim(),
    path.join(os.homedir(), '.local/bin/agy'),
    '/usr/local/bin/agy',
    'agy',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin.startsWith('/')) {
      if (await fileExists(bin)) return bin;
    } else {
      return bin;
    }
  }
  return null;
}

async function collectProofreadImagePaths(date, items = []) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return [];
  const outputDir = getOutputDir();
  const seen = new Set();
  const paths = [];

  for (const item of items) {
    for (const src of item?.sources || []) {
      const paper = String(src?.paper_name || '').trim();
      const edition = String(src?.edition || '第1版').trim();
      const paperDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src?.paper_date || ''))
        ? src.paper_date
        : date;
      if (!paper) continue;
      const pagePath = path.join(outputDir, `${paperDate}_${paper}_${edition}.jpg`);
      if (!seen.has(pagePath) && (await fileExists(pagePath))) {
        seen.add(pagePath);
        paths.push(pagePath);
      }
      if (paths.length >= 4) return paths;
    }
  }
  return paths;
}

async function runAgyProofread({ systemPrompt, userPrompt, model, timeoutMs = 180000 }) {
  const agyBin = await resolveAgyBinary();
  if (!agyBin) {
    throw new Error('未找到可用的 agy 可执行文件');
  }

  const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  const args = [
    '--model',
    model,
    '--disable-slash-commands',
    '--dangerously-skip-permissions',
    '--output-format',
    'text',
    '-p',
    combinedPrompt,
  ];

  const rawOutput = await new Promise((resolve, reject) => {
    const child = spawn(agyBin, args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`agy 校对超时（>${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const msg = (stderr || stdout || `exit code ${code}`).trim().slice(0, 400);
        reject(new Error(`agy 退出异常 (${code}): ${msg}`));
        return;
      }
      resolve(stdout.trim());
    });
  });

  const parsed = parseProofreadJson(rawOutput);
  return { ...parsed, provider: 'agy', model };
}

async function resolveCodexBinary() {
  const candidates = [
    (process.env.CODEX_BIN || '').trim(),
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    'codex',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin.startsWith('/')) {
      if (await fileExists(bin)) return bin;
    } else {
      return bin;
    }
  }
  return null;
}

async function runCodexProofread({ systemPrompt, userPrompt, model, timeoutMs = 120000 }) {
  const codexBin = await resolveCodexBinary();
  if (!codexBin) {
    throw new Error('未找到可用的 codex 可执行文件');
  }

  const tmpOutFile = path.join(
    os.tmpdir(),
    `bainian-proofread-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`
  );
  const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  const args = [
    'exec',
    '--skip-git-repo-check',
    '-s',
    'read-only',
    '-m',
    model,
    '-c',
    'mcp_servers={}',
    '-o',
    tmpOutFile,
    '-',
  ];

  try {
    const rawOutput = await new Promise((resolve, reject) => {
      const child = spawn(codexBin, args, {
        cwd: process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Codex 校对超时（>${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', async (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          const outText = (await fileExists(tmpOutFile))
            ? (await fs.readFile(tmpOutFile, 'utf8')).trim()
            : '';
          if (code !== 0 && !outText) {
            reject(new Error(`Codex 退出码 ${code}: ${(stderr || stdout).slice(0, 300)}`));
            return;
          }
          resolve(outText || stdout.trim());
        } catch (readErr) {
          reject(readErr);
        }
      });

      child.stdin.write(combinedPrompt);
      child.stdin.end();
    });

    const parsed = parseProofreadJson(rawOutput);
    return { ...parsed, provider: 'codex', model };
  } finally {
    await fs.rm(tmpOutFile, { force: true }).catch(() => {});
  }
}

function resolveProofreadDeepSeekEndpoint() {
  const magpieOrigin = (process.env.MAGPIE_BASE_URL || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
  const rawBase = (process.env.LLM_BASE_URL || (magpieOrigin ? `${magpieOrigin}/v1` : 'https://api.deepseek.com'))
    .trim()
    .replace(/\/+$/, '');
  const isMagpie =
    Boolean(magpieOrigin && rawBase.startsWith(magpieOrigin)) ||
    /(?:127\.0\.0\.1|localhost):3425/i.test(rawBase);
  const rawKey = (process.env.LLM_API_KEY || process.env.MAGPIE_API_KEY || '').trim();
  const apiKey = rawKey || (isMagpie ? 'magpie' : '');
  return { baseUrl: rawBase, apiKey, isMagpie };
}

async function runDeepSeekProofread({ systemPrompt, userPrompt, model, timeoutMs = 180000 }) {
  const { baseUrl, apiKey, isMagpie } = resolveProofreadDeepSeekEndpoint();
  if (!apiKey) {
    throw new Error('未配置 LLM_API_KEY 或 MAGPIE_BASE_URL，无法调用 DeepSeek 校对。');
  }
  const effectiveModel =
    isMagpie && model && !model.includes('/') ? `auto/${model}` : model;
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const json = await withRetry(
    async () => {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const err = new Error(`DeepSeek 校对请求失败 (HTTP ${resp.status}): ${errText.slice(0, 300)}`);
        err.status = resp.status;
        throw err;
      }
      return resp.json();
    },
    {
      maxRetries: 2,
      baseDelayMs: 2500,
      label: `DeepSeek 校对 (${effectiveModel})`,
      shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500,
    }
  );

  const rawText = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!rawText) {
    throw new Error(`DeepSeek 校对模型 (${effectiveModel}) 返回内容为空`);
  }
  const parsed = parseProofreadJson(rawText);
  return { ...parsed, provider: 'deepseek', model: effectiveModel };
}

/**
 * 跨模型校对《百年前的今天》新闻稿：核查事实准确性、报纸出处与《新闻联播》正式新闻措辞
 */
export async function proofreadDigest({
  date,
  minguoDate = '',
  draftMarkdown,
  items = [],
  provider = process.env.PROOFREAD_PROVIDER || 'auto',
  model = '',
  saveReport = true,
}) {
  const mode = String(provider || 'auto').trim().toLowerCase();
  const agyModel = (mode === 'agy' && model) || process.env.AGY_PROOFREAD_MODEL || 'gemini-4-neon-medium';
  const codexModel = (mode === 'codex' && model) || process.env.CODEX_MODEL || 'gpt-5.6-luna';
  const { isMagpie: proofreadUsesMagpie } = resolveProofreadDeepSeekEndpoint();
  const deepseekModel =
    (mode === 'deepseek' && model) ||
    process.env.PROOFREAD_DEEPSEEK_MODEL ||
    (proofreadUsesMagpie ? 'auto/deepseek-v4-pro' : 'deepseek-v4-pro');

  const useAgyImages = mode === 'agy' || (mode === 'auto' && process.env.PROOFREAD_AGY_VISION === 'true');
  const imagePaths = useAgyImages ? await collectProofreadImagePaths(date, items) : [];
  const prompts = buildProofreadPrompts({ date, minguoDate, draftMarkdown, items, imagePaths });
  let result = null;
  const errors = [];

  if (mode === 'agy' || (mode === 'auto' && process.env.PROOFREAD_AGY_VISION === 'true')) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        logger.info(
          `[跨模型校对] 正在调用 agy (${agyModel}，附带 ${imagePaths.length} 张原报图片) 核对 ${date} 新闻稿...`
        );
        result = await runAgyProofread({
          ...prompts,
          model: agyModel,
          timeoutMs: Number(process.env.PROOFREAD_AGY_TIMEOUT_MS) || 240000,
        });
        break;
      } catch (err) {
        errors.push(`agy(attempt ${attempt}): ${err.message}`);
        logger.warn(`[跨模型校对] agy 尝试 ${attempt} 失败：${err.message}`);
      }
    }
  }

  if (!result && (mode === 'codex' || mode === 'auto')) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        logger.info(`[跨模型校对] 正在调用 Codex (${codexModel}) 核对 ${date} 新闻稿...`);
        result = await runCodexProofread({
          ...prompts,
          model: codexModel,
          timeoutMs: Number(process.env.PROOFREAD_CODEX_TIMEOUT_MS) || 120000,
        });
        break;
      } catch (err) {
        errors.push(`codex(attempt ${attempt}): ${err.message}`);
        logger.warn(`[跨模型校对] Codex 尝试 ${attempt} 失败：${err.message}`);
      }
    }
  }

  if (!result && (mode === 'deepseek' || mode === 'auto')) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        logger.info(`[跨模型校对] 正在调用 DeepSeek (${deepseekModel}) 核对 ${date} 新闻稿...`);
        result = await runDeepSeekProofread({
          ...prompts,
          model: deepseekModel,
          timeoutMs: Number(process.env.PROOFREAD_DEEPSEEK_TIMEOUT_MS) || 180000,
        });
        break;
      } catch (err) {
        errors.push(`deepseek(attempt ${attempt}): ${err.message}`);
        logger.warn(`[跨模型校对] DeepSeek 尝试 ${attempt} 失败：${err.message}`);
      }
    }
  }

  if (!result) {
    const fallbackReport = {
      date,
      reviewer_provider: 'fallback_unverified',
      reviewer_model: 'none',
      issues_found: [],
      summary: `校对模型调用失败，保留初稿（${errors.join(' | ')}）`,
      changed: false,
      checked_at: new Date().toISOString(),
    };
    if (saveReport && /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      await ensureDir(getOutputDir());
      await writeJsonAtomic(getProofreadReportPath(date), fallbackReport);
    }
    logger.warn(`[跨模型校对] 所有校对模型均不可用，保留初稿：${errors.join(' | ')}`);
    return {
      revisedMarkdown: draftMarkdown,
      issuesFound: [],
      summary: fallbackReport.summary,
      provider: 'fallback_unverified',
      model: 'none',
      changed: false,
      reportPath: getProofreadReportPath(date),
    };
  }

  const changed = result.revisedMarkdown.trim() !== String(draftMarkdown || '').trim();
  const report = {
    date,
    reviewer_provider: result.provider,
    reviewer_model: result.model,
    issues_found: result.issuesFound,
    summary: result.summary,
    changed,
    checked_at: new Date().toISOString(),
  };

  let reportPath = null;
  if (saveReport && /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    await ensureDir(getOutputDir());
    reportPath = getProofreadReportPath(date);
    await writeJsonAtomic(reportPath, report);
  }

  logger.success(
    `[跨模型校对] ${date} 校对完成（${result.provider}:${result.model} | 发现 ${result.issuesFound.length} 处问题 | ${
      changed ? '已修订正文' : '正文无改动'
    }）：${result.summary}`
  );

  return {
    revisedMarkdown: result.revisedMarkdown,
    issuesFound: result.issuesFound,
    summary: result.summary,
    provider: result.provider,
    model: result.model,
    changed,
    reportPath,
  };
}
