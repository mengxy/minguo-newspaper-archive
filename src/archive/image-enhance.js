/**
 * 历史报刊扫描图自适应对比度增强模块（方案 B + 三层护栏 + 非破坏性缓存）：
 * - 永不覆盖 output/ 下的原始扫描件
 * - 增强结果与审计元信息缓存在 public-cache/enhanced-v1/
 * - 命中缓存时纯 Node.js 毫秒级返回，不重复拉起 Python
 * - 可通过环境变量 ENABLE_SCAN_ENHANCE=false 一键关闭
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureDir, fileExists, sanitizeFilename } from '../shared/utils.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const ENHANCE_SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'enhance-scan.py');
const ENHANCE_VERSION = 'v1-B';

// 限制同时运行的 Python 图像处理子进程数量，避免批量构建时 CPU/内存飙升
const MAX_CONCURRENCY = Math.max(1, Number(process.env.SCAN_ENHANCE_CONCURRENCY) || 4);
let activeWorkers = 0;
const waitQueue = [];
const inFlight = new Map();

function acquireSlot() {
  if (activeWorkers < MAX_CONCURRENCY) {
    activeWorkers += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeWorkers += 1;
      resolve();
    });
  });
}

function releaseSlot() {
  activeWorkers = Math.max(0, activeWorkers - 1);
  if (waitQueue.length > 0 && activeWorkers < MAX_CONCURRENCY) {
    const next = waitQueue.shift();
    next();
  }
}

export function isScanEnhanceEnabled() {
  const raw = String(process.env.ENABLE_SCAN_ENHANCE ?? 'true').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

export function getEnhanceCacheDir() {
  return path.resolve(
    process.cwd(),
    process.env.SCAN_ENHANCE_CACHE_DIR || './public-cache/enhanced-v1'
  );
}

function buildCacheKey(absPath) {
  const stem = sanitizeFilename(path.basename(absPath, path.extname(absPath)));
  const relOrAbs = path.relative(PROJECT_ROOT, absPath);
  const hash = crypto.createHash('sha1').update(relOrAbs).digest('hex').slice(0, 8);
  return `${stem}_${hash}`;
}

/**
 * 对单张扫描原图或裁剪图执行自适应对比度增强（带缓存与自动回退）。
 * @param {string} sourcePath
 * @returns {Promise<{
 *   path: string,
 *   sourcePath: string,
 *   enhanced: boolean,
 *   action: string,
 *   tier?: string,
 *   reason?: string,
 *   mtimeMs: number,
 *   fromCache?: boolean
 * }>}
 */
export async function ensureEnhancedScan(sourcePath) {
  const absPath = path.resolve(sourcePath);
  const srcStat = await fs.stat(absPath);

  if (!isScanEnhanceEnabled()) {
    return {
      path: absPath,
      sourcePath: absPath,
      enhanced: false,
      action: 'disabled',
      mtimeMs: srcStat.mtimeMs,
    };
  }

  // 同路径并发请求去重
  if (inFlight.has(absPath)) {
    return inFlight.get(absPath);
  }

  const task = (async () => {
    const cacheDir = getEnhanceCacheDir();
    const key = buildCacheKey(absPath);
    const metaPath = path.join(cacheDir, `${key}.meta.json`);
    const destPath = path.join(cacheDir, `${key}.jpg`);

    // 1. 纯 JS 快速缓存命中检查（同时缓存 enhanced 与 skip/rollback 决策）
    if (await fileExists(metaPath)) {
      try {
        const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8'));
        if (
          meta &&
          meta.version === ENHANCE_VERSION &&
          meta.sourceMtimeMs === srcStat.mtimeMs &&
          meta.sourceSize === srcStat.size
        ) {
          if (meta.action === 'enhanced' && (await fileExists(destPath))) {
            const dstStat = await fs.stat(destPath);
            if (dstStat.size > 0) {
              return {
                path: destPath,
                sourcePath: absPath,
                enhanced: true,
                action: 'enhanced',
                tier: meta.tier,
                reason: meta.reason,
                mtimeMs: Math.max(srcStat.mtimeMs, dstStat.mtimeMs),
                fromCache: true,
              };
            }
          } else if (meta.action === 'skip' || meta.action === 'rollback') {
            return {
              path: absPath,
              sourcePath: absPath,
              enhanced: false,
              action: meta.action,
              tier: meta.tier,
              reason: meta.reason,
              mtimeMs: srcStat.mtimeMs,
              fromCache: true,
            };
          }
        }
      } catch {
        // 缓存损坏时自动重新计算
      }
    }

    // 2. 缓存未命中：调用 Python 增强脚本（受并发限制）
    await ensureDir(cacheDir);
    await acquireSlot();
    try {
      const { stdout } = await execFileAsync('python3', [ENHANCE_SCRIPT, absPath, destPath], {
        maxBuffer: 4 * 1024 * 1024,
        timeout: 60_000,
      });
      const result = JSON.parse(stdout.trim());
      const metaToSave = {
        ...result,
        sourcePath: absPath,
        sourceMtimeMs: srcStat.mtimeMs,
        sourceSize: srcStat.size,
        outputPath: result.action === 'enhanced' ? destPath : null,
      };
      await fs.writeFile(metaPath, JSON.stringify(metaToSave, null, 2), 'utf-8');

      if (result.action === 'enhanced' && (await fileExists(destPath))) {
        const dstStat = await fs.stat(destPath);
        return {
          path: destPath,
          sourcePath: absPath,
          enhanced: true,
          action: 'enhanced',
          tier: result.tier,
          reason: result.reason,
          mtimeMs: Math.max(srcStat.mtimeMs, dstStat.mtimeMs),
          fromCache: false,
        };
      }

      if (result.action === 'rollback') {
        console.warn(`[image-enhance] ${path.basename(absPath)} ${result.reason}`);
      }

      return {
        path: absPath,
        sourcePath: absPath,
        enhanced: false,
        action: result.action || 'skip',
        tier: result.tier,
        reason: result.reason,
        mtimeMs: srcStat.mtimeMs,
        fromCache: false,
      };
    } catch (err) {
      console.warn(
        `[image-enhance] 增强失败，回退原图 (${path.basename(absPath)}): ${err?.message || err}`
      );
      return {
        path: absPath,
        sourcePath: absPath,
        enhanced: false,
        action: 'error_fallback',
        reason: err?.message || String(err),
        mtimeMs: srcStat.mtimeMs,
        fromCache: false,
      };
    } finally {
      releaseSlot();
    }
  })();

  inFlight.set(absPath, task);
  try {
    return await task;
  } finally {
    inFlight.delete(absPath);
  }
}
