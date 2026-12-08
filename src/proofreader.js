import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ensureDir,
  fileExists,
  logger,
  withRetry,
  writeJsonAtomic,
} from './utils.js';

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getProofreadReportPath(date) {
  return path.join(getOutputDir(), `${date}_校对报告.json`);
}

function formatVerifiedItemsForProofread(items = []) {
  return items
    .map((item, idx) => {
      const srcStr =
        Array.isArray(item.sources) && item.sources.length > 0
          ? item.sources.map((s) => `《${s.paper_name}》${s.edition || '第1版'}`).join('、')
          : '出处见原报';
      return [
        `${idx + 1}. [${item.category || '时政'} | 重要度 ${item.importance || 3}/5] ${item.title}`,
        `   核定出处：${srcStr}`,
        `   核定事实：${item.summary}`,
      ].join('\n');
    })
    .join('\n\n');
}

function buildProofreadPrompts({ date, minguoDate, draftMarkdown, items }) {
  const minguoLabel = minguoDate ? `（${minguoDate}）` : '';
  const systemPrompt = [
    '你是一位极其严谨的《新闻联播》级历史新闻资深编审与文字校对专家。',
    '你的任务是对另一位模型撰写的《百年前的今天》新闻通稿进行事实核查、体裁规范与措辞润色。',
    '核心核查标准：',
    '1. **事实与出处零差错**：逐条对照【已核定新闻条目】，核查人名、地名、机构名、官职、时间、数字以及括号内报纸出处 `（《XX报》第X版）` 是否与核定条目完全一致。严禁编造未出现的事实、人名、数字或报纸版次。',
    '2. **严格遵循《新闻联播》正式新闻体**：',
    '   - 语体庄重、简练、客观、权威，采用标准新闻播报书面语（讲清何人/何机构在何地发生了何事、产生何结果）。',
    '   - **彻底清除“某报报道体”与目录腔**：绝不允许出现“《XX报》第X版报道/载/刊……”“据《XX报》称”“该版记载”“内容涉及……”“……等事件”等表达；必须改为直接叙事，将报纸出处仅以括号附在句末，格式为 `（《报纸名》第X版）`。',
    '   - 清除口语化表达、网感煽情词、夸张感叹（如“震撼”“竟然”“反差感”“彩蛋”）及“一边…一边…”等地域对比套话。',
    '3. **完整保留 Markdown 结构**：必须保留并按原顺序输出以下小节标题：`### 3个备选推文标题`、`### 卷首导语`、`### 时代背景速览`、`### 今日要闻`、`### 推荐配图顺序与话题标签`、`### 封面关键词`（若原稿为 X 长文风格含 `## 一、今日要闻` / `## 二、其余简讯与社会公告`，亦保持对应标题层级）。',
    '4. **输出格式**：严格只输出一个合法 JSON 对象，不要附加解释文字：',
    '   {"revised_markdown": "校对修订后的完整正文Markdown", "issues_found": ["问题1", "问题2"], "summary": "一句话校对结论"}',
  ].join('\n');

  const userPrompt = [
    `请校对以下 ${date}${minguoLabel} 《百年前的今天》新闻汇总稿正文（已去掉顶部元信息头），对照【已核定新闻条目】查验事实准确性、出处一致性与《新闻联播》正式新闻措辞：`,
    '',
    '【已核定新闻条目（唯一事实与出处依据）】',
    formatVerifiedItemsForProofread(items),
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

async function runDeepSeekProofread({ systemPrompt, userPrompt, model, timeoutMs = 180000 }) {
  const apiKey = (process.env.LLM_API_KEY || '').trim();
  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  if (!apiKey) {
    throw new Error('未配置 LLM_API_KEY，无法调用 DeepSeek 校对。');
  }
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
          model,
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
      label: `DeepSeek 校对 (${model})`,
      shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500,
    }
  );

  const rawText = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!rawText) {
    throw new Error(`DeepSeek 校对模型 (${model}) 返回内容为空`);
  }
  const parsed = parseProofreadJson(rawText);
  return { ...parsed, provider: 'deepseek', model };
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
  const codexModel = (mode === 'codex' && model) || process.env.CODEX_MODEL || 'gpt-5.6-luna';
  const deepseekModel =
    (mode === 'deepseek' && model) || process.env.PROOFREAD_DEEPSEEK_MODEL || 'deepseek-v4-pro';

  const prompts = buildProofreadPrompts({ date, minguoDate, draftMarkdown, items });
  let result = null;
  const errors = [];

  if (mode === 'codex' || mode === 'auto') {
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
