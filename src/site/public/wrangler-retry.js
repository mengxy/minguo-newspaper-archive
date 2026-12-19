import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { logger } from '../../shared/utils.js';

const execFileAsync = promisify(execFile);

const TRANSIENT_WRANGLER_PATTERNS = [
  /\bECONNRESET\b/i,
  /\bETIMEDOUT\b/i,
  /\bECONNREFUSED\b/i,
  /\bEAI_AGAIN\b/i,
  /\bENOTFOUND\b/i,
  /\bEPIPE\b/i,
  /socket hang up/i,
  /fetch failed/i,
  /could not be reached/i,
  /auth server could not be reached/i,
  /This is usually a network problem/i,
  /Error in upstream response/i,
  /\b(?:HTTP|status)\s*(?:429|502|503|504)\b/i,
];

export function isTransientWranglerError(err) {
  if (!err) return false;
  const text = [err.code, err.message, err.stderr, err.stdout]
    .filter((v) => v !== undefined && v !== null && v !== '')
    .map((v) => String(v))
    .join('\n');
  if (!text) return false;
  if (/exceeded D1's free tier daily row read limit|code:\s*7500/i.test(text)) {
    return false;
  }
  return TRANSIENT_WRANGLER_PATTERNS.some((re) => re.test(text));
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function execFileWithRetry(file, args, options = {}) {
  const {
    maxAttempts = 3,
    baseDelayMs = 3000,
    label = `${file} ${args.slice(0, 2).join(' ')}`.trim(),
    execFn = execFileAsync,
    sleepFn = defaultSleep,
    ...execOptions
  } = options;

  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await execFn(file, args, execOptions);
    } catch (err) {
      lastErr = err;
      const shouldRetry = attempt < maxAttempts && isTransientWranglerError(err);
      if (!shouldRetry) {
        throw err;
      }
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      logger.warn(
        `[wrangler-retry] ${label} 第 ${attempt}/${maxAttempts} 次遇到瞬态网络错误，${Math.round(
          delayMs / 1000
        )}s 后重试：${err.message || err.code}`
      );
      await sleepFn(delayMs);
    }
  }
  throw lastErr;
}
