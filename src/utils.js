import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 判断当前是否处于交互式终端以启用 ANSI 彩色日志
 */
const USE_COLOR = Boolean(process.stdout.isTTY);

const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function colorize(color, text) {
  return USE_COLOR ? `${color}${text}${COLORS.reset}` : text;
}

/**
 * 带时间戳与级别标识的结构化控制台日志器
 */
export const logger = {
  info(message, ...args) {
    console.log(`${colorize(COLORS.dim, `[${formatTimestamp()}]`)} ${colorize(COLORS.cyan, '[INFO]')} ${message}`, ...args);
  },
  success(message, ...args) {
    console.log(`${colorize(COLORS.dim, `[${formatTimestamp()}]`)} ${colorize(COLORS.green, '[OK]')}   ${message}`, ...args);
  },
  warn(message, ...args) {
    console.warn(`${colorize(COLORS.dim, `[${formatTimestamp()}]`)} ${colorize(COLORS.yellow, '[WARN]')} ${message}`, ...args);
  },
  error(message, ...args) {
    console.error(`${colorize(COLORS.dim, `[${formatTimestamp()}]`)} ${colorize(COLORS.red, '[ERR]')}  ${message}`, ...args);
  },
  debug(message, ...args) {
    if (process.env.DEBUG === 'true') {
      console.log(`${colorize(COLORS.dim, `[${formatTimestamp()}]`)} ${colorize(COLORS.magenta, '[DBG]')}  ${message}`, ...args);
    }
  },
};

/**
 * 会话过期自定义错误，用于在重试机制中立即中止并提示用户重新运行登录脚本
 */
export class SessionExpiredError extends Error {
  constructor(message = '图书馆登录状态已过期或未登录，请重新执行 npm run auth 完成登录。') {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

/**
 * 馆藏缺失自定义错误，用于标识目标报刊在该日期确实未收录或休刊，避免无意义的重复重试
 */
export class ArchiveNotFoundError extends Error {
  constructor(message = '目标图书馆平台未收录该报刊或该日期无期次记录。') {
    super(message);
    this.name = 'ArchiveNotFoundError';
  }
}

/**
 * 休眠指定毫秒数
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 防封控随机延迟（默认 3000 ~ 8000 毫秒，可通过 .env 配置）
 */
export async function randomDelay(
  minMs = Number(process.env.DELAY_MIN_MS) || 3000,
  maxMs = Number(process.env.DELAY_MAX_MS) || 8000,
  reason = '防封控随机延迟'
) {
  const low = Math.max(0, Math.min(minMs, maxMs));
  const high = Math.max(low, maxMs);
  const waitMs = Math.floor(Math.random() * (high - low + 1)) + low;
  logger.info(`${reason}：等待 ${(waitMs / 1000).toFixed(2)} 秒...`);
  await sleep(waitMs);
  return waitMs;
}

/**
 * 通用失败重试包装器（默认最多重试 3 次，支持退避与条件中止）
 */
export async function withRetry(fn, options = {}) {
  const {
    maxRetries = Number(process.env.MAX_RETRIES) || 3,
    baseDelayMs = 2000,
    label = '操作',
    shouldRetry = () => true,
  } = options;

  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (!shouldRetry(error) || attempt >= maxRetries) {
        throw error;
      }
      const jitter = Math.floor(Math.random() * 1000);
      const backoffMs = baseDelayMs * attempt + jitter;
      logger.warn(`${label} 第 ${attempt}/${maxRetries} 次尝试失败（${error.message}），${(backoffMs / 1000).toFixed(1)} 秒后重试...`);
      await sleep(backoffMs);
    }
  }
  throw lastError;
}

/**
 * 将 YYYY-MM-DD 公元日期解析并换算为民国纪年信息
 * 说明：1912 年为民国元年；1911 年（如武昌起义）早于民国纪元，标注为宣统三年并避免出现“民国0年”
 */
export function toMinguoDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!match) {
    throw new Error(`无效的日期格式 "${isoDate}"，必须为 YYYY-MM-DD`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const monthStr = match[2];
  const dayStr = match[3];
  const rocYear = year - 1911;

  if (rocYear <= 0) {
    const preYear = 1 - rocYear;
    const eraLabel = year === 1911 ? '宣统三年（民国前1年）' : `民国前${preYear}年`;
    return {
      isoDate,
      year,
      month,
      day,
      monthStr,
      dayStr,
      rocYear: null,
      isBeforeMinguo: true,
      eraLabel,
      rocFormatted: `${year}年${month}月${day}日`,
      rocPaddedFormatted: `${year}年${monthStr}月${dayStr}日`,
    };
  }

  const rocYearLabel = rocYear === 1 ? '民国元年' : `民国${rocYear}年`;
  return {
    isoDate,
    year,
    month,
    day,
    monthStr,
    dayStr,
    rocYear,
    isBeforeMinguo: false,
    eraLabel: rocYearLabel,
    rocFormatted: `${rocYearLabel}${month}月${day}日`,
    rocPaddedFormatted: `${rocYearLabel}${monthStr}月${dayStr}日`,
  };
}

/**
 * 按目标图书馆检索框要求格式化日期
 * @param {string} isoDate - YYYY-MM-DD
 * @param {'gregorian'|'compact'|'roc'|'roc_padded'} mode
 */
export function formatLibraryDate(isoDate, mode = process.env.DATE_FORMAT_MODE || 'gregorian') {
  const info = toMinguoDate(isoDate);
  switch (mode) {
    case 'compact':
      return `${info.year}${info.monthStr}${info.dayStr}`;
    case 'roc':
      if (info.isBeforeMinguo) {
        logger.warn(`日期 ${isoDate} 早于 1912 年（${info.eraLabel}），民国纪年检索模式自动回退为公元 ${isoDate}`);
        return isoDate;
      }
      return info.rocFormatted;
    case 'roc_padded':
      if (info.isBeforeMinguo) {
        logger.warn(`日期 ${isoDate} 早于 1912 年（${info.eraLabel}），民国纪年检索模式自动回退为公元 ${isoDate}`);
        return isoDate;
      }
      return info.rocPaddedFormatted;
    case 'gregorian':
    default:
      return isoDate;
  }
}

/**
 * 通过文件头魔数（Magic Bytes）识别真实图片格式，防止后端返回 HTML 错误页或伪装流
 */
export function detectImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' };
  }

  // JPEG 2000 (JP2 box signature): 00 00 00 0C 6A 50 20 20 0D 0A 87 0A
  if (
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x00 &&
    buffer[3] === 0x0c &&
    buffer[4] === 0x6a &&
    buffer[5] === 0x50 &&
    buffer[6] === 0x20 &&
    buffer[7] === 0x20
  ) {
    return { ext: 'jp2', mimeType: 'image/jp2' };
  }

  // JPEG 2000 codestream (J2K): FF 4F FF 51
  if (buffer[0] === 0xff && buffer[1] === 0x4f && buffer[2] === 0xff && buffer[3] === 0x51) {
    return { ext: 'jp2', mimeType: 'image/jp2' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mimeType: 'image/webp' };
  }

  // GIF: GIF87a / GIF89a
  if (buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return { ext: 'gif', mimeType: 'image/gif' };
  }

  // TIFF: II*\0 or MM\0*
  if (
    (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) ||
    (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a)
  ) {
    return { ext: 'tiff', mimeType: 'image/tiff' };
  }

  return null;
}

/**
 * 确保目录存在
 */
export async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

/**
 * 判断文件是否存在
 */
export async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取并解析 JSON 文件
 */
export async function readJson(filePath) {
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw);
}

/**
 * 原子写入 JSON 文件（先写临时文件再 rename，避免中断导致 timeline.json 损坏）
 */
export async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await ensureDir(dir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  await fs.rename(tmpPath, filePath);
}

/**
 * 清理文件名中的非法路径字符
 */
export function sanitizeFilename(name) {
  return String(name || 'unknown')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_');
}

/**
 * 从选择器字符串或选择器数组中查找第一个匹配的 Playwright Locator
 * @param {import('playwright').Page|import('playwright').Locator} scope
 * @param {string|string[]} selectorOrList
 * @param {{ timeout?: number, state?: 'visible'|'attached' }} options
 */
export async function findFirstLocator(scope, selectorOrList, options = {}) {
  const { timeout = 2500, state = 'visible' } = options;
  const list = Array.isArray(selectorOrList) ? selectorOrList : [selectorOrList];

  for (const selector of list) {
    if (!selector) continue;
    const locator = scope.locator(selector).first();
    try {
      await locator.waitFor({ state, timeout });
      return { locator, selector };
    } catch {
      // 当前选择器未命中，继续尝试下一个候选选择器
    }
  }
  return null;
}

/**
 * 等待页面上的 Loading 遮罩消失
 */
export async function waitForSpinnersToHide(page, spinners = [], timeout = 15000) {
  for (const selector of spinners) {
    if (!selector) continue;
    try {
      const locator = page.locator(selector).first();
      const count = await locator.count();
      if (count > 0) {
        await locator.waitFor({ state: 'hidden', timeout });
      }
    } catch {
      // 遮罩超时或页面已跳转时不阻断后续检测
    }
  }
}

/**
 * 判断当前模块是否作为主入口脚本直接运行
 */
export function isDirectRun(importMetaUrl) {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(importMetaUrl));
}

/**
 * 解析版次规格字符串或数字数组（支持 "1-4"、"1,2,3"、"1-2,4"）
 * @param {string|number[]|null|undefined} spec
 * @param {number[]} fallback
 * @returns {number[]}
 */
export function parseEditionsSpec(spec, fallback = [1]) {
  if (spec === undefined || spec === null || spec === '') {
    return [...fallback];
  }

  const result = new Set();
  if (Array.isArray(spec)) {
    for (const item of spec) {
      const n = Number(item);
      if (Number.isInteger(n) && n >= 1 && n <= 20) {
        result.add(n);
      }
    }
  } else {
    const tokens = String(spec)
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const rangeMatch = /^(\d+)\s*[-~～]\s*(\d+)$/.exec(token);
      if (rangeMatch) {
        const start = Math.max(1, Number(rangeMatch[1]));
        const end = Math.min(20, Number(rangeMatch[2]));
        if (start <= end) {
          for (let n = start; n <= end; n += 1) {
            result.add(n);
          }
        }
        continue;
      }
      const single = Number(token);
      if (Number.isInteger(single) && single >= 1 && single <= 20) {
        result.add(single);
      }
    }
  }

  if (result.size === 0) {
    return [...fallback];
  }

  return Array.from(result)
    .sort((a, b) => a - b)
    .slice(0, 12);
}

/**
 * 计算“百年前的今天”对应的日期与民国纪年（自动处理闰年 2 月 29 日回退 28 日）
 */
export function getHundredYearsAgoDate({ offsetDays = 0, baseDate = new Date() } = {}) {
  const base = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + Number(offsetDays || 0));
  const pad = (n) => String(n).padStart(2, '0');

  const todayIso = `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}`;
  const targetYear = base.getFullYear() - 100;
  const month = base.getMonth() + 1;
  let day = base.getDate();

  const isLeap = (y) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  if (month === 2 && day === 29 && !isLeap(targetYear)) {
    day = 28;
  }

  const isoDate = `${targetYear}-${pad(month)}-${pad(day)}`;
  return {
    todayIso,
    isoDate,
    minguo: toMinguoDate(isoDate),
  };
}

/**
 * 尝试动态加载可选模块（如内部平台运营扩展模块）；仅当模块文件不存在时返回 null。
 */
export async function tryImportOptional(relativePath, fromMetaUrl) {
  try {
    const resolved = new URL(relativePath, fromMetaUrl).href;
    return await import(resolved);
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

/**
 * 对 YYYY-MM-DD 日期进行按天偏移（基于 UTC，避免夏令时与本地时区漂移）
 */
export function shiftIsoDate(isoDate, offsetDays = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(offsetDays || 0)));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/**
 * 将 YYYY-MM-DD 转为中文简写日期（与基准日期同年输出“12月26日”，跨年输出“1927年1月1日”）
 */
export function formatShortDateCn(isoDate, baseIsoDate = '') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return String(isoDate || '').trim();
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  const baseMatch = /^(\d{4})-\d{2}-\d{2}$/.exec(String(baseIsoDate || '').trim());
  if (baseMatch && Number(baseMatch[1]) === y) {
    return `${mo}月${da}日`;
  }
  return `${y}年${mo}月${da}日`;
}

/**
 * 格式化报刊出处：若见报日期与事件归档日期不同，自动前置见报日期（如“12月26日《大公报》第2版”）
 */
export function formatSourceCitation(src, baseDate = '') {
  const paperName = String(src?.paper_name || '').trim();
  const edition = String(src?.edition || '第1版').trim() || '第1版';
  if (!paperName) return '';
  const paperDate = String(src?.paper_date || '').trim();
  const datePrefix =
    paperDate && /^\d{4}-\d{2}-\d{2}$/.test(paperDate) && baseDate && paperDate !== baseDate
      ? formatShortDateCn(paperDate, baseDate)
      : '';
  return `${datePrefix}《${paperName}》${edition}`;
}

/**
 * 获取事件归档前瞻窗口天数（默认 2，即扫描 T、T+1、T+2 三天报纸；范围 0~3）
 */
export function getEventLookaheadDays(override) {
  const raw = override !== undefined && override !== null && override !== ''
    ? override
    : process.env.EVENT_LOOKAHEAD_DAYS;
  if (raw === undefined || raw === null || raw === '') return 2;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 2;
  return Math.max(0, Math.min(3, Math.round(n)));
}
