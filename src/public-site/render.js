import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildXhsCoverPrompt } from '../cover-prompt.js';
import { buildArticleShortId, buildArticleTitleSlug } from './d1-sync.js';
import {
  fileExists,
  formatSourceCitation,
  getHundredYearsAgoDate,
  readJson,
  toMinguoDate,
} from '../utils.js';
import { ensureOptimizedClip, ensureOptimizedCover, ensureOptimizedMedia, ensureOptimizedXhsCard } from './media.js';

function getTimelinePath() {
  return path.resolve(process.cwd(), process.env.TIMELINE_PATH || './data/timeline.json');
}

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

export function getDefaultCacheDir() {
  return path.resolve(process.cwd(), process.env.PUBLIC_CACHE_DIR || './public-cache/media');
}

export function getPublicSiteConfig(overrides = {}) {
  const siteUrl = (overrides.siteUrl || process.env.PUBLIC_SITE_URL || 'https://bainian.today').replace(
    /\/+$/,
    ''
  );
  const siteName = overrides.siteName || process.env.PUBLIC_SITE_NAME || '百年前的今天';
  const rawX = (overrides.socialXUrl ?? process.env.PUBLIC_SOCIAL_X_URL ?? 'https://x.com/bainianToday').trim();
  const rawGithub = (
    overrides.githubUrl ??
    process.env.PUBLIC_GITHUB_URL ??
    'https://github.com/mengxy/minguo-newspaper-archive'
  ).trim();
  const githubUrl = rawGithub.toLowerCase() === 'none' ? '' : rawGithub;
  const cfWebAnalyticsToken = (
    overrides.cfWebAnalyticsToken ??
    process.env.PUBLIC_CF_WEB_ANALYTICS_TOKEN ??
    ''
  ).trim();
  const socialLinks = [
    { label: '关注 X (@bainianToday)', url: rawX.toLowerCase() === 'none' ? '' : rawX },
    { label: '小红书主页', url: (overrides.socialXhsUrl || process.env.PUBLIC_SOCIAL_XHS_URL || '').trim() },
    { label: '微博主页', url: (overrides.socialWeiboUrl || process.env.PUBLIC_SOCIAL_WEIBO_URL || '').trim() },
    { label: '即刻主页', url: (overrides.socialJikeUrl || process.env.PUBLIC_SOCIAL_JIKE_URL || '').trim() },
  ].filter((item) => item.url);
  return { siteUrl, siteName, socialLinks, githubUrl, cfWebAnalyticsToken };
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

const PAPER_PRIORITY = [
  '申报',
  '大公报',
  '人民日报',
  '益世报',
  '中央日报',
  '新华日报',
  '晨报',
  '时报',
  '民国日报',
  '顺天时报',
  '世界日报',
  '大刚报',
  '华北日报',
];

const PAPER_CATALOG = {
  申报: {
    slug: 'shenbao',
    sameAs: 'https://www.wikidata.org/wiki/Q1075126',
    desc: '创刊于1872年上海，近代中国历史最悠久、影响最大的商业日报之一。',
  },
  大公报: {
    slug: 'dagongbao',
    sameAs: 'https://www.wikidata.org/wiki/Q1062052',
    desc: '创刊于1902年天津，以“不党、不卖、不私、不盲”著称的近代重要全国性报刊。',
  },
  人民日报: {
    slug: 'renminribao',
    sameAs: 'https://www.wikidata.org/wiki/Q54340',
    desc: '中国共产党中央委员会机关报。',
  },
  益世报: {
    slug: 'yishibao',
    sameAs: 'https://www.wikidata.org/wiki/Q11085566',
    desc: '创刊于1915年天津，民国时期北方重要民间大型日报。',
  },
  中央日报: {
    slug: 'zhongyangribao',
    sameAs: 'https://www.wikidata.org/wiki/Q709692',
    desc: '民国时期重要政论与全国性时事报刊。',
  },
  新华日报: {
    slug: 'xinhuaribao',
    sameAs: 'https://www.wikidata.org/wiki/Q10912028',
    desc: '创刊于1938年汉口，抗日战争与解放战争时期重要报刊。',
  },
  晨报: {
    slug: 'chenbao',
    sameAs: 'https://www.wikidata.org/wiki/Q10924881',
    desc: '创刊于北京，新文化运动与北洋时期重要舆论阵地。',
  },
  时报: {
    slug: 'shibao',
    desc: '清末民初上海重要维新派与时事报刊。',
  },
  民国日报: {
    slug: 'minguoribao',
    desc: '创刊于1916年上海，民国时期重要革命与政论日报。',
  },
  顺天时报: {
    slug: 'shuntianshibao',
    desc: '1901年创刊于北京，北洋时期京津重要时事与政局报刊。',
  },
  世界日报: {
    slug: 'shijieribao',
    desc: '1925年成舍我创办于北京，以新闻详实著称的重要民营日报。',
  },
  大刚报: {
    slug: 'dagangbao',
    desc: '民国时期重要地方与全国性时事报刊。',
  },
  华北日报: {
    slug: 'huabeiribao',
    desc: '民国时期华北地区重要日报。',
  },
};

function getPaperMeta(name) {
  if (PAPER_CATALOG[name]) return { name, ...PAPER_CATALOG[name] };
  const hex = Buffer.from(String(name || 'paper'), 'utf8').toString('hex').slice(0, 12);
  return {
    name,
    slug: `paper-${hex}`,
    desc: `《${name}》历史报刊高清影印与每日新闻归档。`,
  };
}

export function getArchivePapers(archive) {
  const map = new Map();
  for (const day of archive.days) {
    for (const name of day.paper_names || []) {
      if (!map.has(name)) {
        const meta = getPaperMeta(name);
        map.set(name, { ...meta, days: [], pageCount: 0 });
      }
      const entry = map.get(name);
      entry.days.push(day);
      entry.pageCount += (day.papers || []).filter((p) => p.paper_name === name).length;
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => getPaperPriority(a.name) - getPaperPriority(b.name) || a.name.localeCompare(b.name, 'zh-CN')
  );
}

function getPaperPriority(name) {
  const idx = PAPER_PRIORITY.indexOf(name);
  return idx === -1 ? 999 : idx;
}

function sanitizePublicEvent(rawEvent) {
  const s = String(rawEvent || '')
    .replace(/[（(][^）)]*连续追踪[^）)]*[）)]/g, '')
    .trim();
  if (!s || /^(?:连续区间抓取|自定义日期抓取|按日期范围抓取|批量抓取)/.test(s)) {
    return '';
  }
  return s;
}

function truncateText(text, maxLen = 28) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

function cleanCandidateHeadline(raw) {
  let s = String(raw || '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
  if (s.startsWith('《') && s.endsWith('》') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^(?:百年前的今天|\d{4}年\d{1,2}月\d{1,2}日)[：:｜|\s]+/, '').trim();
  return s;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripDigestFrontMatter(markdown) {
  const text = String(markdown || '').trim();
  if (!text) return '';
  const firstSep = text.indexOf('\n---\n');
  if (firstSep !== -1 && firstSep < 500) {
    return text.slice(firstSep + 5).trim();
  }
  return text;
}

function extractDigestPublishedAt(markdown, fallbackIso) {
  const match = /^-\s+\*\*生成时间\*\*[：:]\s*([^\r\n]+)$/m.exec(String(markdown || ''));
  if (match) {
    const candidate = match[1].trim();
    if (!Number.isNaN(Date.parse(candidate))) {
      return candidate;
    }
  }
  return fallbackIso;
}

function parseDigestForPublic(markdown, fallbackTitle, fallbackDesc, fallbackPublishedAt) {
  const publishedAt = extractDigestPublishedAt(markdown, fallbackPublishedAt);
  const body = stripDigestFrontMatter(markdown);
  if (!body) {
    return {
      headline: fallbackTitle,
      candidateTitles: [],
      excerpt: fallbackDesc,
      contextMarkdown: '',
      bodyMarkdown: '',
      publishedAt,
    };
  }

  const lines = body.split(/\r?\n/);
  const outLines = [];
  const contextLines = [];
  let headline = fallbackTitle;
  const candidateTitles = [];
  let pickedTitle = false;
  let inTitleCandidates = false;
  let inCoverKeywords = false;
  let inContextSection = false;
  let inOpsSection = false; // 推荐配图顺序 / 话题标签等运营向小节，只给内部与 Bot 用，不上阅读页
  let expectingLead = false;
  let leadParagraph = '';
  let seenRealContent = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (inCoverKeywords) {
      if (!line) continue;
      if (line === '---') {
        inCoverKeywords = false;
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) {
        inCoverKeywords = false;
      } else {
        inCoverKeywords = false;
        continue;
      }
    }

    if (inOpsSection) {
      if (/^#{1,4}\s+/.test(line) || line === '---') {
        inOpsSection = false;
      } else {
        continue;
      }
    }

    if (/^#{1,4}\s*[#*\s]*(?:推荐配图|配图顺序|话题标签|发布标签)/.test(line)) {
      inOpsSection = true;
      continue;
    }

    if (/^#{1,4}\s*封面关键词/.test(line)) {
      inCoverKeywords = true;
      continue;
    }

    if (/^封面关键词[：:]/.test(line)) {
      continue;
    }

    if (inContextSection) {
      if (line === '---') {
        inContextSection = false;
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) {
        inContextSection = false;
      } else {
        if (line) contextLines.push(rawLine);
        continue;
      }
    }

    if (inTitleCandidates) {
      if (!line) continue;
      const listMatch = /^(?:\d+\.|[-*])\s+(.+)$/.exec(line);
      if (listMatch) {
        const cleaned = cleanCandidateHeadline(listMatch[1]);
        if (cleaned) {
          candidateTitles.push(cleaned);
          if (!pickedTitle) {
            headline = cleaned;
            pickedTitle = true;
          }
        }
        continue;
      }
      if (line === '---') {
        inTitleCandidates = false;
        continue;
      }
      if (/^#{1,4}\s+/.test(line) || /^\*\*.+\*\*$/.test(line)) {
        inTitleCandidates = false;
      } else {
        continue;
      }
    }

    if (
      /^#{1,4}\s+.*备选.*标题/.test(line) ||
      /^(?:\d+\.\s*)?\*\*.*备选.*标题\*\*$/.test(line)
    ) {
      inTitleCandidates = true;
      continue;
    }

    if (
      /^#{1,4}\s*(?:\*\*)?(?:时代背景速览|30秒读懂当日历史坐标)(?:\*\*)?$/.test(line) ||
      /^(?:\d+\.\s*)?\*\*(?:时代背景速览|30秒读懂当日历史坐标)\*\*$/.test(line)
    ) {
      inContextSection = true;
      continue;
    }

    if (
      !seenRealContent &&
      /^#{1,3}\s+.*(?:百年前的今天|综合日报|发布稿)/.test(line)
    ) {
      continue;
    }

    if (
      /^#{1,4}\s*(?:\*\*)?(?:卷首导语|开篇导语)(?:\*\*)?$/.test(line) ||
      /^(?:\d+\.\s*)?\*\*(?:卷首导语|开篇导语)\*\*$/.test(line)
    ) {
      expectingLead = true;
      continue;
    }

    if (line.startsWith('>') && /漫漶处标|不作补白|以下只据影印可辨/.test(line)) {
      continue;
    }

    if (!seenRealContent && (!line || line === '---')) {
      continue;
    }

    if (expectingLead && line && line !== '---' && !line.startsWith('#') && !line.startsWith('>')) {
      const cleanLead = line.replace(/\*\*/g, '').replace(/`([^`]+)`/g, '$1').trim();
      if (cleanLead.length >= 12) {
        leadParagraph = cleanLead;
        expectingLead = false;
      }
    }

    if (line && line !== '---') {
      seenRealContent = true;
    }
    outLines.push(rawLine);
  }

  while (outLines.length > 0 && (!outLines[0].trim() || outLines[0].trim() === '---')) {
    outLines.shift();
  }
  while (
    outLines.length > 0 &&
    (!outLines[outLines.length - 1].trim() || outLines[outLines.length - 1].trim() === '---')
  ) {
    outLines.pop();
  }

  const contextMarkdown = contextLines.join('\n').trim();
  const bodyMarkdown = outLines.join('\n').trim();

  if (!leadParagraph) {
    const plainChunks = [];
    for (const rawLine of outLines) {
      const l = rawLine.trim();
      if (!l || l === '---' || l.startsWith('#') || l.startsWith('>')) continue;
      const clean = l
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/`([^`]+)`/g, '$1')
        .trim();
      if (clean.length >= 16) {
        plainChunks.push(clean);
      }
      if (plainChunks.join(' ').length >= 150) break;
    }
    leadParagraph = plainChunks.join(' ').replace(/\s+/g, ' ').trim();
  }

  const excerpt = leadParagraph
    ? leadParagraph.length > 145
      ? `${leadParagraph.slice(0, 142)}…`
      : leadParagraph
    : fallbackDesc;

  return { headline, candidateTitles, excerpt, contextMarkdown, bodyMarkdown, publishedAt };
}

function formatInlineMarkdown(escapedLine, linkPaperRef = null) {
  let html = escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  if (typeof linkPaperRef === 'function') {
    const parts = html.split(/(<[^>]+>)/g);
    let insideButton = false;
    html = parts
      .map((part, idx) => {
        if (idx % 2 === 1) {
          if (/^<button\b/i.test(part)) insideButton = true;
          else if (/^<\/button>/i.test(part)) insideButton = false;
          return part;
        }
        return insideButton ? part : linkPaperRef(part);
      })
      .join('');
  }
  return html;
}

export function renderMarkdownToHtml(markdown, options = {}) {
  const { alreadyStripped = false, linkPaperRef = null } = options;
  const body = alreadyStripped ? String(markdown || '').trim() : stripDigestFrontMatter(markdown);
  if (!body) return '';

  const lines = body.split(/\r?\n/);
  const out = [];
  let listType = null;
  let pendingBlank = false;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      pendingBlank = true;
      continue;
    }
    if (line === '---') {
      closeList();
      pendingBlank = false;
      out.push('<hr />');
      continue;
    }
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      closeList();
      pendingBlank = false;
      const level = Math.min(4, hMatch[1].length + 1);
      out.push(`<h${level}>${formatInlineMarkdown(escapeHtml(hMatch[2]), linkPaperRef)}</h${level}>`);
      continue;
    }
    if (line.startsWith('>')) {
      closeList();
      pendingBlank = false;
      const quoteText = line.replace(/^>\s*/, '');
      out.push(`<blockquote>${formatInlineMarkdown(escapeHtml(quoteText), linkPaperRef)}</blockquote>`);
      continue;
    }
    const ulMatch = /^[-*]\s+(.+)$/.exec(line);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        out.push('<ul>');
      }
      pendingBlank = false;
      out.push(`<li>${formatInlineMarkdown(escapeHtml(ulMatch[1]), linkPaperRef)}</li>`);
      continue;
    }
    const olMatch = /^(\d+)\.\s+(.+)$/.exec(line);
    if (olMatch) {
      const olNum = Number.parseInt(olMatch[1], 10);
      const olText = olMatch[2];
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        out.push(Number.isFinite(olNum) && olNum !== 1 ? `<ol start="${olNum}">` : '<ol>');
      }
      pendingBlank = false;
      out.push(`<li>${formatInlineMarkdown(escapeHtml(olText), linkPaperRef)}</li>`);
      continue;
    }

    if (
      listType &&
      out.length > 0 &&
      out[out.length - 1].endsWith('</li>') &&
      (!pendingBlank || /^[ \t]{2,}\S/.test(rawLine))
    ) {
      out[out.length - 1] = `${out[out.length - 1].slice(0, -5)}<br />${formatInlineMarkdown(
        escapeHtml(line),
        linkPaperRef
      )}</li>`;
      pendingBlank = false;
      continue;
    }

    closeList();
    pendingBlank = false;
    out.push(`<p>${formatInlineMarkdown(escapeHtml(line), linkPaperRef)}</p>`);
  }
  closeList();
  return out.join('\n');
}

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await mapper(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * 加载并构建仅含公开可浏览内容的《百年前的今天》档案索引与 WebP 优化资源
 */
export async function loadPublicArchive(options = {}) {
  const cacheDir = options.cacheDir || getDefaultCacheDir();
  const mediaUrlPrefix = options.mediaUrlPrefix || '/media';
  const today100 = getHundredYearsAgoDate({ offsetDays: 0 });
  const sinceDate = String(options.sinceDate ?? process.env.PUBLIC_SINCE_DATE ?? '1926-11-29').trim();
  const untilToday100 =
    options.untilToday100 !== undefined
      ? Boolean(options.untilToday100)
      : process.env.PUBLIC_UNTIL_TODAY_100 !== 'false';
  const untilDate = untilToday100 ? today100.isoDate : '9999-12-31';
  const outputDir = getOutputDir();
  const timelinePath = getTimelinePath();

  const timelineEventMap = new Map();
  if (await fileExists(timelinePath)) {
    try {
      const list = await readJson(timelinePath);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item?.date && item?.event) {
            timelineEventMap.set(item.date, item.event);
          }
        }
      }
    } catch {
      // 忽略损坏的 timeline
    }
  }

  const outputEntries = (await fileExists(outputDir)) ? await fs.readdir(outputDir) : [];
  const metaFiles = outputEntries.filter((name) => /^\d{4}-\d{2}-\d{2}_meta\.json$/.test(name));

  const dayList = [];
  const catalogByDate = new Map();
  const archiveDbPath = path.join(outputDir, 'archive.sqlite');
  if (await fileExists(archiveDbPath)) {
    let db = null;
    try {
      db = new DatabaseSync(archiveDbPath, { readOnly: true });
      const pageRows = db
        .prepare(
          `SELECT paper_date, paper_name, edition, edition_number, article_count
           FROM pages
           WHERE paper_date >= ? AND paper_date <= ?
           ORDER BY paper_date ASC, paper_name ASC, edition_number ASC`
        )
        .all(sinceDate, untilDate);
      const artRows = db
        .prepare(
          `SELECT article_id, paper_date, paper_name, edition, edition_number,
                  article_type, category, title, summary, importance_hint
           FROM articles
           WHERE paper_date >= ? AND paper_date <= ?
           ORDER BY paper_date ASC, importance_hint DESC, top_y ASC, article_id ASC`
        )
        .all(sinceDate, untilDate);

      for (const p of pageRows) {
        if (!catalogByDate.has(p.paper_date)) {
          catalogByDate.set(p.paper_date, { pages: [], articles: [] });
        }
        catalogByDate.get(p.paper_date).pages.push({
          ...p,
          paper_slug: getPaperMeta(p.paper_name).slug,
        });
      }
      for (const a of artRows) {
        if (!catalogByDate.has(a.paper_date)) {
          catalogByDate.set(a.paper_date, { pages: [], articles: [] });
        }
        const paperSlug = getPaperMeta(a.paper_name).slug;
        const shortId = buildArticleShortId(a.article_id, a.paper_date, paperSlug, a.edition_number);
        const titleSlug = buildArticleTitleSlug(a.title);
        catalogByDate.get(a.paper_date).articles.push({
          ...a,
          paper_slug: paperSlug,
          short_id: shortId,
          article_path: titleSlug
            ? `/article/${encodeURIComponent(shortId)}/${encodeURIComponent(titleSlug)}/`
            : `/article/${encodeURIComponent(shortId)}/`,
        });
      }
    } catch {
      // ignore optional archive.sqlite read errors
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close error
      }
    }
  }
  let rawBytesTotal = 0;
  let optimizedThumbBytesTotal = 0;
  let optimizedViewBytesTotal = 0;
  let totalPages = 0;

  for (const metaFile of metaFiles) {
    const metaPath = path.join(outputDir, metaFile);
    let meta;
    try {
      meta = await readJson(metaPath);
    } catch {
      continue;
    }
    const date = meta?.date;
    if (!date || !Array.isArray(meta.papers)) continue;
    if (sinceDate && sinceDate.toLowerCase() !== 'all' && date < sinceDate) {
      continue;
    }
    if (untilToday100 && date > today100.isoDate) {
      continue;
    }

    const validRawPapers = [];
    for (const paper of meta.papers) {
      const filename = paper.image_path ? path.basename(paper.image_path) : '';
      if (!filename) continue;
      const diskPath = path.join(outputDir, filename);
      if (!(await fileExists(diskPath))) continue;
      validRawPapers.push({ ...paper, filename, diskPath });
    }
    if (validRawPapers.length === 0) continue;

    const optimizedPapers = await mapConcurrent(validRawPapers, 4, async (paper) => {
      const edLabel = paper.edition || '第1版';
      const edNum = Number(paper.edition_number) || Number(/^第(\d+)版$/.exec(edLabel)?.[1]) || 1;
      const opt = await ensureOptimizedMedia(paper.diskPath, paper.filename, cacheDir, mediaUrlPrefix);
      const rawBytes = Number(paper.bytes) || 0;
      rawBytesTotal += rawBytes;
      optimizedThumbBytesTotal += opt.thumbBytes;
      optimizedViewBytesTotal += opt.viewBytes;
      totalPages += 1;

      return {
        paper_name: paper.paper_name,
        edition: edLabel,
        edition_number: edNum,
        source_label:
          paper.source === 'read.nlc.cn'
            ? '中国国家图书馆'
            : paper.source === 'modernhistory.org.cn'
              ? '抗战与近代文献平台'
              : paper.source || '馆藏数字平台',
        raw_filename: paper.filename,
        raw_url: `${mediaUrlPrefix}/raw/${encodeURIComponent(paper.filename)}`,
        raw_bytes: rawBytes,
        thumb_url: opt.thumbUrl,
        thumb_path: opt.thumbPath,
        thumb_filename: opt.thumbFilename,
        thumb_width: opt.thumbWidth,
        thumb_height: opt.thumbHeight,
        thumb_bytes: opt.thumbBytes,
        view_url: opt.viewUrl,
        view_path: opt.viewPath,
        view_filename: opt.viewFilename,
        view_width: opt.viewWidth,
        view_height: opt.viewHeight,
        view_bytes: opt.viewBytes,
      };
    });

    optimizedPapers.sort(
      (a, b) =>
        getPaperPriority(a.paper_name) - getPaperPriority(b.paper_name) ||
        a.paper_name.localeCompare(b.paper_name, 'zh-CN') ||
        a.edition_number - b.edition_number
    );

    let minguoDate = meta.minguo_date || '';
    if (!minguoDate) {
      try {
        minguoDate = toMinguoDate(date).eraLabel;
      } catch {
        minguoDate = '';
      }
    }

    const digestFilename = `${date}_百年前的今天_汇总稿.md`;
    const digestPath = path.join(outputDir, digestFilename);
    let digestMarkdown = '';
    if (await fileExists(digestPath)) {
      digestMarkdown = await fs.readFile(digestPath, 'utf-8').catch(() => '');
    }

    const paperNames = [...new Set(optimizedPapers.map((p) => p.paper_name))];
    const rawEvent = timelineEventMap.get(date) || meta.event || '';
    const cleanEvent = sanitizePublicEvent(rawEvent);
    const fallbackTitle =
      cleanEvent ||
      `${paperNames
        .slice(0, 3)
        .map((n) => `《${n}》`)
        .join('')}当日原报影印`;
    const fallbackDesc = `收录${paperNames
      .map((n) => `《${n}》`)
      .join('、')}等 ${optimizedPapers.length} 个高清历史版面影印，点击可放大阅览当日铅字报道与时代广告。`;
    const fallbackPublishedAt = meta.scraped_at || `${date}T00:00:00Z`;

    const { headline, candidateTitles, excerpt, contextMarkdown, bodyMarkdown, publishedAt } =
      parseDigestForPublic(digestMarkdown, fallbackTitle, fallbackDesc, fallbackPublishedAt);

    const coverInfo = buildXhsCoverPrompt({
      date,
      minguoDate,
      digestMarkdown,
      headline,
    });
    const rawCoverPath = path.join(outputDir, `${date}_小红书头图.png`);
    let optimizedCover = null;
    if (await fileExists(rawCoverPath)) {
      optimizedCover = await ensureOptimizedCover(rawCoverPath, date, cacheDir, mediaUrlPrefix).catch(
        () => null
      );
    }

    const newsItems = [];
    const newsClips = [];
    const itemsJsonPath = path.join(outputDir, `${date}_新闻条目.json`);
    if (await fileExists(itemsJsonPath)) {
      try {
        const itemsData = await readJson(itemsJsonPath);
        const selectedItems = [...(itemsData?.items || [])]
          .filter((it) => it.selected !== false)
          .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

        for (const item of selectedItems) {
          newsItems.push({
            id: item.id || '',
            order: item.order ?? 999,
            event_date: item.event_date || date,
            title: item.title || '',
            category: item.category || '',
            importance: item.importance ?? 3,
            summary: item.summary || '',
            sources: (item.sources || []).map((s) => ({
              paper_date: s.paper_date || date,
              paper_name: s.paper_name || '',
              edition: s.edition || '第1版',
            })),
          });
          const clipSources = [];
          for (const src of item.sources || []) {
            if (!src?.clip_file) continue;
            const rawClipPath = path.join(outputDir, 'clips', date, src.clip_file);
            if (!(await fileExists(rawClipPath))) continue;
            try {
              const optClip = await ensureOptimizedClip(
                rawClipPath,
                date,
                src.clip_file,
                cacheDir,
                mediaUrlPrefix
              );
              const edLabel = src.edition || '第1版';
              const edNum =
                Number(/^第(\d+)版$/.exec(edLabel)?.[1]) || 1;
              clipSources.push({
                paper_date: src.paper_date || date,
                paper_name: src.paper_name,
                edition: edLabel,
                edition_number: edNum,
                box_2d: Array.isArray(src.box_2d) && src.box_2d.length === 4 ? src.box_2d : null,
                clip_url: optClip.clipUrl,
                clip_path: optClip.clipPath,
                clip_filename: optClip.clipFilename,
                width: optClip.width,
                height: optClip.height,
                bytes: optClip.bytes,
              });
            } catch {
              // ignore failed clip optimization
            }
          }
          if (clipSources.length > 0) {
            newsClips.push({
              item_id: item.id,
              event_date: item.event_date || date,
              title: item.title || '',
              category: item.category || '',
              summary: item.summary || '',
              sources: clipSources,
            });
          }
        }
      } catch {
        // ignore invalid items JSON
      }
    }

    const xhsCards = [];
    const xhsCardsManifestPath = path.join(outputDir, 'xhs-cards', date, 'cards.json');
    if (await fileExists(xhsCardsManifestPath)) {
      try {
        const manifest = await readJson(xhsCardsManifestPath);
        for (const c of manifest?.cards || []) {
          if (!c?.card_file) continue;
          const rawCardPath = path.join(outputDir, 'xhs-cards', date, c.card_file);
          if (!(await fileExists(rawCardPath))) continue;
          try {
            const optCard = await ensureOptimizedXhsCard(
              rawCardPath,
              date,
              c.card_file,
              cacheDir,
              mediaUrlPrefix
            );
            xhsCards.push({
              index: Number(c.index) || xhsCards.length + 1,
              item_id: c.item_id || '',
              title: c.title || '',
              paper_name: c.paper_name || '',
              edition: c.edition || '第1版',
              card_url: optCard.cardUrl,
              card_path: optCard.cardPath,
              card_filename: optCard.cardFilename,
              width: optCard.width,
              height: optCard.height,
              bytes: optCard.bytes,
            });
          } catch {
            // ignore failed card optimization
          }
        }
      } catch {
        // ignore invalid cards manifest
      }
    }

    // 封面优先挑选优先级最高报纸的第1版，内页仍包含全部报纸与版面
    const coverPaper =
      optimizedPapers.find((p) => p.edition_number === 1) || optimizedPapers[0];

    dayList.push({
      date,
      year: date.slice(0, 4),
      minguo_date: minguoDate,
      event: cleanEvent,
      headline,
      candidate_titles: candidateTitles,
      excerpt,
      has_digest: Boolean(bodyMarkdown),
      digest_markdown: digestMarkdown,
      context_markdown: contextMarkdown,
      digest_body_markdown: bodyMarkdown,
      xhs_cover_keywords: coverInfo.keywords,
      xhs_cover_prompt: coverInfo.prompt,
      xhs_cover_image: optimizedCover,
      news_items: newsItems,
      news_clips: newsClips,
      xhs_cards: xhsCards,
      catalog_pages: catalogByDate.get(date)?.pages || [],
      catalog_articles: catalogByDate.get(date)?.articles || [],
      paper_names: paperNames,
      papers: optimizedPapers,
      cover: coverPaper,
      scraped_at: meta.scraped_at || `${date}T00:00:00Z`,
      published_at: publishedAt,
    });
  }

  const daysAsc = [...dayList].sort((a, b) => a.date.localeCompare(b.date));
  const days = [...dayList].sort((a, b) => b.date.localeCompare(a.date));

  const featuredDay =
    days.find((d) => d.date === today100.isoDate) ||
    days.find((d) => d.has_digest) ||
    days[0] ||
    null;

  const yearMap = new Map();
  for (const d of days) {
    if (!yearMap.has(d.year)) yearMap.set(d.year, []);
    yearMap.get(d.year).push(d);
  }
  const years = Array.from(yearMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));

  return {
    generatedAt: new Date().toISOString(),
    today100,
    featuredDay,
    days,
    daysAsc,
    years,
    stats: {
      totalDays: days.length,
      totalPages,
      totalDigests: days.filter((d) => d.has_digest).length,
      rawBytesTotal,
      optimizedThumbBytesTotal,
      optimizedViewBytesTotal,
    },
  };
}

const CRITICAL_CSS = `
:root{--bg:#F5F0E6;--card:#FAF7F0;--inset:#EDE5D6;--ink:#1C1917;--sub:#57534E;--muted:#78716C;--red:#9B2226;--red-soft:rgba(155,34,38,.09);--line:#D6CEBE;--strong:#292524;--serif:"Songti SC","STSong","Noto Serif SC","SimSun",Georgia,serif;--sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);line-height:1.65;-webkit-font-smoothing:antialiased}
a{color:inherit}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
.wrap{max-width:1160px;margin:0 auto;padding:14px 20px 56px}
.pub-header{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--strong);padding:12px 20px}
.pub-brand-row{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
.pub-brand{display:flex;align-items:center;gap:12px;text-decoration:none;min-width:0}
.seal-logo{width:42px;height:42px;display:block;flex-shrink:0;object-fit:contain}
.brand-title{margin:0;font-family:var(--serif);font-size:clamp(20px,2.6vw,26px);font-weight:800;letter-spacing:.05em;line-height:1.2}
.brand-sub{margin:2px 0 0;font-size:12px;color:var(--sub)}
.brand-mobile-right{display:none;align-items:center;gap:8px;flex-shrink:0}
.brand-date-mobile{display:none;font-family:var(--mono);font-size:13px;font-weight:700;color:var(--red);white-space:nowrap;flex-shrink:0}
.mobile-gh-link{display:inline-flex;align-items:center;gap:4px;text-decoration:none;font-size:12px;font-weight:700;padding:3px 8px;border:1px solid var(--strong);background:var(--bg);color:var(--strong);white-space:nowrap;line-height:1.3}
.mobile-gh-link:hover{background:var(--strong);color:var(--bg)}
.mobile-gh-link svg,.nav-gh svg,.share-pill-gh svg{width:14px;height:14px;display:block;flex-shrink:0}
.pub-nav{display:flex;gap:8px;align-items:center;flex-wrap:nowrap}
.nav-link{text-decoration:none;font-size:13px;font-weight:600;padding:5px 11px;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer;font-family:inherit;white-space:nowrap}
.nav-link:hover,.nav-link.active{border-color:var(--strong);background:var(--strong);color:var(--bg)}
.nav-rand{border-color:rgba(155,34,38,.35);color:var(--red)}
.nav-rand:hover{border-color:var(--red);background:var(--red);color:#fff}
.nav-gh{display:inline-flex;align-items:center;gap:5px;border-color:var(--strong);color:var(--strong)}
.nav-gh .gh-star{font-size:11px;padding-left:6px;border-left:1px solid var(--line);color:var(--red);font-weight:700}
.nav-gh:hover .gh-star{border-left-color:rgba(245,240,230,.35);color:#F5D08A}
.hero{margin-top:20px;background:var(--card);border:1px solid var(--line);border-left:5px solid var(--red);padding:24px;display:grid;grid-template-columns:minmax(0,1.3fr) minmax(240px,340px);gap:24px;align-items:center}
.tag-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.badge-red{background:var(--red);color:#fff;font-size:12px;font-weight:700;padding:2px 9px}
.badge-era{font-family:var(--serif);font-size:13px;font-weight:700;color:var(--red);background:var(--red-soft);border:1px solid rgba(155,34,38,.25);padding:2px 8px}
.badge-digest{font-size:12px;font-weight:700;color:var(--strong);background:var(--inset);border:1px solid var(--line);padding:2px 8px}
.date-mono{font-family:var(--mono);font-size:14px;font-weight:700;color:var(--sub)}
.hero-title{margin:12px 0 10px;font-family:var(--serif);font-size:clamp(22px,2.8vw,30px);line-height:1.35}
.hero-excerpt{margin:0 0 16px;color:var(--sub);font-size:15px}
.hero-meta{font-size:12px;color:var(--muted);margin-bottom:18px}
.cta-row{display:flex;gap:10px;flex-wrap:wrap}
.btn-read{display:inline-block;text-decoration:none;background:var(--red);color:#fff;padding:10px 18px;font-size:14px;font-weight:700;border:1px solid var(--red)}
.btn-sec{display:inline-block;text-decoration:none;background:var(--bg);color:var(--ink);padding:10px 16px;font-size:14px;font-weight:600;border:1px solid var(--strong)}
.hero-cover{display:block;border:1px solid var(--line);background:#e8e0d0;overflow:hidden}
.hero-cover img{display:block;width:100%;height:auto;aspect-ratio:3/4.1;object-fit:cover;object-position:top center}
.sec-head{margin:30px 0 14px;padding-bottom:8px;border-bottom:2px solid var(--strong);display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
.sec-head h2,.sec-head h1{margin:0;font-family:var(--serif);font-size:21px}
.year-strip{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.year-pill{text-decoration:none;font-family:var(--mono);font-size:12px;padding:4px 10px;border:1px solid var(--line);background:var(--card);color:var(--sub)}
.year-pill:hover{border-color:var(--red);color:var(--red)}
.card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(265px,1fr));gap:18px}
.day-card{background:var(--card);border:1px solid var(--line);display:flex;flex-direction:column;text-decoration:none;transition:transform .16s ease,box-shadow .16s ease}
.day-card:hover{transform:translateY(-2px);box-shadow:0 10px 24px rgba(28,25,23,.1);border-color:var(--strong)}
.card-thumb{position:relative;aspect-ratio:3/3.8;background:#e8e0d0;overflow:hidden;border-bottom:1px solid var(--line)}
.card-thumb img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.card-ribbon{position:absolute;top:8px;left:8px;background:var(--red);color:#fff;font-size:11px;font-weight:700;padding:2px 7px}
.card-count{position:absolute;top:8px;right:8px;background:rgba(28,25,23,.84);color:#fff;font-size:11px;padding:2px 7px;font-family:var(--mono)}
.card-body{padding:13px 14px;display:flex;flex-direction:column;gap:6px;flex:1}
.card-date{font-family:var(--mono);font-size:12px;color:var(--red);font-weight:700}
.card-title{margin:0;font-family:var(--serif);font-size:17px;line-height:1.4;color:var(--ink)}
.card-desc{margin:0;font-size:13px;color:var(--sub);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.card-foot{margin-top:auto;padding-top:8px;border-top:1px dashed var(--line);font-size:11px;color:var(--muted)}
.breadcrumb{margin:16px 0;font-size:12px;color:var(--muted);display:flex;gap:6px;flex-wrap:wrap}
.breadcrumb a{text-decoration:none;color:var(--sub)}
.article-box{background:var(--card);border:1px solid var(--line);padding:24px 28px}
.article-title{margin:10px 0 8px;font-family:var(--serif);font-size:clamp(22px,3vw,30px);line-height:1.35}
.article-meta{font-size:13px;color:var(--sub);padding-bottom:14px;border-bottom:1px solid var(--line);margin-bottom:18px}
.article-body{font-size:16px;line-height:1.85;color:var(--ink)}
.article-body>p:first-child{font-size:16.5px;padding:12px 15px;background:var(--inset);border-left:3px solid var(--red);color:var(--strong)}
.article-body h2,.article-body h3,.article-body h4{font-family:var(--serif);margin:24px 0 10px;color:var(--ink)}
.article-body h2{font-size:21px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.article-body h3{font-size:18px}
.article-body blockquote{margin:12px 0;padding:10px 14px;background:var(--inset);border-left:3px solid var(--red);color:var(--sub);font-size:14px}
.article-body ul,.article-body ol{padding-left:22px}
.article-body li{margin:8px 0}
.article-body hr{border:none;border-top:1px dashed var(--line);margin:20px 0}
.context-card{margin:16px 0 20px;background:var(--inset);border:1px solid var(--line);border-left:4px solid var(--strong);padding:12px 16px}
.context-head{font-family:var(--serif);font-size:15px;font-weight:700;color:var(--strong);cursor:pointer;list-style:none}
.context-head::-webkit-details-marker{display:none}
.context-body{margin-top:8px;font-size:14px;line-height:1.72;color:var(--sub)}
.context-body p{margin:6px 0}
.context-body ul{margin:6px 0;padding-left:18px}
.share-card{margin-top:24px;background:var(--card);border:1px solid var(--line);border-left:4px solid var(--red);padding:18px 20px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
.share-cover-box{flex:0 0 92px;width:92px;border:1px solid var(--strong);background:var(--inset);overflow:hidden}
.share-cover-box img{display:block;width:100%;height:auto;aspect-ratio:3/4;object-fit:cover}
.share-main{flex:1 1 280px;min-width:0}
.share-title{margin:0 0 4px;font-family:var(--serif);font-size:17px}
.share-desc{margin:0 0 12px;font-size:13px;color:var(--sub)}
.share-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.share-btn{appearance:none;background:var(--red);color:#fff;border:1px solid var(--red);padding:7px 14px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;text-decoration:none}
.share-pill{text-decoration:none;background:var(--bg);color:var(--ink);border:1px solid var(--line);padding:7px 12px;font-size:13px;font-weight:600}
.share-pill:hover{border-color:var(--strong)}
.share-pill-gh{display:inline-flex;align-items:center;gap:6px;border-color:var(--strong);color:var(--strong)}
.share-pill-gh:hover{background:var(--strong);color:var(--bg)}
.paper-ref{appearance:none;background:var(--red-soft);color:var(--red);border:none;border-bottom:1px dashed rgba(155,34,38,.55);padding:0 4px;margin:0 1px;font:inherit;font-weight:600;cursor:pointer;border-radius:2px}
.paper-ref:hover{background:var(--red);color:#fff}
.clips-section{margin-top:26px;padding-top:18px;border-top:1px dashed var(--line)}
.clips-head{margin:0 0 12px;font-family:var(--serif);font-size:18px;color:var(--ink)}
.clips-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.clip-card{background:var(--inset);border:1px solid var(--line);display:flex;flex-direction:column;transition:border-color .15s ease}
.clip-card:hover{border-color:var(--strong)}
.clip-card-head{padding:10px 12px 6px;font-family:var(--serif);font-size:14.5px;font-weight:700;line-height:1.4;color:var(--ink)}
.clip-card-img-wrap{appearance:none;border:none;background:#faf5ea;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:8px;margin:0;cursor:pointer;display:flex;align-items:center;justify-content:center;height:210px;width:100%;overflow:hidden}
.clip-card-img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block}
.clip-card-foot{padding:8px 12px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:12px;color:var(--sub)}
.xhs-cards-details{margin-top:14px;width:100%;border-top:1px dashed var(--line);padding-top:10px}
.xhs-cards-summary{font-size:13px;font-weight:600;color:var(--strong);cursor:pointer;user-select:none}
.xhs-cards-strip{margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}
.xhs-card-item{background:var(--bg);border:1px solid var(--line);padding:6px;display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:var(--sub)}
.xhs-card-thumb{display:block;width:100%;height:auto;aspect-ratio:3/4;object-fit:cover;border:1px solid var(--line)}
.xhs-card-dl{text-decoration:none;color:var(--red);font-weight:600;text-align:center}
.scans-wrap{margin-top:26px}
.paper-group{background:var(--card);border:1px solid var(--line);padding:18px 20px;margin-bottom:18px}
.paper-group-title{margin:0 0 14px;font-family:var(--serif);font-size:20px;display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;border-bottom:1px solid var(--line);padding-bottom:8px}
.scan-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px}
.scan-fig{margin:0;border:1px solid var(--line);background:var(--bg);cursor:pointer}
.scan-fig:hover{border-color:var(--strong)}
.scan-fig img{width:100%;height:auto;aspect-ratio:3/4.1;object-fit:cover;object-position:top center;display:block}
.scan-cap{padding:8px 10px;font-size:12px;display:flex;justify-content:space-between;gap:6px;color:var(--sub)}
.pager{margin-top:24px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
.pager a{text-decoration:none;background:var(--card);border:1px solid var(--line);padding:10px 14px;font-size:13px;font-weight:600}
.pager a:hover{border-color:var(--strong)}
.archive-filter{display:flex;gap:10px;margin:16px 0;flex-wrap:wrap;align-items:center}
.archive-filter input{flex:1 1 260px;padding:9px 12px;border:1px solid var(--line);background:var(--card);font-size:14px}
.filter-tabs{display:flex;gap:8px;flex-wrap:wrap}
.filter-tab{padding:8px 12px;border:1px solid var(--line);background:var(--card);font-size:13px;font-weight:600;color:var(--sub);cursor:pointer;font-family:inherit}
.filter-tab.active,.filter-tab:hover{border-color:var(--strong);background:var(--strong);color:var(--bg)}
.year-block{background:var(--card);border:1px solid var(--line);padding:18px 20px;margin-bottom:16px}
.year-heading{margin:0 0 12px;font-family:var(--serif);font-size:22px;border-bottom:1px solid var(--line);padding-bottom:6px;display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap}
.aeo-qa{margin-top:22px;padding:16px 18px;background:var(--inset);border:1px solid var(--line);border-left:4px solid var(--strong)}
.aeo-qa-head{margin:0 0 10px;font-family:var(--serif);font-size:16px;color:var(--strong)}
.aeo-qa-list{margin:0;display:grid;gap:10px}
.aeo-qa-item dt{font-weight:700;font-size:14px;color:var(--ink);margin-bottom:2px}
.aeo-qa-item dd{margin:0;font-size:13.5px;line-height:1.65;color:var(--sub)}
.aeo-qa-foot{margin-top:10px;padding-top:8px;border-top:1px dashed var(--line);font-size:12px;color:var(--muted);display:flex;gap:12px;flex-wrap:wrap}
.aeo-qa-foot a{color:var(--sub)}
.archive-list{list-style:none;padding:0;margin:0;display:grid;gap:10px}
.archive-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px dashed var(--line)}
.archive-row:last-child{border-bottom:none;padding-bottom:0}
.archive-row a{text-decoration:none;font-weight:600}
.archive-row a:hover{color:var(--red)}
.pub-footer{margin-top:34px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.lb{position:fixed;inset:0;z-index:999;background:#12100e;color:#f5f0e6;display:flex;flex-direction:column}
.lb.hidden{display:none}
.lb-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 16px;background:#1e1b18;border-bottom:1px solid #35302a;flex-wrap:wrap}
.lb-ctrls{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.lb-btn{background:#292524;border:1px solid #44403c;color:#f5f0e6;padding:6px 10px;font-size:12px;cursor:pointer;text-decoration:none}
.lb-view{flex:1;overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:grab;position:relative;touch-action:none}
.lb-stage{position:relative;display:inline-block;line-height:0;transform-origin:center center}
.lb-stage img{display:block;max-width:none;max-height:none}
.lb-highlight{position:absolute;border:3px solid #dc2626;background:rgba(220,38,38,.12);box-shadow:0 0 0 2px rgba(255,255,255,.78),0 0 18px rgba(220,38,38,.45);pointer-events:none;box-sizing:border-box}
.lb-highlight.hidden{display:none}
@media(max-width:820px){.wrap{padding:8px 10px 40px}.pub-header{padding:8px 12px;border-top-width:3px}.pub-brand-row{gap:8px;flex-wrap:nowrap}.pub-brand{gap:8px}.seal-logo{width:32px;height:32px}.brand-title{font-size:18px;letter-spacing:.03em;white-space:nowrap}.brand-sub{display:none}.brand-mobile-right{display:inline-flex}.brand-date-mobile{display:inline-block}.pub-nav{display:none}.hero{grid-template-columns:minmax(0,1fr);padding:16px;gap:14px}.article-box{padding:16px}.sec-head{margin:20px 0 10px}.sec-head h2,.sec-head h1{font-size:18px}}
`.trim();

const GITHUB_ICON_SVG =
  '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>';

export function renderLayout({
  title,
  description,
  canonicalPath,
  ogType = 'website',
  ogImageUrl = null,
  ogImageAlt = '',
  markdownPath = null,
  jsonLdList = [],
  activeNav = 'home',
  allDates = [],
  headerDate = '',
  siteConfig,
  contentHtml,
  extraScript = '',
}) {
  const { siteUrl, siteName, githubUrl = '', cfWebAnalyticsToken = '' } = siteConfig;
  const canonicalUrl = `${siteUrl}${canonicalPath}`;
  const absOgImage = ogImageUrl
    ? ogImageUrl.startsWith('http')
      ? ogImageUrl
      : `${siteUrl}${ogImageUrl}`
    : '';
  const altText = ogImageAlt || title;
  const ogImageTag = absOgImage
    ? `<meta property="og:image" content="${escapeHtml(absOgImage)}" />\n  <meta property="og:image:alt" content="${escapeHtml(altText)}" />`
    : '';
  const twitterImageTag = absOgImage
    ? `<meta name="twitter:image" content="${escapeHtml(absOgImage)}" />\n  <meta name="twitter:image:alt" content="${escapeHtml(altText)}" />`
    : '';
  const markdownAltTag = markdownPath
    ? `<link rel="alternate" type="text/markdown" title="${escapeHtml(title)} (Markdown)" href="${escapeHtml(markdownPath)}" />`
    : '';
  const ldScripts = jsonLdList
    .map((obj) => `<script type="application/ld+json">${safeJsonLd(obj)}</script>`)
    .join('\n  ');
  const randomBtnHtml =
    allDates.length > 1
      ? `<button type="button" class="nav-link nav-rand" id="randDayBtn" data-dates="${escapeHtml(
          allDates.join(',')
        )}">随机翻一天</button>`
      : '';
  const randomScript =
    allDates.length > 1
      ? `<script>(function(){var b=document.getElementById('randDayBtn');if(!b)return;b.addEventListener('click',function(){var d=(b.dataset.dates||'').split(',').filter(Boolean);if(!d.length)return;var m=/\\/day\\/(\\d{4}-\\d{2}-\\d{2})\\//.exec(location.pathname);var c=m?m[1]:'';var p=d.length>1&&c?d.filter(function(x){return x!==c;}):d;location.href='/day/'+p[Math.floor(Math.random()*p.length)]+'/';});})();</script>`
      : '';
  const githubNavHtml = githubUrl
    ? `<a class="nav-link nav-gh" href="${escapeHtml(
        githubUrl
      )}" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 查看开源仓库并点 Star">${GITHUB_ICON_SVG}<span>GitHub</span><span class="gh-star">★ Star</span></a>`
    : '';
  const githubMobileHtml = githubUrl
    ? `<a class="mobile-gh-link" href="${escapeHtml(
        githubUrl
      )}" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 查看开源仓库并点 Star">${GITHUB_ICON_SVG}<span>Star</span></a>`
    : '';
  const githubFooterHtml = githubUrl
    ? ` · <a href="${escapeHtml(githubUrl)}" target="_blank" rel="noopener noreferrer">GitHub 开源</a>`
    : '';
  const cfBeaconScript = cfWebAnalyticsToken
    ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({
        token: cfWebAnalyticsToken,
      }).replace(/'/g, '&#39;')}'></script>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="icon" href="/favicon.ico?v=2" sizes="any" />
  <link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" />
  <link rel="icon" href="/favicon-48x48.png?v=2" type="image/png" sizes="48x48" />
  <link rel="icon" href="/favicon-192x192.png?v=2" type="image/png" sizes="192x192" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteName)} RSS" href="/feed.xml" />
  ${markdownAltTag}
  <meta property="og:locale" content="zh_CN" />
  <meta property="og:site_name" content="${escapeHtml(siteName)}" />
  <meta property="og:type" content="${escapeHtml(ogType)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  ${ogImageTag}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  ${twitterImageTag}
  <style>${CRITICAL_CSS}</style>
  ${ldScripts}
</head>
<body>
  <div class="wrap">
    <header class="pub-header">
      <div class="pub-brand-row">
        <a class="pub-brand" href="/">
          <img class="seal-logo" src="/logo.png?v=2" alt="百年今日" width="42" height="42" decoding="async" />
          <div>
            <p class="brand-title">${escapeHtml(siteName)}</p>
            <p class="brand-sub">左图右史 · 每日 00:00 翻开百年前的民国老报头版</p>
          </div>
        </a>
        ${
          headerDate || githubMobileHtml
            ? `<div class="brand-mobile-right">${
                headerDate ? `<span class="brand-date-mobile">${escapeHtml(headerDate)}</span>` : ''
              }${githubMobileHtml}</div>`
            : ''
        }
        <nav class="pub-nav" aria-label="主导航">
          <a class="nav-link nav-home ${activeNav === 'home' ? 'active' : ''}" href="/">左图右史</a>
          <a class="nav-link ${activeNav === 'archive' ? 'active' : ''}" href="/archive/">往期目录</a>
          <a class="nav-link ${activeNav === 'search' ? 'active' : ''}" href="/search">全文检索</a>
          ${randomBtnHtml}
          ${githubNavHtml}
        </nav>
      </div>
    </header>
    <main>
      ${contentHtml}
    </main>
    <footer class="pub-footer" data-nosnippet>
      <span><strong>${escapeHtml(siteName)}</strong> · 报刊影印源于公开历史数字文献馆藏，新闻汇总由 AI 辅助辨识与编校，仅供历史阅读与研究参考。</span>
      <span><a href="/">左图右史首页</a> · <a href="/archive/">编年总目录</a>${githubFooterHtml} · <a href="/sitemap.xml">站点地图</a> · <a href="/feed.xml">RSS 订阅</a> · <a href="/llms.txt">AI 索引 (llms.txt)</a></span>
    </footer>
  </div>
  ${randomScript}
  ${extraScript}
  ${cfBeaconScript}
</body>
</html>`;
}

function renderShareFollowCard(day, siteConfig) {
  if (!day) return { html: '', script: '' };
  const shareUrl = `${siteConfig.siteUrl}/day/${day.date}/`;
  const shareTitle = `${day.date}${day.minguo_date ? `（${day.minguo_date}）` : ''} ${day.headline}`;
  const coverBoxHtml = day.xhs_cover_image
    ? `<div class="share-cover-box"><img src="${escapeHtml(day.xhs_cover_image.coverUrl)}" alt="${escapeHtml(
        day.date
      )} 分享封面图" width="${day.xhs_cover_image.width}" height="${
        day.xhs_cover_image.height
      }" loading="lazy" decoding="async" /></div>`
    : '';
  const saveCoverBtn = day.xhs_cover_image
    ? `<a class="share-pill" href="${escapeHtml(day.xhs_cover_image.coverUrl)}" download="${escapeHtml(
        `${day.date}_百年前的今天_封面.webp`
      )}">保存 3:4 分享封面</a>`
    : '';
  const socialPills = (siteConfig.socialLinks || [])
    .map(
      (s) =>
        `<a class="share-pill" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
          s.label
        )}</a>`
    )
    .join('');
  const githubPill = siteConfig.githubUrl
    ? `<a class="share-pill share-pill-gh" href="${escapeHtml(
        siteConfig.githubUrl
      )}" target="_blank" rel="noopener noreferrer">${GITHUB_ICON_SVG}<span>GitHub 开源 · Star</span></a>`
    : '';

  const xhsCardsHtml =
    Array.isArray(day.xhs_cards) && day.xhs_cards.length > 0
      ? `<details class="xhs-cards-details">
          <summary class="xhs-cards-summary">🎴 展开查看 / 保存本期 3:4 小红书切片图文卡（${day.xhs_cards.length} 张）</summary>
          <div class="xhs-cards-strip">
            ${day.xhs_cards
              .map(
                (c, i) => `
              <div class="xhs-card-item">
                <a href="${escapeHtml(c.card_url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(c.title)}">
                  <img class="xhs-card-thumb" src="${escapeHtml(c.card_url)}" alt="${escapeHtml(c.title)}" width="${c.width}" height="${c.height}" loading="lazy" decoding="async" />
                </a>
                <a class="xhs-card-dl" href="${escapeHtml(c.card_url)}" download="${escapeHtml(
                  `${day.date}_card_${String(c.index || i + 1).padStart(2, '0')}.webp`
                )}">↓ 下载图 ${c.index || i + 1}</a>
              </div>
            `
              )
              .join('')}
          </div>
        </details>`
      : '';

  const html = `
    <section class="share-card" id="follow-share" aria-label="追更与分享">
      ${coverBoxHtml}
      <div class="share-main">
        <h3 class="share-title">每天凌晨 00:00 同步更新「百年前的今天」</h3>
        <p class="share-desc">收藏 <strong>bainian.today</strong> 每天来看百年前的老报头条${
          day.xhs_cover_image ? '；手机端可直接长按或保存左侧 3:4 复古封面图分享到朋友圈或小红书。' : '，或一键复制链接分享给同好。'
        }${
          siteConfig.githubUrl ? '本站老报采集、AI 版面识读与建站代码已开源至 GitHub，欢迎 Star 支持。' : ''
        }</p>
        <div class="share-actions">
          <button type="button" class="share-btn" id="pubShareBtn">一键分享本期</button>
          ${saveCoverBtn}
          ${socialPills}
          ${githubPill}
        </div>
      </div>
      ${xhsCardsHtml}
    </section>
  `;

  const script = `<script>(function(){var b=document.getElementById('pubShareBtn');if(!b)return;var t=${safeJsonLd(
    shareTitle
  )},u=${safeJsonLd(
    shareUrl
  )};b.addEventListener('click',function(){if(navigator.share){navigator.share({title:t,url:u}).catch(function(){});return;}var txt=t+'\\n'+u;if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){b.textContent='✓ 已复制分享链接';setTimeout(function(){b.textContent='一键分享本期';},2000);}).catch(function(){});}});})();</script>`;

  return { html, script };
}

function renderDayCardHtml(day) {
  const cover = day.cover;
  return `
    <a class="day-card" href="/day/${escapeHtml(day.date)}/">
      <div class="card-thumb">
        <img src="${escapeHtml(cover.thumb_url)}" alt="${escapeHtml(day.date)}《${escapeHtml(
          cover.paper_name
        )}》${escapeHtml(cover.edition)}影印" width="${cover.thumb_width}" height="${
          cover.thumb_height
        }" loading="lazy" decoding="async" />
        ${day.has_digest ? '<span class="card-ribbon">含新闻汇总</span>' : ''}
        <span class="card-count">${day.papers.length} 版</span>
      </div>
      <div class="card-body">
        <span class="card-date">${escapeHtml(day.date)}${day.minguo_date ? ` · ${escapeHtml(day.minguo_date)}` : ''}</span>
        <h3 class="card-title">${escapeHtml(day.headline)}</h3>
        <p class="card-desc">${escapeHtml(day.excerpt)}</p>
        <div class="card-foot">${day.paper_names.map((n) => `《${escapeHtml(n)}》`).join(' ')}</div>
      </div>
    </a>
  `;
}

/**
 * 渲染首页（聚焦“历史上的今天” + 每日新闻深度汇总 + 历史原报影印典藏）
 */
export function renderHomePage(archive, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const featured = archive.featuredDay;
  const allDates = archive.days.map((d) => d.date);

  let heroHtml = `<div class="article-box"><p>暂无已发布的报刊归档。</p></div>`;
  if (featured) {
    const isToday100 = featured.date === archive.today100.isoDate;
    const cover = featured.cover;
    heroHtml = `
      <section class="hero" aria-label="百年前的今天焦点">
        <div>
          <div class="tag-row">
            <span class="badge-red">${isToday100 ? '百年前的今天' : '精选历史当日'}</span>
            <span class="date-mono">${escapeHtml(featured.date)}</span>
            ${featured.minguo_date ? `<span class="badge-era">${escapeHtml(featured.minguo_date)}</span>` : ''}
            ${featured.has_digest ? '<span class="badge-digest">深度汇总</span>' : ''}
          </div>
          <h1 class="hero-title">${escapeHtml(featured.headline)}</h1>
          <p class="hero-excerpt">${escapeHtml(featured.excerpt)}</p>
          <div class="hero-meta">
            收录报刊：${featured.paper_names.map((n) => `《${escapeHtml(n)}》`).join('、')} · 共 ${
              featured.papers.length
            } 个高清版面
          </div>
          <div class="cta-row">
            <a class="btn-read" href="/day/${escapeHtml(featured.date)}/">${
              featured.has_digest ? '阅读完整新闻汇总 →' : '浏览当日报纸版面 →'
            }</a>
            ${
              archive.stats.totalDays > 1
                ? `<a class="btn-sec" href="/archive/">浏览全部 ${archive.stats.totalDays} 期归档</a>`
                : `<a class="btn-sec" href="/day/${escapeHtml(featured.date)}/#scans">查看全部 ${featured.papers.length} 个原版影印</a>`
            }
          </div>
        </div>
        <a class="hero-cover" href="/day/${escapeHtml(featured.date)}/">
          <img src="${escapeHtml(cover.thumb_url)}" alt="${escapeHtml(
            featured.date
          )}《${escapeHtml(cover.paper_name)}》${escapeHtml(cover.edition)}" width="${cover.thumb_width}" height="${
            cover.thumb_height
          }" fetchpriority="high" decoding="async" />
        </a>
      </section>
    `;
  }

  const yearPills = archive.years
    .map(([yr, list]) => `<a class="year-pill" href="/archive/#y-${yr}">${yr}年 (${list.length})</a>`)
    .join('');

  const otherDigests = archive.days
    .filter((d) => d.has_digest && (!featured || d.date !== featured.date))
    .slice(0, 6);
  const digestSectionHtml =
    otherDigests.length > 0
      ? `
    <div class="sec-head">
      <h2>每日新闻深度汇总</h2>
      <a class="nav-link" href="/archive/#digests">全部含汇总期次 (${archive.stats.totalDigests}) →</a>
    </div>
    <section class="card-grid" aria-label="每日新闻深度汇总">${otherDigests.map(renderDayCardHtml).join('\n')}</section>
  `
      : '';

  const shownDates = new Set(otherDigests.map((d) => d.date));
  if (featured) shownDates.add(featured.date);
  const recentDays = archive.days.filter((d) => !shownDates.has(d.date)).slice(0, 12);

  let lowerSectionHtml = '';
  if (recentDays.length > 0) {
    const cardsHtml = recentDays.map(renderDayCardHtml).join('\n');
    lowerSectionHtml = `
      <div class="sec-head">
        <h2>历史原报影印典藏</h2>
        <a class="nav-link" href="/archive/">查看全部 ${archive.stats.totalDays} 期 →</a>
      </div>
      <div class="year-strip" aria-label="按年份快速索引">${yearPills}</div>
      <section class="card-grid" aria-label="历史报刊影印卡片">${cardsHtml}</section>
    `;
  } else if (featured) {
    const byPaper = new Map();
    for (const p of featured.papers) {
      if (!byPaper.has(p.paper_name)) byPaper.set(p.paper_name, []);
      byPaper.get(p.paper_name).push(p);
    }
    const paperCardsHtml = Array.from(byPaper.entries())
      .map(([paperName, list]) => {
        const firstEdition = list.find((p) => p.edition_number === 1) || list[0];
        const edRange = list.map((p) => p.edition).join('、');
        return `
          <a class="day-card" href="/day/${escapeHtml(featured.date)}/#paper-${escapeHtml(
            encodeURIComponent(paperName)
          )}">
            <div class="card-thumb">
              <img src="${escapeHtml(firstEdition.thumb_url)}" alt="${escapeHtml(
                featured.date
              )}《${escapeHtml(paperName)}》${escapeHtml(firstEdition.edition)}影印" width="${
                firstEdition.thumb_width
              }" height="${firstEdition.thumb_height}" loading="lazy" decoding="async" />
              <span class="card-count">${list.length} 版</span>
            </div>
            <div class="card-body">
              <span class="card-date">${escapeHtml(firstEdition.source_label)}</span>
              <h3 class="card-title">《${escapeHtml(paperName)}》</h3>
              <p class="card-desc">已收录 ${escapeHtml(edRange)}，点击可进入原版影印与高清缩放阅览。</p>
            </div>
          </a>
        `;
      })
      .join('\n');

    lowerSectionHtml = `
      <div class="sec-head">
        <h2>${escapeHtml(featured.date)} 收录报刊一览</h2>
        <a class="nav-link" href="/day/${escapeHtml(featured.date)}/">进入阅读完整汇总 →</a>
      </div>
      <section class="card-grid" aria-label="当日收录报刊一览">${paperCardsHtml}</section>
    `;
  }

  const shareFollow = renderShareFollowCard(featured, siteConfig);
  const mapWb = overrides.mapWorkbench || null;
  const mapSectionHtml = mapWb ? `<style>${mapWb.css}</style>${mapWb.html}` : '';

  const contentHtml = `
    ${mapSectionHtml}
    <div class="sec-head" style="margin-top:26px">
      <h2>今日焦点与原报头版快览</h2>
      ${featured ? `<a class="nav-link" href="/day/${escapeHtml(featured.date)}/">进入阅读完整版 →</a>` : ''}
    </div>
    ${heroHtml}
    ${digestSectionHtml}
    ${lowerSectionHtml}
    ${shareFollow.html}
  `;

  const description = featured
    ? `${featured.date}${featured.minguo_date ? `（${featured.minguo_date}）` : ''}百年前的今天：汇集《申报》《大公报》《益世报》《晨报》等高清原版影印与当日要闻——${featured.excerpt}`
    : '百年前的今天历史报纸在线阅读与归档，汇集《申报》《大公报》《益世报》《晨报》等高清原版影印与每日新闻摘要。';

  const sameAs = Array.from(
    new Set([
      ...(siteConfig.socialLinks || []).map((s) => s.url),
      ...(siteConfig.githubUrl ? [siteConfig.githubUrl] : []),
    ])
  );
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: siteConfig.siteName,
    alternateName: '百年前的今天 · 民国老报纸数字档案',
    url: `${siteConfig.siteUrl}/`,
    description,
    inLanguage: 'zh-CN',
    ...(sameAs.length ? { sameAs } : {}),
  };
  const datasetLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: `${siteConfig.siteName}历史报刊数字档案数据集`,
    description:
      '每日同步更新百年前当天的《申报》《大公报》《益世报》《晨报》《民国日报》等民国老报纸高清原版影印、版面全文识读与历史新闻摘要数据集，支持按日期、报刊检索及 JSON/RSS 订阅。',
    url: `${siteConfig.siteUrl}/`,
    temporalCoverage: '1926/1949',
    license: 'https://creativecommons.org/licenses/by-nc/4.0/',
    inLanguage: 'zh-CN',
    creator: {
      '@type': 'Organization',
      name: siteConfig.siteName,
      url: `${siteConfig.siteUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${siteConfig.siteUrl}/logo.png`,
        width: 512,
        height: 512,
      },
    },
    distribution: [
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: `${siteConfig.siteUrl}/today.json`,
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/rss+xml',
        contentUrl: `${siteConfig.siteUrl}/feed.xml`,
      },
    ],
  };

  return renderLayout({
    title: featured
      ? `${siteConfig.siteName} · 民国老报纸每日原版影印与历史新闻（${featured.date}）`
      : `${siteConfig.siteName} · 民国老报纸每日原版影印与历史新闻`,
    description,
    canonicalPath: '/',
    ogType: 'website',
    ogImageUrl: featured?.cover?.view_url || null,
    ogImageAlt: featured
      ? `${featured.date}《${featured.cover.paper_name}》${featured.cover.edition}原版影印`
      : siteConfig.siteName,
    jsonLdList: [jsonLd, datasetLd],
    activeNav: 'home',
    allDates,
    headerDate: featured ? featured.date : '',
    siteConfig,
    contentHtml,
    extraScript: `${mapWb ? mapWb.script : ''}\n${shareFollow.script}`,
  });
}

/**
 * 渲染单日详情页 (/day/YYYY-MM-DD/)：含 SSR 汇总文章、多报纸多版面缩略图与轻量高清阅读器
 */
export function renderDayPage(archive, date, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const includeRaw = overrides.includeRaw !== false;
  const idx = archive.daysAsc.findIndex((d) => d.date === date);
  if (idx === -1) return null;

  const day = archive.daysAsc[idx];
  const prevDay = idx > 0 ? archive.daysAsc[idx - 1] : null;
  const nextDay = idx < archive.daysAsc.length - 1 ? archive.daysAsc[idx + 1] : null;
  const allDates = archive.days.map((d) => d.date);

  const catalogPages = Array.isArray(day.catalog_pages) ? day.catalog_pages : [];
  const catalogArticles = Array.isArray(day.catalog_articles) ? day.catalog_articles : [];
  const catalogPageMap = new Map(
    catalogPages.map((cp) => [`${cp.paper_name}#${cp.edition_number}`, cp])
  );

  // 按报刊分组展示版面，并建立正文引用的精确页码索引
  const grouped = new Map();
  for (const p of day.papers) {
    if (!grouped.has(p.paper_name)) grouped.set(p.paper_name, []);
    grouped.get(p.paper_name).push(p);
  }

  let scanIdx = 0;
  const scansPayload = [];
  const scanLookup = new Map();
  const scanFirstLookup = new Map();

  const groupsHtml = Array.from(grouped.entries())
    .map(([paperName, list]) => {
      const figs = list
        .map((p) => {
          const curIdx = scanIdx++;
          const key = `${p.paper_name}#${p.edition_number}`;
          if (!scanLookup.has(key)) scanLookup.set(key, curIdx);
          if (!scanFirstLookup.has(p.paper_name)) scanFirstLookup.set(p.paper_name, curIdx);

          scansPayload.push({
            title: `${day.date} 《${p.paper_name}》 ${p.edition}`,
            viewUrl: p.view_url,
            rawUrl: includeRaw ? p.raw_url : p.view_url,
          });

          let edHint = '综合版面 · 点击放大';
          if (p.edition_number === 1) {
            edHint = list.length === 1 ? '头版影印 · 点击放大' : '报头与广告 · 点击放大';
          } else if (p.edition_number === 2 || p.edition_number === 3) {
            edHint = '时政要闻 · 点击放大';
          }

          const catPage = catalogPageMap.get(key);
          const readerBadge = catPage
            ? `<a href="/day/${escapeHtml(day.date)}/${escapeHtml(catPage.paper_slug)}/${escapeHtml(
                catPage.edition_number
              )}/" onclick="event.stopPropagation()" style="display:inline-block;margin-top:4px;font-size:11px;color:var(--accent);font-weight:600;text-decoration:underline">图文对照 (${escapeHtml(
                catPage.article_count
              )}条) →</a>`
            : '';

          return `
            <figure class="scan-fig" data-lb-idx="${curIdx}" tabindex="0" role="button" aria-label="放大阅览《${escapeHtml(
              p.paper_name
            )}》${escapeHtml(p.edition)}">
              <img src="${escapeHtml(p.thumb_url)}" alt="${escapeHtml(day.date)}《${escapeHtml(
                p.paper_name
              )}》${escapeHtml(p.edition)}" width="${p.thumb_width}" height="${
                p.thumb_height
              }" loading="lazy" decoding="async" />
              <figcaption class="scan-cap">
                <strong>${escapeHtml(p.edition)}</strong>
                <span>${edHint}</span>
                ${readerBadge}
              </figcaption>
            </figure>
          `;
        })
        .join('');

      return `
        <section class="paper-group" id="paper-${escapeHtml(encodeURIComponent(paperName))}">
          <h3 class="paper-group-title">
            <span>《${escapeHtml(paperName)}》</span>
            <span style="font-size:12px;color:var(--muted)">来源：${escapeHtml(
              list[0].source_label
            )} · 共 ${list.length} 版</span>
          </h3>
          <div class="scan-grid">${figs}</div>
        </section>
      `;
    })
    .join('');

  const sortedNames = [...day.paper_names].sort((a, b) => b.length - a.length);
  const paperNamesAlt = sortedNames.map(escapeRegExp).join('|');
  const refRegex = paperNamesAlt
    ? new RegExp(
        `(?:《([^《》\\n]{1,14})》|(?<![《\\w])(${paperNamesAlt}))\\s*(?:第\\s*(\\d+)\\s*版|头版)`,
        'g'
      )
    : /《([^《》\n]{1,14})》\s*(?:第\s*(\d+)\s*版|头版)/g;

  const linkPaperRef = (plainText) =>
    plainText.replace(refRegex, (match, m1, m2, m3) => {
      const paperName = m1 || m2;
      const edNum = m3 ? Number(m3) : 1;
      let targetIdx = scanLookup.get(`${paperName}#${edNum}`);
      if (targetIdx === undefined && !m3) {
        targetIdx = scanFirstLookup.get(paperName);
      }
      if (targetIdx === undefined) return match;
      return `<button type="button" class="paper-ref" data-lb-idx="${targetIdx}" title="点击查看《${escapeHtml(
        paperName
      )}》第${edNum}版高清影印">${match}</button>`;
    });

  const contextCardHtml = day.context_markdown
    ? `<details class="context-card" open>
        <summary class="context-head">🧭 30 秒读懂当日历史坐标（时代背景与名词速览）</summary>
        <div class="context-body">${renderMarkdownToHtml(day.context_markdown, {
          alreadyStripped: true,
          linkPaperRef,
        })}</div>
      </details>`
    : '';

  const digestHtml = day.has_digest
    ? `<div class="article-body">${renderMarkdownToHtml(day.digest_body_markdown, {
        alreadyStripped: true,
        linkPaperRef,
      })}</div>`
    : `<div class="article-body"><p>当日收录了 ${day.paper_names
        .map((n) => `《${escapeHtml(n)}》`)
        .join('、')}共 ${day.papers.length} 个高清历史版面影印，点击下方任意版面即可放大阅读原版铅字细节。</p></div>`;

  const clipsSectionHtml =
    Array.isArray(day.news_clips) && day.news_clips.length > 0
      ? (() => {
          const cards = day.news_clips
            .map((item) => {
              const primary = item.sources[0];
              const primaryCrossDay = Boolean(primary.paper_date && primary.paper_date !== day.date);
              const primaryLabel = formatSourceCitation(primary, day.date);
              const primaryIdx =
                scanLookup.get(`${primary.paper_name}#${primary.edition_number}`) ??
                scanFirstLookup.get(primary.paper_name) ??
                0;
              const primaryBoxAttr =
                !primaryCrossDay && Array.isArray(primary.box_2d)
                  ? ` data-box2d="${escapeHtml(JSON.stringify(primary.box_2d))}"`
                  : '';

              const srcButtons = item.sources
                .map((s) => {
                  const isCrossDay = Boolean(s.paper_date && s.paper_date !== day.date);
                  const label = formatSourceCitation(s, day.date);
                  if (isCrossDay) {
                    return `<a class="paper-ref" href="/day/${escapeHtml(
                      s.paper_date
                    )}/" title="该事件发生于 ${escapeHtml(day.date)}，见报于 ${escapeHtml(label)}">${escapeHtml(
                      label
                    )}</a>`;
                  }
                  const sIdx =
                    scanLookup.get(`${s.paper_name}#${s.edition_number}`) ??
                    scanFirstLookup.get(s.paper_name) ??
                    0;
                  const sBoxAttr = Array.isArray(s.box_2d)
                    ? ` data-box2d="${escapeHtml(JSON.stringify(s.box_2d))}"`
                    : '';
                  return `<button type="button" class="paper-ref" data-lb-idx="${sIdx}"${sBoxAttr} title="点击查看${escapeHtml(
                    label
                  )}整版并红框定位">${escapeHtml(label)}</button>`;
                })
                .join('');

              const clipImgEl = `<img class="clip-card-img" src="${escapeHtml(primary.clip_url)}" alt="${escapeHtml(
                item.title
              )}（${escapeHtml(primaryLabel)}局部）" width="${primary.width}" height="${
                primary.height
              }" loading="lazy" decoding="async" />`;
              const clipWrapHtml = primaryCrossDay
                ? `<a class="clip-card-img-wrap" href="${escapeHtml(
                    primary.clip_url
                  )}" target="_blank" rel="noopener" aria-label="查看${escapeHtml(primaryLabel)}局部切片「${escapeHtml(
                    item.title
                  )}」">${clipImgEl}</a>`
                : `<button type="button" class="clip-card-img-wrap" data-lb-idx="${primaryIdx}"${primaryBoxAttr} aria-label="查看${escapeHtml(
                    primaryLabel
                  )}整版并红框定位「${escapeHtml(item.title)}」">${clipImgEl}</button>`;

              return `
                <article class="clip-card">
                  <div class="clip-card-head">${escapeHtml(item.title)}</div>
                  ${clipWrapHtml}
                  <div class="clip-card-foot">原报定位：${srcButtons}</div>
                </article>
              `;
            })
            .join('');

          return `
            <section class="clips-section" id="news-clips" aria-label="原报新闻局部切片">
              <h4 class="clips-head">✂️ 原报新闻局部切片（点击切片直达整版并红框定位）</h4>
              <div class="clips-grid">${cards}</div>
            </section>
          `;
        })()
      : '';

  const shareFollow = renderShareFollowCard(day, siteConfig);
  const prevLabel = prevDay ? truncateText(prevDay.event || prevDay.headline, 28) : '';
  const nextLabel = nextDay ? truncateText(nextDay.event || nextDay.headline, 28) : '';

  const paperLinksInline = day.paper_names
    .map((n) => {
      const meta = getPaperMeta(n);
      return `<a href="/paper/${escapeHtml(meta.slug)}/">《${escapeHtml(n)}》</a>`;
    })
    .join('、');

  const faqItems = [
    {
      q: `${day.date}${day.minguo_date ? `（${day.minguo_date}）` : ''}有哪些重要历史新闻？`,
      a: `${day.headline}。${day.excerpt}`,
    },
    {
      q: `本站收录了 ${day.date} 哪些历史报刊原版影印？`,
      a: `共收录 ${day.paper_names.map((n) => `《${n}》`).join('、')} 等 ${day.papers.length} 个高清历史版面影印，支持在线放大阅览与原报出处红框定位。`,
    },
  ];

  const aeoQaHtml = `
    <section class="aeo-qa" aria-label="史料出处与核心问答">
      <h2 class="aeo-qa-head">📚 史料出处与当日速览（引用参考）</h2>
      <dl class="aeo-qa-list">
        ${faqItems
          .map(
            (item) => `<div class="aeo-qa-item"><dt>${escapeHtml(item.q)}</dt><dd>${escapeHtml(item.a)}</dd></div>`
          )
          .join('')}
      </dl>
      <div class="aeo-qa-foot">
        <span>所属年份：<a href="/year/${escapeHtml(day.year)}/">${escapeHtml(day.year)}年报刊</a></span>
        <span>收录报刊：${paperLinksInline}</span>
        <span>机器可读：<a href="/day/${escapeHtml(day.date)}/index.md" rel="nofollow">Markdown 文本</a> · <a href="/day/${escapeHtml(day.date)}/digest.json" rel="nofollow">JSON 摘要</a></span>
      </div>
    </section>
  `;

  const contentHtml = `
    <nav class="breadcrumb" aria-label="面包屑导航">
      <a href="/">首页</a> <span>/</span>
      <a href="/archive/">全部历史归档</a> <span>/</span>
      <a href="/archive/#y-${escapeHtml(day.year)}">${escapeHtml(day.year)}年</a> <span>/</span>
      <span>${escapeHtml(day.date)}</span>
    </nav>

    <article class="article-box">
      <div class="tag-row">
        <span class="badge-red">${escapeHtml(day.date)}</span>
        ${day.minguo_date ? `<span class="badge-era">${escapeHtml(day.minguo_date)}</span>` : ''}
        ${day.has_digest ? '<span class="badge-digest">深度汇总</span>' : ''}
        ${day.event ? `<span style="font-size:12px;color:var(--muted)">${escapeHtml(day.event)}</span>` : ''}
      </div>
      <h1 class="article-title">${escapeHtml(day.headline)}</h1>
      <div class="article-meta" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <span>收录报刊：${day.paper_names.map((n) => `《${escapeHtml(n)}》`).join('、')} · 共 ${
          day.papers.length
        } 个高清影印版面${day.has_digest ? ' · 点击文中红标出处可直达对应原报' : ''}</span>
        <a class="nav-link" href="/#date=${escapeHtml(day.date)}">🗺️ 回到左图右史查看本日战局 →</a>
      </div>
      ${contextCardHtml}
      ${digestHtml}
      ${clipsSectionHtml}
      ${aeoQaHtml}
    </article>

    ${shareFollow.html}

    <section class="scans-wrap" id="scans" aria-label="当日报刊原版影印">
      <div class="sec-head">
        <h2>当日报刊高清影印（点击放大阅览）</h2>
        <span style="font-size:12px;color:var(--muted)">支持滚轮/双指缩放与原图查看</span>
      </div>
      ${groupsHtml}
    </section>

    ${
      catalogArticles.length > 0
        ? (() => {
            const typeMap = {
              news: '新闻',
              telegram: '专电',
              editorial: '社论',
              notice: '启事',
              ad: '广告',
              market_quote: '商情',
              serial: '副刊',
            };
            const renderCatalogRow = (a) => `
              <li style="padding:10px 0;border-bottom:1px solid var(--line)">
                <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--muted);margin-bottom:3px">
                  <a href="/day/${escapeHtml(day.date)}/${escapeHtml(a.paper_slug)}/${escapeHtml(
                    a.edition_number
                  )}/#a-${encodeURIComponent(a.article_id)}" style="color:var(--accent);font-weight:600">《${escapeHtml(
                    a.paper_name
                  )}》${escapeHtml(a.edition)}</a>
                  <span>· ${escapeHtml(a.category || '综合')}</span>
                  <span>· ${escapeHtml(typeMap[a.article_type] || a.article_type || '新闻')}</span>
                </div>
                <a href="${escapeHtml(
                  a.article_path || `/article/${encodeURIComponent(a.article_id)}/`
                )}" style="font-family:var(--serif);font-size:16px;font-weight:700;color:var(--ink);display:block;margin-bottom:4px">${escapeHtml(
                  a.title
                )}</a>
                <p style="margin:0;font-size:13px;color:var(--muted);line-height:1.6">${escapeHtml(a.summary)}</p>
              </li>`;
            const topRows = catalogArticles.slice(0, 30).map(renderCatalogRow).join('');
            const restRows = catalogArticles.slice(30).map(renderCatalogRow).join('');
            const pagePills = catalogPages
              .map(
                (cp) =>
                  `<a class="nav-link" href="/day/${escapeHtml(day.date)}/${escapeHtml(cp.paper_slug)}/${escapeHtml(
                    cp.edition_number
                  )}/">《${escapeHtml(cp.paper_name)}》${escapeHtml(cp.edition)} (${escapeHtml(
                    cp.article_count
                  )})</a>`
              )
              .join('');
            return `
    <section class="article-box" id="full-catalog" aria-label="当日全报结构化编目" style="margin-top:20px">
      <div class="sec-head" style="margin-bottom:10px">
        <h2 style="margin:0;font-family:var(--serif);font-size:20px">当日全报结构化编目（共 ${catalogArticles.length} 条）</h2>
        <a class="nav-link" href="/search?q=${encodeURIComponent(day.date)}">跨日全文检索 →</a>
      </div>
      <p style="font-size:13px;color:var(--muted);margin:0 0 12px">以下为当日收录报刊全部版面拆解出的新闻、专电、广告、启事与商情目录。点击版面按钮可进入<strong>左图右文红框对照阅读器</strong>，点击标题可进入单条独立档案页。</p>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">${pagePills}</div>
      <ul style="list-style:none;margin:0;padding:0">${topRows}</ul>
      ${
        restRows
          ? `<details style="margin-top:12px"><summary style="cursor:pointer;font-size:14px;font-weight:600;color:var(--accent);padding:8px 0">展开其余 ${
              catalogArticles.length - 30
            } 条当日全报编目（含本埠新闻、广告与启事）</summary><ul style="list-style:none;margin:0;padding:0">${restRows}</ul></details>`
          : ''
      }
    </section>`;
          })()
        : ''
    }

    <nav class="pager" aria-label="往期前后翻页">
      <div>${
        prevDay
          ? `<a href="/day/${escapeHtml(prevDay.date)}/">← 上一期：${escapeHtml(prevDay.date)} ${escapeHtml(
              prevLabel
            )}</a>`
          : ''
      }</div>
      <div>${
        nextDay
          ? `<a href="/day/${escapeHtml(nextDay.date)}/">下一期：${escapeHtml(nextDay.date)} ${escapeHtml(
              nextLabel
            )} →</a>`
          : ''
      }</div>
    </nav>

    <div id="pubLb" class="lb hidden" role="dialog" aria-modal="true" aria-label="高清版面阅读器">
      <div class="lb-bar">
        <strong id="lbTitle"></strong>
        <div class="lb-ctrls">
          <button type="button" class="lb-btn" id="lbOut">－</button>
          <span id="lbZoom" style="font-family:var(--mono);font-size:12px;min-width:44px;text-align:center">100%</span>
          <button type="button" class="lb-btn" id="lbIn">＋</button>
          <button type="button" class="lb-btn" id="lbFit">适应</button>
          <button type="button" class="lb-btn" id="lbPrev">←</button>
          <button type="button" class="lb-btn" id="lbNext">→</button>
          <a id="lbRaw" class="lb-btn" href="#" target="_blank" rel="noreferrer">${
            includeRaw ? '查看扫描原图' : '打开高清大图'
          }</a>
          <button type="button" class="lb-btn" id="lbClose">✕</button>
        </div>
      </div>
      <div id="lbView" class="lb-view"><div id="lbStage" class="lb-stage"><img id="lbImg" alt="报纸版面高清影印" draggable="false" /><div id="lbBox" class="lb-highlight hidden"></div></div></div>
    </div>
  `;

  const inlineLightboxJs = `<script>
(function(){
  var items=${safeJsonLd(scansPayload)};
  var lb=document.getElementById('pubLb'),stage=document.getElementById('lbStage'),img=document.getElementById('lbImg'),box=document.getElementById('lbBox'),view=document.getElementById('lbView'),
      title=document.getElementById('lbTitle'),zLbl=document.getElementById('lbZoom'),raw=document.getElementById('lbRaw');
  var idx=0,z=1,baseFit=1,px=0,py=0,drag=false,sx=0,sy=0,pinchDist=0,pinchZ=1,ptrs=new Set(),activeBox=null;
  function apply(){stage.style.transform='translate('+px+'px,'+py+'px) scale('+z+')';zLbl.textContent=Math.round(z*100)+'%';}
  function fit(){if(!img.naturalWidth)return;var r=view.getBoundingClientRect();baseFit=Math.min((r.width-32)/img.naturalWidth,(r.height-32)/img.naturalHeight,1);z=baseFit;px=0;py=0;apply();}
  function applyBox(){
    var valid=Array.isArray(activeBox)&&activeBox.length===4&&activeBox.every(function(n){return Number.isFinite(Number(n));});
    if(!valid){box.classList.add('hidden');fit();return;}
    var b=activeBox.map(function(n){return Math.max(0,Math.min(1000,Number(n)));});
    var y1=b[0],x1=b[1],y2=b[2],x2=b[3];
    box.style.top=(y1/10)+'%';box.style.left=(x1/10)+'%';
    box.style.height=(Math.max(1,y2-y1)/10)+'%';box.style.width=(Math.max(1,x2-x1)/10)+'%';
    box.classList.remove('hidden');
    var nw=img.naturalWidth,nh=img.naturalHeight;if(!nw||!nh)return;
    var r=view.getBoundingClientRect(),aw=Math.max(200,r.width-40),ah=Math.max(200,r.height-40);
    baseFit=Math.min(aw/nw,ah/nh,1);
    var bw=Math.max(40,((x2-x1)/1000)*nw),bh=Math.max(40,((y2-y1)/1000)*nh);
    var tz=Math.max(baseFit,Math.min(2.2,Math.min((aw*0.82)/bw,(ah*0.82)/bh)));
    z=tz;px=-((x1+x2)/2000-0.5)*nw*tz;py=-((y1+y2)/2000-0.5)*nh*tz;apply();
  }
  function parseBox(el){
    if(!el||!el.dataset||!el.dataset.box2d)return null;
    try{var p=JSON.parse(el.dataset.box2d);return Array.isArray(p)&&p.length===4?p:null;}catch(e){return null;}
  }
  function open(i,box2d){
    if(i<0||i>=items.length)return;
    idx=i;activeBox=box2d||null;var it=items[i];title.textContent=it.title;raw.href=it.rawUrl;
    lb.classList.remove('hidden');document.body.style.overflow='hidden';
    img.onload=applyBox;img.src=it.viewUrl;
    if(img.complete&&img.naturalWidth)applyBox();
  }
  function close(){lb.classList.add('hidden');document.body.style.overflow='';ptrs.clear();drag=false;pinchDist=0;activeBox=null;box.classList.add('hidden');}
  document.addEventListener('click',function(e){var f=e.target.closest('[data-lb-idx]');if(f)open(Number(f.dataset.lbIdx),parseBox(f));});
  document.addEventListener('keydown',function(e){if(!lb.classList.contains('hidden'))return;if(e.key==='Enter'||e.key===' '){var f=e.target.closest('[data-lb-idx]');if(f){e.preventDefault();open(Number(f.dataset.lbIdx),parseBox(f));}}});
  document.getElementById('lbClose').onclick=close;
  document.getElementById('lbIn').onclick=function(){z=Math.min(4,z*1.25);apply();};
  document.getElementById('lbOut').onclick=function(){z=Math.max(.15,z/1.25);apply();};
  document.getElementById('lbFit').onclick=fit;
  document.getElementById('lbPrev').onclick=function(){open(idx-1,null);};
  document.getElementById('lbNext').onclick=function(){open(idx+1,null);};
  view.addEventListener('wheel',function(e){e.preventDefault();z=Math.max(.15,Math.min(4,z*(e.deltaY<0?1.12:1/1.12)));apply();},{passive:false});
  view.addEventListener('dblclick',function(){if(z>baseFit*1.25){fit();}else{z=Math.min(4,Math.max(baseFit*2.2,1.1));apply();}});
  view.addEventListener('pointerdown',function(e){ptrs.add(e.pointerId);if(ptrs.size>1){drag=false;return;}drag=true;sx=e.clientX-px;sy=e.clientY-py;view.setPointerCapture(e.pointerId);});
  view.addEventListener('pointermove',function(e){if(!drag||ptrs.size>1)return;px=e.clientX-sx;py=e.clientY-sy;apply();});
  function upPtr(e){ptrs.delete(e.pointerId);drag=false;}
  view.addEventListener('pointerup',upPtr);
  view.addEventListener('pointercancel',upPtr);
  view.addEventListener('touchstart',function(e){if(e.touches.length===2){drag=false;var dx=e.touches[0].clientX-e.touches[1].clientX,dy=e.touches[0].clientY-e.touches[1].clientY;pinchDist=Math.hypot(dx,dy);pinchZ=z;}},{passive:true});
  view.addEventListener('touchmove',function(e){if(e.touches.length===2&&pinchDist>0){e.preventDefault();var dx=e.touches[0].clientX-e.touches[1].clientX,dy=e.touches[0].clientY-e.touches[1].clientY;var dist=Math.hypot(dx,dy);z=Math.max(.15,Math.min(4,pinchZ*(dist/pinchDist)));apply();}},{passive:false});
  view.addEventListener('touchend',function(e){if(e.touches.length<2)pinchDist=0;},{passive:true});
  window.addEventListener('keydown',function(e){if(lb.classList.contains('hidden'))return;if(e.key==='Escape')close();if(e.key==='ArrowLeft')open(idx-1);if(e.key==='ArrowRight')open(idx+1);});
})();
</script>`;

  const dayUrl = `${siteConfig.siteUrl}/day/${day.date}/`;
  const keywords = [
    `${day.year}年`,
    day.date,
    day.minguo_date,
    ...day.paper_names,
    day.event,
    '百年前的今天',
    '民国老报纸',
  ].filter(Boolean);

  const isBasedOn = day.paper_names.map((name) => {
    const meta = getPaperMeta(name);
    return {
      '@type': 'Newspaper',
      name: `《${name}》`,
      url: `${siteConfig.siteUrl}/paper/${meta.slug}/`,
      ...(meta.sameAs ? { sameAs: meta.sameAs } : {}),
    };
  });

  const articleLd = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: `${day.date}${day.minguo_date ? `（${day.minguo_date}）` : ''} ${day.headline}`,
    description: day.excerpt,
    datePublished: day.published_at || day.scraped_at,
    dateModified: day.published_at || day.scraped_at,
    temporalCoverage: day.date,
    keywords: keywords.join(', '),
    isBasedOn,
    about: {
      '@type': 'Thing',
      name: `${day.date}${day.minguo_date ? `（${day.minguo_date}）` : ''}历史当日新闻`,
    },
    mainEntityOfPage: dayUrl,
    image: [
      {
        '@type': 'ImageObject',
        url: `${siteConfig.siteUrl}${day.cover.view_url}`,
        ...(day.cover.view_width ? { width: day.cover.view_width } : {}),
        ...(day.cover.view_height ? { height: day.cover.view_height } : {}),
      },
    ],
    author: {
      '@type': 'Organization',
      name: siteConfig.siteName,
      url: `${siteConfig.siteUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${siteConfig.siteUrl}/logo.png`,
        width: 512,
        height: 512,
      },
    },
    publisher: {
      '@type': 'Organization',
      name: siteConfig.siteName,
      url: `${siteConfig.siteUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${siteConfig.siteUrl}/logo.png`,
        width: 512,
        height: 512,
      },
    },
    inLanguage: 'zh-CN',
  };
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '首页', item: `${siteConfig.siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: '全部历史归档', item: `${siteConfig.siteUrl}/archive/` },
      { '@type': 'ListItem', position: 3, name: `${day.year}年`, item: `${siteConfig.siteUrl}/year/${day.year}/` },
      {
        '@type': 'ListItem',
        position: 4,
        name: `${day.date} ${day.event || truncateText(day.headline, 24)}`,
        item: dayUrl,
      },
    ],
  };

  return renderLayout({
    title: `${day.date} ${day.headline} | ${siteConfig.siteName}`,
    description: day.excerpt,
    canonicalPath: `/day/${day.date}/`,
    ogType: 'article',
    ogImageUrl: day.cover.view_url,
    ogImageAlt: `${day.date}《${day.cover.paper_name}》${day.cover.edition}高清影印`,
    markdownPath: `/day/${day.date}/index.md`,
    jsonLdList: [articleLd, faqLd, breadcrumbLd],
    activeNav: 'day',
    allDates,
    siteConfig,
    contentHtml,
    extraScript: `${inlineLightboxJs}\n${shareFollow.script}`,
  });
}

/**
 * 渲染编年总归档目录页 (/archive/)
 */
export function renderArchivePage(archive, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const allDates = archive.days.map((d) => d.date);

  const papers = getArchivePapers(archive);
  const yearNav = archive.years
    .map(([yr, list]) => `<a class="year-pill" href="/year/${escapeHtml(yr)}/">${yr}年 (${list.length})</a>`)
    .join('');
  const paperNav = papers
    .map((p) => `<a class="year-pill" href="/paper/${escapeHtml(p.slug)}/">《${escapeHtml(p.name)}》 (${p.days.length}期)</a>`)
    .join('');

  const yearBlocks = archive.years
    .map(([yr, list]) => {
      const items = list
        .map(
          (d) => `
          <li class="archive-row" data-has-digest="${d.has_digest ? '1' : '0'}" data-search="${escapeHtml(
            `${d.date} ${d.minguo_date} ${d.event} ${d.headline} ${d.paper_names.join(' ')}`.toLowerCase()
          )}">
            <div>
              <span class="date-mono">${escapeHtml(d.date)}</span>
              ${d.minguo_date ? `<span class="badge-era" style="margin:0 6px">${escapeHtml(d.minguo_date)}</span>` : ''}
              <a href="/day/${escapeHtml(d.date)}/">${escapeHtml(d.headline)}</a>
            </div>
            <div style="font-size:12px;color:var(--muted)">
              ${d.has_digest ? '<span style="color:var(--red);font-weight:700;margin-right:6px">[含汇总]</span>' : ''}
              ${d.paper_names.map((n) => `《${escapeHtml(n)}》`).join('')} · ${d.papers.length} 版
            </div>
          </li>
        `
        )
        .join('');

      return `
        <section class="year-block" id="y-${escapeHtml(yr)}">
          <h2 class="year-heading">
            <span><a href="/year/${escapeHtml(yr)}/" style="text-decoration:none">${escapeHtml(yr)} 年（共 ${list.length} 期）</a></span>
            <a href="/year/${escapeHtml(yr)}/" style="font-size:13px;font-weight:600">查看 ${escapeHtml(yr)} 年专题页 →</a>
          </h2>
          <ul class="archive-list">${items}</ul>
        </section>
      `;
    })
    .join('');

  const contentHtml = `
    <nav class="breadcrumb" aria-label="面包屑导航">
      <a href="/">首页</a> <span>/</span> <span>全部历史归档</span>
    </nav>
    <div class="sec-head" style="margin-top:10px">
      <h1>全部历史报刊编年总目录（共 ${archive.stats.totalDays} 期 · ${archive.stats.totalPages} 版）</h1>
    </div>
    <div class="year-strip" aria-label="按年份浏览">${yearNav}</div>
    <div class="year-strip" aria-label="按报刊浏览">${paperNav}</div>
    <div class="archive-filter">
      <label class="sr-only" for="archSearch">筛选归档日期或报刊</label>
      <input id="archSearch" type="search" placeholder="输入年份、日期（1926-11-29）、事件或报刊名快速过滤…" />
      <div class="filter-tabs" role="tablist" aria-label="内容类型筛选">
        <button type="button" class="filter-tab active" data-filter="all">全部档案 (${archive.stats.totalDays})</button>
        <button type="button" class="filter-tab" data-filter="digest">仅看含新闻汇总 (${archive.stats.totalDigests})</button>
      </div>
    </div>
    <div id="archContainer">${yearBlocks}</div>
  `;

  const filterScript = `<script>
(function(){
  var inp=document.getElementById('archSearch');
  var tabs=document.querySelectorAll('.filter-tab[data-filter]');
  if(!inp)return;
  var mode=location.hash==='#digests'?'digest':'all';
  function applyFilter(){
    var q=inp.value.trim().toLowerCase();
    tabs.forEach(function(t){t.classList.toggle('active',t.dataset.filter===mode);});
    document.querySelectorAll('.year-block').forEach(function(blk){
      var vis=0;
      blk.querySelectorAll('.archive-row').forEach(function(row){
        var matchText=!q||row.dataset.search.indexOf(q)!==-1;
        var matchMode=mode!=='digest'||row.dataset.hasDigest==='1';
        var ok=matchText&&matchMode;
        row.style.display=ok?'':'none';
        if(ok)vis++;
      });
      blk.style.display=vis>0?'':'none';
    });
  }
  inp.addEventListener('input',applyFilter);
  tabs.forEach(function(t){
    t.addEventListener('click',function(){
      mode=t.dataset.filter||'all';
      applyFilter();
    });
  });
  if(mode==='digest')applyFilter();
})();
</script>`;

  const archiveDescription =
    '按年份与报刊分类浏览《申报》《大公报》《益世报》《晨报》等民国老报纸高清原版影印与每日要闻汇编。';
  const collectionLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `往期报刊编年目录 | ${siteConfig.siteName}`,
    url: `${siteConfig.siteUrl}/archive/`,
    inLanguage: 'zh-CN',
  };
  const datasetLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: `${siteConfig.siteName}编年总目录`,
    description:
      '百年前的今天民国历史报刊编年总目录数据集，按年份与报刊分类收录《申报》《大公报》《益世报》《晨报》《民国日报》等高清原版影印与每日新闻要闻汇编，供历史研究与阅读检索。',
    url: `${siteConfig.siteUrl}/archive/`,
    temporalCoverage: '1926/1949',
    license: 'https://creativecommons.org/licenses/by-nc/4.0/',
    inLanguage: 'zh-CN',
    creator: {
      '@type': 'Organization',
      name: siteConfig.siteName,
      url: `${siteConfig.siteUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${siteConfig.siteUrl}/logo.png`,
        width: 512,
        height: 512,
      },
    },
  };

  return renderLayout({
    title: `往期报刊编年目录 | ${siteConfig.siteName}`,
    description: archiveDescription,
    canonicalPath: '/archive/',
    ogType: 'website',
    ogImageUrl: archive.featuredDay?.cover?.view_url || null,
    jsonLdList: [collectionLd, datasetLd],
    activeNav: 'archive',
    allDates,
    siteConfig,
    contentHtml,
    extraScript: filterScript,
  });
}

function renderCollectionListPage({
  archive,
  siteConfig,
  title,
  heading,
  intro,
  description,
  canonicalPath,
  breadcrumbName,
  days,
  extraJsonLd = [],
}) {
  const allDates = archive.days.map((d) => d.date);
  const rowsHtml = days
    .map(
      (d) => `
      <li class="archive-row">
        <div>
          <span class="date-mono">${escapeHtml(d.date)}</span>
          ${d.minguo_date ? `<span class="badge-era" style="margin:0 6px">${escapeHtml(d.minguo_date)}</span>` : ''}
          <a href="/day/${escapeHtml(d.date)}/">${escapeHtml(d.headline)}</a>
        </div>
        <div style="font-size:12px;color:var(--muted)">
          ${d.has_digest ? '<span style="color:var(--red);font-weight:700;margin-right:6px">[含汇总]</span>' : ''}
          ${d.paper_names.map((n) => `《${escapeHtml(n)}》`).join('')} · ${d.papers.length} 版
        </div>
      </li>
    `
    )
    .join('');

  const contentHtml = `
    <nav class="breadcrumb" aria-label="面包屑导航">
      <a href="/">首页</a> <span>/</span>
      <a href="/archive/">全部历史归档</a> <span>/</span>
      <span>${escapeHtml(breadcrumbName)}</span>
    </nav>
    <div class="sec-head" style="margin-top:10px">
      <h1>${escapeHtml(heading)}</h1>
    </div>
    <p style="color:var(--sub);margin:8px 0 18px">${escapeHtml(intro)}</p>
    <section class="year-block">
      <ul class="archive-list">${rowsHtml}</ul>
    </section>
  `;

  const collectionLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: heading,
    description,
    url: `${siteConfig.siteUrl}${canonicalPath}`,
    inLanguage: 'zh-CN',
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '首页', item: `${siteConfig.siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: '全部历史归档', item: `${siteConfig.siteUrl}/archive/` },
      { '@type': 'ListItem', position: 3, name: breadcrumbName, item: `${siteConfig.siteUrl}${canonicalPath}` },
    ],
  };

  return renderLayout({
    title,
    description,
    canonicalPath,
    ogType: 'website',
    ogImageUrl: days[0]?.cover?.view_url || archive.featuredDay?.cover?.view_url || null,
    jsonLdList: [collectionLd, breadcrumbLd, ...extraJsonLd],
    activeNav: 'archive',
    allDates,
    siteConfig,
    contentHtml,
  });
}

/**
 * 渲染年份聚合专题页 (/year/YYYY/)
 */
export function renderYearPage(archive, year, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const found = archive.years.find(([yr]) => yr === year);
  if (!found) return null;
  const [, days] = found;
  const totalPages = days.reduce((sum, d) => sum + d.papers.length, 0);
  const paperNames = [...new Set(days.flatMap((d) => d.paper_names))];
  const description = `${year}年历史老报纸在线阅读与归档：收录 ${paperNames.map((n) => `《${n}》`).join('、')} 等共 ${days.length} 期、${totalPages} 个高清版面影印。`;

  return renderCollectionListPage({
    archive,
    siteConfig,
    title: `${year}年历史报刊归档 | ${siteConfig.siteName}`,
    heading: `${year} 年历史报刊编年归档（共 ${days.length} 期 · ${totalPages} 版）`,
    intro: description,
    description,
    canonicalPath: `/year/${year}/`,
    breadcrumbName: `${year}年`,
    days,
  });
}

/**
 * 渲染报刊聚合专题页 (/paper/<slug>/)
 */
export function renderPaperPage(archive, slug, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const paper = getArchivePapers(archive).find((p) => p.slug === slug);
  if (!paper) return null;
  const description = `《${paper.name}》历史原版影印在线归档：${paper.desc} 本站共收录 ${paper.days.length} 期、${paper.pageCount} 个高清历史版面。`;
  const newspaperLd = {
    '@context': 'https://schema.org',
    '@type': 'Newspaper',
    name: `《${paper.name}》`,
    description: paper.desc,
    url: `${siteConfig.siteUrl}/paper/${paper.slug}/`,
    ...(paper.sameAs ? { sameAs: paper.sameAs } : {}),
  };

  return renderCollectionListPage({
    archive,
    siteConfig,
    title: `《${paper.name}》历史老报纸高清影印归档 | ${siteConfig.siteName}`,
    heading: `《${paper.name}》历史报刊归档（共 ${paper.days.length} 期 · ${paper.pageCount} 版）`,
    intro: `${paper.desc} 以下为本站收录的《${paper.name}》各期原版影印与当日新闻汇总目录。`,
    description,
    canonicalPath: `/paper/${paper.slug}/`,
    breadcrumbName: `《${paper.name}》`,
    days: paper.days,
    extraJsonLd: [newspaperLd],
  });
}

export function renderNotFoundPage(overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  return renderLayout({
    title: `页面未找到 (404) | ${siteConfig.siteName}`,
    description: '您访问的历史报刊日期暂未收录或路径不存在。',
    canonicalPath: '/404.html',
    siteConfig,
    activeNav: '',
    contentHtml: `
      <div class="article-box" style="margin-top:24px;text-align:center;padding:48px 24px">
        <h1>404 · 未找到该期报刊档案</h1>
        <p style="color:var(--sub)">您请求的日期暂未归档或网址有误。</p>
        <p><a class="btn-read" href="/">返回「历史上的今天」首页</a></p>
      </div>
    `,
  });
}

export function renderSitemapXml(archive, overrides = {}) {
  const { siteUrl } = getPublicSiteConfig(overrides);
  const papers = getArchivePapers(archive);
  const latestLastmod = (archive.days[0]?.published_at || archive.days[0]?.scraped_at || '').slice(0, 10);
  const urls = [
    { loc: `${siteUrl}/`, lastmod: latestLastmod, changefreq: 'daily', priority: '1.0', images: [] },
    { loc: `${siteUrl}/archive/`, lastmod: latestLastmod, changefreq: 'daily', priority: '0.9', images: [] },
    ...archive.years.map(([yr, list]) => ({
      loc: `${siteUrl}/year/${yr}/`,
      lastmod: (list[0]?.published_at || list[0]?.scraped_at || `${yr}-12-31`).slice(0, 10),
      changefreq: 'weekly',
      priority: '0.8',
      images: [],
    })),
    ...papers.map((p) => ({
      loc: `${siteUrl}/paper/${p.slug}/`,
      lastmod: (p.days[0]?.published_at || p.days[0]?.scraped_at || `${p.days[0]?.date || '1926-12-01'}`).slice(0, 10),
      changefreq: 'daily',
      priority: '0.8',
      images: [],
    })),
    ...archive.days.map((d) => {
      const seenImg = new Set();
      const images = [];
      for (const p of d.papers || []) {
        if (!p.view_url || seenImg.has(p.view_url)) continue;
        seenImg.add(p.view_url);
        images.push({
          loc: `${siteUrl}${p.view_url}`,
          title: `${d.date} 《${p.paper_name}》 ${p.edition}`,
        });
      }
      if (d.xhs_cover_image?.coverUrl && !seenImg.has(d.xhs_cover_image.coverUrl)) {
        images.push({
          loc: `${siteUrl}${d.xhs_cover_image.coverUrl}`,
          title: `${d.date} ${d.headline} 复古封面`,
        });
      }
      return {
        loc: `${siteUrl}/day/${d.date}/`,
        lastmod: (d.published_at || d.scraped_at || `${d.date}T00:00:00Z`).slice(0, 10),
        changefreq: 'monthly',
        priority: d.has_digest ? '0.9' : '0.7',
        images,
      };
    }),
  ];

  const rows = urls
    .map((u) => {
      const imgRows = (u.images || [])
        .map(
          (img) =>
            `\n    <image:image>\n      <image:loc>${escapeXml(img.loc)}</image:loc>\n      <image:title>${escapeXml(
              img.title
            )}</image:title>\n    </image:image>`
        )
        .join('');
      return `  <url>\n    <loc>${escapeXml(u.loc)}</loc>${
        u.lastmod ? `\n    <lastmod>${escapeXml(u.lastmod)}</lastmod>` : ''
      }\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>${imgRows}\n  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${rows}\n</urlset>\n`;
}

export function renderRobotsTxt(overrides = {}) {
  const { siteUrl } = getPublicSiteConfig(overrides);
  return [
    '# AI Search & Answer Engine Crawlers (explicitly allowed)',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    '',
    'User-agent: ChatGPT-User',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    'User-agent: Claude-SearchBot',
    'Allow: /',
    '',
    'User-agent: Google-Extended',
    'Allow: /',
    '',
    'User-agent: Applebot-Extended',
    'Allow: /',
    '',
    'User-agent: Baiduspider',
    'Allow: /',
    '',
    'User-agent: bingbot',
    'Allow: /',
    '',
    'User-agent: *',
    'Allow: /',
    '',
    `# LLMs Index: ${siteUrl}/llms.txt`,
    `Sitemap: ${siteUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

/**
 * 渲染单日纯文本 Markdown 端点 (/day/YYYY-MM-DD/index.md)，供 AI 引擎与 Agent 无噪抓取
 */
export function renderDayMarkdown(archive, date, overrides = {}) {
  const { siteUrl, siteName } = getPublicSiteConfig(overrides);
  const day = archive.days.find((d) => d.date === date);
  if (!day) return null;

  const lines = [
    `# ${day.date}${day.minguo_date ? `（${day.minguo_date}）` : ''} ${day.headline}`,
    '',
    `- 站点：${siteName} (${siteUrl}/day/${day.date}/)`,
    `- 公历日期：${day.date}`,
    ...(day.minguo_date ? [`- 民国纪年：${day.minguo_date}`] : []),
    `- 收录报刊：${day.paper_names.map((n) => `《${n}》`).join('、')}（共 ${day.papers.length} 版）`,
    `- 结构化 JSON：${siteUrl}/day/${day.date}/digest.json`,
    '',
  ];

  if (day.context_markdown) {
    lines.push('## 当日历史坐标', '', day.context_markdown.trim(), '');
  }

  if (day.has_digest && day.digest_body_markdown) {
    lines.push('## 当日新闻汇总', '', day.digest_body_markdown.trim(), '');
  } else {
    lines.push('## 摘要', '', day.excerpt, '');
  }

  lines.push('## 原版影印清单', '');
  for (const p of day.papers) {
    lines.push(`- 《${p.paper_name}》${p.edition}（${p.source_label}）：${siteUrl}${p.view_url}`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * 渲染根目录 /llms.txt，供大模型与 AI 搜索引擎索引站点结构及机器可读接口
 */
export function renderLlmsTxt(archive, overrides = {}) {
  const { siteUrl, siteName } = getPublicSiteConfig(overrides);
  const papers = getArchivePapers(archive);
  const recentDays = archive.days.slice(0, 30);

  const lines = [
    `# ${siteName}`,
    '',
    '> 每日 00:00 自动更新“百年前的今天”历史老报纸数字档案站，收录 1911–1949 年《申报》《大公报》《益世报》《晨报》等高清原版影印与当日新闻摘要。',
    '',
    '## 核心结构与机器可读接口',
    `- [首页（左图右史）](${siteUrl}/): 展示百年前今日头版与历史地理态势`,
    `- [全部历史编年目录](${siteUrl}/archive/): 完整收录 ${archive.stats.totalDays} 期、${archive.stats.totalPages} 个版面`,
    `- [当日最新 JSON 汇总](${siteUrl}/today.json): 当日头条、要点、来源报刊与配图 URL`,
    `- [RSS 订阅](${siteUrl}/feed.xml): 最近 30 期更新订阅`,
    `- [站点地图](${siteUrl}/sitemap.xml): 含页面与历史报刊影印图片索引`,
    '',
    '## URL 规律',
    `- 单日 HTML 详情页: \`${siteUrl}/day/YYYY-MM-DD/\``,
    `- 单日纯文本 Markdown: \`${siteUrl}/day/YYYY-MM-DD/index.md\``,
    `- 单日结构化 JSON: \`${siteUrl}/day/YYYY-MM-DD/digest.json\``,
    `- 年份专题页: \`${siteUrl}/year/YYYY/\``,
    `- 报刊专题页: \`${siteUrl}/paper/<slug>/\``,
    '',
    '## 收录报刊专题',
    ...papers.map((p) => `- [《${p.name}》(${p.days.length}期)](${siteUrl}/paper/${p.slug}/): ${p.desc}`),
    '',
    '## 最近已归档日期',
    ...recentDays.map(
      (d) =>
        `- [${d.date}${d.minguo_date ? ` ${d.minguo_date}` : ''} ${d.headline}](${siteUrl}/day/${d.date}/index.md) — 来源：${d.paper_names
          .map((n) => `《${n}》`)
          .join('、')}`
    ),
    '',
  ];

  return lines.join('\n');
}

export function renderRssFeed(archive, overrides = {}) {
  const { siteUrl, siteName } = getPublicSiteConfig(overrides);
  const items = archive.days
    .slice(0, 30)
    .map((d) => {
      const link = `${siteUrl}/day/${d.date}/`;
      const pubDate = new Date(d.published_at || d.scraped_at || `${d.date}T00:00:00Z`).toUTCString();
      return `    <item>
      <title>${escapeXml(`${d.date}${d.minguo_date ? `（${d.minguo_date}）` : ''} ${d.headline}`)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <description>${escapeXml(d.excerpt)}</description>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(siteName)}</title>
    <link>${escapeXml(`${siteUrl}/`)}</link>
    <description>每日读懂百年前的今天：民国历史报纸影印归档与要闻精选</description>
    <language>zh-cn</language>
${items}
  </channel>
</rss>\n`;
}

function toAbsoluteUrl(siteUrl, maybeRel) {
  if (!maybeRel) return '';
  return /^https?:\/\//i.test(maybeRel) ? maybeRel : `${siteUrl}${maybeRel}`;
}

export function buildDayDigestJson(day, siteConfig) {
  if (!day) return null;
  const { siteUrl, siteName } = siteConfig;
  return {
    site_name: siteName,
    site_url: `${siteUrl}/`,
    date: day.date,
    minguo_date: day.minguo_date,
    event: day.event || '',
    headline: day.headline,
    candidate_titles: Array.isArray(day.candidate_titles) ? day.candidate_titles : [],
    excerpt: day.excerpt,
    has_digest: Boolean(day.has_digest),
    published_at: day.published_at || day.scraped_at,
    article_url: `${siteUrl}/day/${day.date}/`,
    digest_json_url: `${siteUrl}/day/${day.date}/digest.json`,
    xhs_cover_keywords: Array.isArray(day.xhs_cover_keywords) ? day.xhs_cover_keywords : [],
    xhs_cover_prompt: day.xhs_cover_prompt || '',
    xhs_cover_image_url: day.xhs_cover_image
      ? toAbsoluteUrl(siteUrl, day.xhs_cover_image.coverUrl)
      : '',
    paper_names: day.paper_names,
    digest_markdown: day.digest_markdown || '',
    background_context: day.context_markdown || '',
    digest_body_markdown: day.digest_body_markdown || '',
    papers: day.papers.map((p) => ({
      paper_name: p.paper_name,
      edition: p.edition,
      edition_number: p.edition_number,
      source_label: p.source_label,
      thumb_url: toAbsoluteUrl(siteUrl, p.thumb_url),
      view_url: toAbsoluteUrl(siteUrl, p.view_url),
      width: p.view_width,
      height: p.view_height,
    })),
    news_clips: Array.isArray(day.news_clips)
      ? day.news_clips.map((item) => ({
          item_id: item.item_id,
          event_date: item.event_date || day.date,
          title: item.title,
          category: item.category,
          summary: item.summary,
          sources: (item.sources || []).map((s) => ({
            paper_date: s.paper_date || day.date,
            paper_name: s.paper_name,
            edition: s.edition,
            edition_number: s.edition_number,
            box_2d: s.box_2d,
            clip_url: toAbsoluteUrl(siteUrl, s.clip_url),
            width: s.width,
            height: s.height,
          })),
        }))
      : [],
    xhs_cards: Array.isArray(day.xhs_cards)
      ? day.xhs_cards.map((c) => ({
          index: c.index,
          item_id: c.item_id,
          title: c.title,
          paper_name: c.paper_name,
          edition: c.edition,
          card_url: toAbsoluteUrl(siteUrl, c.card_url),
          width: c.width,
          height: c.height,
        }))
      : [],
  };
}

export function renderDayDigestJson(archive, date, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const day = archive.days.find((d) => d.date === date);
  if (!day) return null;
  return JSON.stringify(buildDayDigestJson(day, siteConfig), null, 2);
}

export function renderTodayJson(archive, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const featured = archive.featuredDay || archive.days[0] || null;
  if (!featured) {
    return JSON.stringify(
      {
        site_name: siteConfig.siteName,
        site_url: `${siteConfig.siteUrl}/`,
        date: archive.today100.isoDate,
        minguo_date: archive.today100.minguo?.eraLabel || '',
        has_digest: false,
        available_dates: [],
      },
      null,
      2
    );
  }
  return JSON.stringify(
    {
      ...buildDayDigestJson(featured, siteConfig),
      today_iso: archive.today100.todayIso,
      available_dates: archive.days.map((d) => ({
        date: d.date,
        minguo_date: d.minguo_date,
        headline: d.headline,
        has_digest: d.has_digest,
        article_url: `${siteConfig.siteUrl}/day/${d.date}/`,
        digest_json_url: `${siteConfig.siteUrl}/day/${d.date}/digest.json`,
      })),
    },
    null,
    2
  );
}
