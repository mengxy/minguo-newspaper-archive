import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  fileExists,
  getHundredYearsAgoDate,
  isDirectRun,
  readJson,
  toMinguoDate,
} from './utils.js';

export const DEFAULT_XHS_COVER_PROMPT_TEMPLATE = [
  'Flat front-facing full-bleed Xiaohongshu cover graphic design, 3:4 aspect ratio.',
  'The background is an antique, yellowed, weathered 1920s Chinese Republican-era newspaper texture with blurred, faint, unreadable vintage vertical Chinese movable-type print and aged paper stains.',
  "In the prominent central focal area, very large bold vintage Chinese serif typography fills most of the card width and reads '百年前的今天：{MM} 月 {DD} 日' as the main headline, with a concise subtitle directly below it reading '{关键词1} · {关键词2} · {民国中文纪年}' in a still-readable large serif font (about 60% of the headline size), framed subtly by a warm aged paper card overlay with classic editorial double-line borders so the text stands out clearly against the blurred newspaper background.",
  'The headline and subtitle must be large, high-contrast and comfortably readable at thumbnail size; no website address, domain, watermark, QR code or contact details anywhere in the image.',
  'Render only the text listed above. Do not add any other words, names, dates, times, locations, contact details, or placeholder fields.',
].join(' ');

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function numberToChinese(num) {
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0 || n >= 100) return String(num);
  if (n < 10) return CN_DIGITS[n];
  if (n === 10) return '十';
  if (n < 20) return `十${CN_DIGITS[n - 10]}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ''}`;
}

/**
 * 将 YYYY-MM-DD 转为中文民国纪年（例如 1926-11-29 -> 民国十五年）
 */
export function rocYearToChineseEra(dateIso, fallbackEra = '') {
  try {
    const info = toMinguoDate(dateIso);
    if (info.isBeforeMinguo) {
      return info.eraLabel || fallbackEra || '清末';
    }
    if (info.rocYear === 1) return '民国元年';
    return `民国${numberToChinese(info.rocYear)}年`;
  } catch {
    return fallbackEra || '民国时期';
  }
}

function normalizeKeyword(raw) {
  let s = String(raw || '')
    .replace(/\*\*/g, '')
    .replace(/[《》〈〉「」『』""''()（）【】[\]?!！？。…]/g, '')
    .replace(/^(?:\d+[.、]\s*|【[^】]+】\s*)/, '')
    .trim();
  if (!s) return '';
  const clause = s.split(/[，,：:｜|；;]/)[0].trim();
  s = clause || s;
  if (s.length > 7) {
    const compressed = s
      .replace(/(?:正式|再次|全面|继续|迅速|将|宣告|披露|召开|举行|陷入|面临)/g, '')
      .trim();
    if (compressed.length >= 3 && compressed.length <= 8) {
      s = compressed;
    }
  }
  if (s.length > 7) {
    s = s.slice(0, 6);
  }
  return s;
}

/**
 * 从汇总稿 Markdown 中提取 2 个核心封面关键词（优先显式 `### 封面关键词`，其次头条前两条）
 */
export function extractCoverKeywords(digestMarkdown = '', fallbackHeadline = '') {
  const text = String(digestMarkdown || '');

  // 1. 优先读取显式声明的封面关键词小节
  const secMatch = /^#{1,4}\s*封面关键词[^\r\n]*\r?\n+([^\r\n#>]+)/m.exec(text);
  const inlineMatch = /^封面关键词[：:]\s*([^\r\n]+)$/m.exec(text);
  const rawExplicit = (secMatch?.[1] || inlineMatch?.[1] || '')
    .replace(/[`*]/g, '')
    .trim();
  if (rawExplicit) {
    const parts = rawExplicit
      .split(/[·•｜|/、,，\s]+/)
      .map(normalizeKeyword)
      .filter((w) => w.length >= 2);
    if (parts.length >= 2) {
      return [parts[0], parts[1]];
    }
  }

  // 2. 从“今日头条要闻 / 今日硬核看点”区块提取前两条核心标题
  const collected = [];
  const lines = text.split(/\r?\n/);
  let inTopSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,3}\s+(?:一、)?今日(?:头条要闻|核心看点|要闻|硬核看点|报纸看点)/.test(line)) {
      inTopSection = true;
      continue;
    }
    if (inTopSection && /^#{1,2}\s+/.test(line) && !/^###\s+/.test(line)) {
      break;
    }
    if (!inTopSection) continue;

    const boldBullet = /^(?:[-*]|\d+\.)\s+\*\*(.+?)\*\*/.exec(line);
    const subHeading = /^###\s+(?:\d+[.、]\s*)?(.+)$/.exec(line);
    const rawCandidate = boldBullet?.[1] || subHeading?.[1] || '';
    const kw = normalizeKeyword(rawCandidate);
    if (kw && kw.length >= 2 && !collected.includes(kw)) {
      collected.push(kw);
      if (collected.length >= 2) return [collected[0], collected[1]];
    }
  }

  // 3. 回退到备选标题或主标题拆分
  const firstTitleMatch =
    /^\s*1\.\s+\*\*《?([^*\r\n》]+?)》?\*\*/m.exec(text) ||
    /^\s*1\.\s+([^\r\n]+)/m.exec(text);
  const headlineSource = firstTitleMatch?.[1] || fallbackHeadline || '';
  const cleanedHeadline = headlineSource.replace(
    /^(?:百年前的今天|\d{4}年\d{1,2}月\d{1,2}日)[：:｜|\s]+/,
    ''
  );
  const splitParts = cleanedHeadline
    .split(/[：:｜|，,与和及下的]/g)
    .map(normalizeKeyword)
    .filter((w) => w.length >= 2 && !/备选|导语|双城记/.test(w));

  for (const p of splitParts) {
    if (!collected.includes(p)) {
      collected.push(p);
      if (collected.length >= 2) return [collected[0], collected[1]];
    }
  }

  if (collected.length === 1) {
    return [collected[0], '百年旧报'];
  }
  return ['时局要闻', '百年旧报'];
}

/**
 * 生成指定日期的小红书 3:4 复古封面生图 Prompt
 */
export function buildXhsCoverPrompt({
  date,
  minguoDate = '',
  digestMarkdown = '',
  headline = '',
  keywords = null,
  template = DEFAULT_XHS_COVER_PROMPT_TEMPLATE,
} = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
    ? String(date)
    : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;

  const month = String(Number(safeDate.slice(5, 7)));
  const day = String(Number(safeDate.slice(8, 10)));
  const eraChinese = rocYearToChineseEra(safeDate, minguoDate);

  let kwPair;
  if (Array.isArray(keywords) && keywords.length >= 2) {
    kwPair = [normalizeKeyword(keywords[0]) || '时局要闻', normalizeKeyword(keywords[1]) || '百年旧报'];
  } else {
    kwPair = extractCoverKeywords(digestMarkdown, headline);
  }

  const prompt = String(template || DEFAULT_XHS_COVER_PROMPT_TEMPLATE)
    .split('{MM}')
    .join(month)
    .split('{DD}')
    .join(day)
    .split('{关键词1}')
    .join(kwPair[0])
    .split('{关键词2}')
    .join(kwPair[1])
    .split('{民国中文纪年}')
    .join(eraChinese);

  return {
    date: safeDate,
    month,
    day,
    eraChinese,
    keywords: kwPair,
    mainHeadline: `百年前的今天：${month} 月 ${day} 日`,
    subtitle: `${kwPair[0]} · ${kwPair[1]} · ${eraChinese}`,
    prompt,
  };
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      keywords: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  node src/cover-prompt.js [--date YYYY-MM-DD] [--keywords 词1,词2] [--json]
`);
    return;
  }

  const targetDate =
    values.date && /^\d{4}-\d{2}-\d{2}$/.test(values.date)
      ? values.date
      : getHundredYearsAgoDate({ offsetDays: 0 }).isoDate;
  const outputDir = path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
  const metaPath = path.join(outputDir, `${targetDate}_meta.json`);
  const digestPath = path.join(outputDir, `${targetDate}_百年前的今天_汇总稿.md`);

  let minguoDate = '';
  if (await fileExists(metaPath)) {
    const meta = await readJson(metaPath).catch(() => ({}));
    minguoDate = meta?.minguo_date || '';
  }
  const digestMarkdown = (await fileExists(digestPath))
    ? await fs.readFile(digestPath, 'utf-8').catch(() => '')
    : '';
  const customKw = values.keywords
    ? values.keywords
        .split(/[,，·]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  const result = buildXhsCoverPrompt({
    date: targetDate,
    minguoDate,
    digestMarkdown,
    keywords: customKw,
  });

  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.prompt);
  }
}

if (isDirectRun(import.meta.url)) {
  runCli().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
