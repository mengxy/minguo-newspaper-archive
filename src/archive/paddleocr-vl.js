import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { logger } from '../shared/utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/paddleocr-vl-ocr.py');

function firstExistingPath(candidates) {
  for (const p of candidates) {
    if (!p) continue;
    try {
      if (fsSync.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return '';
}

function sanitizeFileSegment(s) {
  return String(s || 'unknown')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unknown';
}

export function getOcrLayoutCacheDir() {
  return path.resolve(
    process.cwd(),
    process.env.OCR_LAYOUT_CACHE_DIR || './public-cache/ocr-layout'
  );
}

export function getPageLayoutCachePath(date, item) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : 'misc';
  const paper = sanitizeFileSegment(item?.paper_name || 'unknown');
  const edition = sanitizeFileSegment(item?.edition || '第1版');
  return path.join(getOcrLayoutCacheDir(), safeDate, `${paper}_${edition}.json`);
}

export function resolvePaddleOcrConfig() {
  const rawEngine = String(process.env.OCR_ENGINE || 'auto').trim().toLowerCase();
  const mode = ['auto', 'paddleocr-vl', 'paddle', 'vlm', 'llm'].includes(rawEngine)
    ? rawEngine
    : 'auto';

  if (mode === 'vlm' || mode === 'llm') {
    return { enabled: false, mode, reason: 'disabled_by_env' };
  }

  const paddlePython = firstExistingPath([
    (process.env.OCR_PADDLE_PYTHON || '').trim(),
    path.resolve(process.cwd(), '.venv-paddleocr/bin/python'),
  ]);

  const serverUrl = (process.env.OCR_PADDLE_SERVER_URL || '').trim();
  const mlxPython = firstExistingPath([
    (process.env.OCR_MLX_PYTHON || '').trim(),
    path.resolve(process.cwd(), '.venv-mlx/bin/python'),
  ]);

  const scriptExists = fsSync.existsSync(WORKER_SCRIPT_PATH);
  const available = Boolean(scriptExists && paddlePython && (serverUrl || mlxPython));

  const hfHome = (process.env.OCR_PADDLE_HF_HOME || '').trim();
  const pdxHome = (process.env.OCR_PADDLE_PDX_HOME || '').trim();

  const model = (process.env.OCR_PADDLE_MODEL || 'mlx-community/PaddleOCR-VL-1.8-8bit').trim();
  const repetitionPenalty = Number(process.env.OCR_PADDLE_REPETITION_PENALTY || '1.05');
  const maxNewTokens = Number(process.env.OCR_PADDLE_MAX_NEW_TOKENS || '1536');
  const concurrency = Math.max(1, Math.min(4, Number(process.env.OCR_PADDLE_CONCURRENCY || '2')));
  const perPageTimeoutMs = Math.max(
    60_000,
    Number(process.env.OCR_PADDLE_PAGE_TIMEOUT_MS || '180000')
  );
  const batchMaxTimeoutMs = Math.max(
    180_000,
    Number(process.env.OCR_PADDLE_TIMEOUT_MS || '1800000')
  );

  return {
    enabled: available,
    forced: mode === 'paddleocr-vl' || mode === 'paddle',
    mode,
    reason: available
      ? 'ready'
      : !scriptExists
        ? 'missing_worker_script'
        : !paddlePython
          ? 'missing_paddle_python'
          : 'missing_mlx_python_or_server_url',
    paddlePython,
    mlxPython,
    serverUrl,
    model,
    repetitionPenalty: Number.isFinite(repetitionPenalty) ? repetitionPenalty : 1.05,
    maxNewTokens: Number.isFinite(maxNewTokens) ? maxNewTokens : 1536,
    concurrency,
    perPageTimeoutMs,
    batchMaxTimeoutMs,
    hfHome,
    pdxHome,
  };
}

/**
 * 使用本地 PaddleOCR-VL 1.8（PP-DocLayoutV4 + MLX VLM）批量识别多张报纸整版。
 * 单次拉起 mlx_vlm.server 与 PP-DocLayoutV4，全部版面完成后自动关闭 server。
 */
export async function transcribePagesWithPaddleOcrVl(date, pages, options = {}) {
  const cfg = options.config || resolvePaddleOcrConfig();
  if (!cfg.enabled) {
    throw new Error(`PaddleOCR-VL 未就绪（${cfg.reason}）`);
  }
  if (!Array.isArray(pages) || pages.length === 0) {
    return { model: cfg.model, results: new Map() };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bainian-paddleocr-'));
  const manifestPath = path.join(tmpDir, 'manifest.json');
  const outputPath = path.join(tmpDir, 'output.json');
  const serverLogPath = path.join(tmpDir, 'mlx_server.log');

  const manifestPages = pages.map((item) => ({
    key: `${item.paper_name}::${item.edition || '第1版'}`,
    paper_name: item.paper_name,
    edition: item.edition || '第1版',
    image_path: item.image_path,
    layout_output_path: getPageLayoutCachePath(date, item),
  }));

  await fs.writeFile(
    manifestPath,
    JSON.stringify({ date, pages: manifestPages }, null, 2),
    'utf-8'
  );

  const args = [
    WORKER_SCRIPT_PATH,
    '--manifest',
    manifestPath,
    '--output',
    outputPath,
    '--model',
    cfg.model,
    '--repetition-penalty',
    String(cfg.repetitionPenalty),
    '--max-new-tokens',
    String(cfg.maxNewTokens),
    '--concurrency',
    String(cfg.concurrency),
    '--server-log',
    serverLogPath,
  ];

  if (cfg.serverUrl) {
    args.push('--server-url', cfg.serverUrl);
  } else {
    args.push('--mlx-python', cfg.mlxPython);
  }
  if (cfg.hfHome) {
    args.push('--hf-home', cfg.hfHome);
  }
  if (cfg.pdxHome) {
    args.push('--pdx-home', cfg.pdxHome);
  }

  const timeoutMs = Math.min(
    cfg.batchMaxTimeoutMs,
    Math.max(180_000, 90_000 + pages.length * cfg.perPageTimeoutMs)
  );

  logger.info(
    `[阶段一 OCR·PaddleOCR-VL] 批量识别 ${date} 共 ${pages.length} 版（model=${cfg.model}, rp=${cfg.repetitionPenalty}, max_tokens=${cfg.maxNewTokens}）...`
  );

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(cfg.paddlePython, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderrTail = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 5000).unref();
        reject(new Error(`PaddleOCR-VL 批量任务超时（>${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
        for (const rawLine of chunk.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (line.startsWith('[paddleocr-vl]')) {
            logger.info(`[阶段一 OCR] ${line}`);
          }
        }
      });

      child.stdout.on('data', () => {
        // Ignore noisy Paddle C++ logs on stdout; structured output goes via outputPath
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              `PaddleOCR-VL worker 异常退出 (code=${code}, signal=${signal || 'none'}): ${stderrTail.slice(-600)}`
            )
          );
        }
      });
    });

    const rawOut = await fs.readFile(outputPath, 'utf-8');
    const parsed = JSON.parse(rawOut);
    const resultMap = new Map();
    for (const r of parsed.results || []) {
      if (r?.key) {
        resultMap.set(r.key, r);
      }
    }
    return {
      model: parsed.model || cfg.model,
      pipelineVersion: parsed.pipeline_version || 'v1.8',
      results: resultMap,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
