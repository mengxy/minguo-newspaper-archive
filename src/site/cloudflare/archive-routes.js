import { publicWindow } from '../../shared/editorial/public-window.js';
import { Converter } from 'opencc-js/t2cn';

let simplify;
const CANONICAL_ORIGIN = 'https://bainian.today';
const SITE_NAME = '百年前的今天';
const SITEMAP_PAGE_SIZE = 10000;

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const ALNUM_RUN_RE = /[a-z0-9]+/gi;

const TYPE_LABELS = {
  news: '新闻',
  telegram: '专电',
  editorial: '社论',
  notice: '启事',
  ad: '广告',
  market_quote: '商情',
  serial: '副刊',
};

const CN_NUM = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function toCnDigits(num) {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 10) return CN_NUM[n];
  if (n === 10) return '十';
  if (n < 20) return `十${CN_NUM[n - 10]}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${CN_NUM[tens]}十${ones ? CN_NUM[ones] : ''}`;
}

export function formatMinguoDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) return '';
  const year = Number(m[1]) - 1911;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year <= 0) return '';
  return `民国${toCnDigits(year)}年${toCnDigits(month)}月${toCnDigits(day)}日`;
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

export function buildCjkFtsQuery(rawQuery) {
  simplify ??= Converter({ from: 't', to: 'cn' });
  const parts = simplify(String(rawQuery || ''))
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '';

  const clauses = [];
  for (const part of parts) {
    for (const m of part.matchAll(CJK_RUN_RE)) {
      const run = m[0];
      if (run.length === 1) {
        clauses.push(`"${run}"`);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          clauses.push(`"${run.slice(i, i + 2)}"`);
        }
      }
    }
    for (const m of part.matchAll(ALNUM_RUN_RE)) {
      clauses.push(`"${m[0].toLowerCase()}"`);
    }
  }
  if (clauses.length === 0) return '';
  return [...new Set(clauses)].slice(0, 18).join(' AND ');
}

function parseBbox(raw) {
  const arr = safeJsonParse(raw, null);
  if (!Array.isArray(arr) || arr.length !== 4) return null;
  const nums = arr.map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;
  const [x1, y1, x2, y2] = nums;
  if (x2 <= x1 || y2 <= y1) return null;
  return [
    Math.max(0, Math.min(1000, x1)),
    Math.max(0, Math.min(1000, y1)),
    Math.max(0, Math.min(1000, x2)),
    Math.max(0, Math.min(1000, y2)),
  ];
}

function typeLabel(t) {
  return TYPE_LABELS[t] || t || '新闻';
}

export function buildArticleTitleSlug(title, maxLen = 28) {
  const cleaned = String(title || '')
    .trim()
    .replace(/[《》「」『』【】（）()\[\]<>""''·•,，。、；;：:！？!?/\\|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return '';
  return cleaned.slice(0, maxLen).replace(/-+$/g, '');
}

export function buildArticlePath(row) {
  const sid = row?.short_id || row?.article_id || '';
  const slug = buildArticleTitleSlug(row?.title || '');
  if (slug) {
    return `/article/${encodeURIComponent(sid)}/${encodeURIComponent(slug)}/`;
  }
  return `/article/${encodeURIComponent(sid)}/`;
}

/**
 * 合并竖排旧报 OCR 产生的单字/短行碎换行，保留段落空行与小标题标记，
 * 既方便阅读，也避免搜索引擎分词被硬换行切碎。
 */
export function formatOcrForReading(rawText) {
  const normalized = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  const lines = normalized.split('\n');
  const out = [];
  let buf = '';

  const flush = () => {
    if (buf) {
      out.push(buf);
      buf = '';
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    const isHeadingMark = /^[▲△●○■□◆◇★☆【\[（(]/.test(line);
    if (isHeadingMark) {
      flush();
      buf = line;
      continue;
    }
    if (!buf) {
      buf = line;
      continue;
    }
    // 如果上一行是句末标点或较长独立行，且当前行也像新段/标题，换行；否则合并碎换行
    const prevEndsSentence = /[。！？!?]$/.test(buf);
    if (prevEndsSentence && buf.length >= 24) {
      flush();
      buf = line;
    } else if (/^[a-z0-9]/i.test(line) && /[a-z0-9]$/i.test(buf)) {
      buf += ` ${line}`;
    } else {
      buf += line;
    }
  }
  flush();
  return out.join('\n\n');
}

const ARCHIVE_CSS = `
:root{--paper:#f5f1e6;--paper-card:#fbf8f0;--ink:#1e1b16;--muted:#686055;--line:#d8cfbe;--accent:#8f2d1e;--accent-soft:#f5e6e0;--serif:'Songti SC','Noto Serif SC','STSong',Georgia,serif;--sans:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC',sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);line-height:1.7;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:1180px;margin:0 auto;padding:0 18px 48px}
.pub-header{border-bottom:2px solid var(--ink);padding:16px 0 12px;margin-bottom:20px}
.pub-brand-row{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.pub-brand{display:flex;align-items:center;gap:12px;color:var(--ink);text-decoration:none}
.pub-brand:hover{text-decoration:none}
.seal-logo{border-radius:6px;display:block}
.brand-title{margin:0;font-family:var(--serif);font-size:22px;font-weight:700;letter-spacing:.04em}
.brand-sub{margin:2px 0 0;font-size:12px;color:var(--muted)}
.pub-nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.nav-link{display:inline-flex;align-items:center;gap:5px;padding:6px 12px;border:1px solid var(--line);border-radius:999px;font-size:13px;color:var(--ink);background:var(--paper-card);text-decoration:none}
.nav-link:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.nav-link.active{background:var(--ink);color:#fff;border-color:var(--ink)}
.breadcrumb{font-size:13px;color:var(--muted);margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.breadcrumb a{color:var(--muted)}
.breadcrumb a:hover{color:var(--accent)}
.card{background:var(--paper-card);border:1px solid var(--line);border-radius:10px;padding:22px 24px;margin-bottom:18px}
.tag-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:12px}
.badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;line-height:1.5;border:1px solid var(--line);background:#fff;color:var(--ink)}
.badge-red{background:var(--accent);color:#fff;border-color:var(--accent);font-weight:600}
.badge-era{background:var(--accent-soft);color:var(--accent);border-color:#e5c5ba}
.badge-cat{background:#eef2f7;color:#274463;border-color:#cdd8e6}
.article-h1{font-family:var(--serif);font-size:clamp(22px,3vw,30px);line-height:1.35;margin:0 0 12px;font-weight:700}
.summary-lead{font-size:17px;line-height:1.85;margin:0 0 18px;color:var(--ink);font-weight:400}
.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;padding:14px 16px;background:#f3ede0;border:1px solid var(--line);border-radius:8px;margin-bottom:18px;font-size:13px}
.meta-label{color:var(--muted);font-size:12px;margin-bottom:4px;display:block}
.chip-list{display:flex;flex-wrap:wrap;gap:6px}
.chip{display:inline-block;padding:2px 8px;border-radius:4px;background:#fff;border:1px solid var(--line);font-size:12px;color:var(--ink)}
.chip:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.locate-box{display:grid;grid-template-columns:220px 1fr;gap:18px;align-items:center;padding:16px;border:1px solid var(--line);border-radius:8px;background:#fff;margin-bottom:18px}
.locate-thumb{position:relative;border:1px solid var(--line);border-radius:6px;overflow:hidden;background:#ebe4d3;display:block}
.locate-thumb img{display:block;width:100%;height:auto}
.locate-thumb svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.btn-primary{display:inline-flex;align-items:center;gap:6px;padding:9px 16px;background:var(--accent);color:#fff;border:none;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;text-decoration:none}
.btn-primary:hover{background:#732216;color:#fff;text-decoration:none}
.btn-ghost{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;background:#fff;color:var(--ink);border:1px solid var(--line);border-radius:6px;font-size:13px;cursor:pointer;text-decoration:none}
.btn-ghost:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
details.ocr-box{border:1px dashed var(--line);border-radius:8px;padding:12px 14px;background:#f7f3e8;margin-bottom:16px}
details.ocr-box summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--muted);user-select:none}
.ocr-note{font-size:12px;color:var(--muted);margin:8px 0 8px}
.ocr-pre{white-space:pre-wrap;word-break:break-word;font-family:var(--serif);font-size:14px;line-height:1.8;margin:0;color:#3d372e;background:#fff;padding:12px;border-radius:6px;border:1px solid #e6decb}
.cite-box{font-size:12px;color:var(--muted);background:#f3ede0;border:1px solid var(--line);border-radius:6px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.related-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.rel-card{display:block;padding:14px;background:var(--paper-card);border:1px solid var(--line);border-radius:8px;color:var(--ink);text-decoration:none}
.rel-card:hover{border-color:var(--accent);text-decoration:none}
.rel-title{font-family:var(--serif);font-size:15px;font-weight:700;margin:4px 0 6px;color:var(--ink)}
.rel-sum{font-size:13px;color:var(--muted);margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.pager{display:flex;justify-content:space-between;gap:12px;margin:18px 0;flex-wrap:wrap;font-size:14px}
.pub-footer{margin-top:32px;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
/* 版面图文双向联动阅读器 */
.page-switcher{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.page-pill{padding:5px 10px;border:1px solid var(--line);border-radius:6px;background:var(--paper-card);font-size:12px;color:var(--ink);text-decoration:none}
.page-pill:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.page-pill.active{background:var(--accent);color:#fff;border-color:var(--accent);font-weight:600}
.reader-layout{display:grid;grid-template-columns:minmax(360px,48%) 1fr;gap:18px;align-items:start}
.reader-left{position:sticky;top:14px;background:var(--paper-card);border:1px solid var(--line);border-radius:10px;padding:12px}
.reader-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;font-size:12px}
.reader-stage{position:relative;overflow:auto;max-height:78vh;border:1px solid var(--line);border-radius:6px;background:#e8e0ce}
.reader-canvas{position:relative;width:100%;transform-origin:top left;transition:width .15s ease}
.reader-canvas img{display:block;width:100%;height:auto}
.reader-svg{position:absolute;inset:0;width:100%;height:100%}
.bbox-rect{fill:rgba(143,45,30,0.06);stroke:rgba(143,45,30,0.55);stroke-width:2;cursor:pointer;transition:fill .12s,stroke .12s}
.bbox-rect:hover{fill:rgba(143,45,30,0.18);stroke:#8f2d1e;stroke-width:3}
.bbox-rect.active{fill:rgba(143,45,30,0.24);stroke:#c8232c;stroke-width:4}
.filter-bar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;padding:10px 12px;background:var(--paper-card);border:1px solid var(--line);border-radius:8px}
.filter-bar select,.filter-bar input{padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;font-size:13px;color:var(--ink)}
.filter-bar input{flex:1;min-width:150px}
.item-card{background:var(--paper-card);border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin-bottom:10px;transition:border-color .15s,box-shadow .15s}
.item-card.active{border-color:var(--accent);box-shadow:0 0 0 2px rgba(143,45,30,0.18);background:#fffdf8}
.item-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.item-title{font-family:var(--serif);font-size:17px;font-weight:700;margin:4px 0 6px;line-height:1.4}
.item-title a{color:var(--ink)}
.item-title a:hover{color:var(--accent)}
.item-sum{font-size:14px;color:#383229;margin:0 0 8px}
.item-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12px;margin-top:6px}
.search-form{display:grid;grid-template-columns:1fr auto auto auto auto;gap:8px;margin-bottom:16px}
.search-form input,.search-form select{padding:9px 12px;border:1px solid var(--line);border-radius:6px;background:#fff;font-size:14px;color:var(--ink)}
@media (max-width:900px){
  .reader-layout{grid-template-columns:1fr}
  .reader-left{position:static}
  .reader-stage{max-height:55vh}
  .locate-box{grid-template-columns:1fr}
  .search-form{grid-template-columns:1fr 1fr}
}
`;

function renderShell({
  title,
  description,
  canonicalPath,
  ogType = 'website',
  ogImage = '',
  robots = '',
  activeNav = '',
  jsonLdList = [],
  contentHtml,
  extraScript = '',
}) {
  const canonicalUrl = `${CANONICAL_ORIGIN}${canonicalPath}`;
  const absOgImage = ogImage
    ? ogImage.startsWith('http')
      ? ogImage
      : `${CANONICAL_ORIGIN}${ogImage}`
    : '';
  const ldHtml = jsonLdList
    .map((obj) => `<script type="application/ld+json">${safeJsonLd(obj)}</script>`)
    .join('\n  ');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  ${robots ? `<meta name="robots" content="${escapeHtml(robots)}" />` : ''}
  <link rel="icon" href="/favicon.ico?v=2" sizes="any" />
  <link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <link rel="alternate" type="application/rss+xml" title="${SITE_NAME} RSS" href="/feed.xml" />
  <meta property="og:locale" content="zh_CN" />
  <meta property="og:site_name" content="${SITE_NAME}" />
  <meta property="og:type" content="${escapeHtml(ogType)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  ${absOgImage ? `<meta property="og:image" content="${escapeHtml(absOgImage)}" />` : ''}
  <meta name="twitter:card" content="${absOgImage ? 'summary_large_image' : 'summary'}" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  ${absOgImage ? `<meta name="twitter:image" content="${escapeHtml(absOgImage)}" />` : ''}
  <style>${ARCHIVE_CSS}</style>
  ${ldHtml}
</head>
<body>
  <div class="wrap">
    <header class="pub-header">
      <div class="pub-brand-row">
        <a class="pub-brand" href="/">
          <img class="seal-logo" src="/logo.png?v=2" alt="百年今日" width="40" height="40" decoding="async" />
          <div>
            <p class="brand-title">${SITE_NAME}</p>
            <p class="brand-sub">民国旧报数字档案 · 左图右史与全报结构化编目</p>
          </div>
        </a>
        <nav class="pub-nav" aria-label="主导航">
          <a class="nav-link ${activeNav === 'home' ? 'active' : ''}" href="/">左图右史</a>
          <a class="nav-link ${activeNav === 'archive' ? 'active' : ''}" href="/archive/">往期目录</a>
          <a class="nav-link ${activeNav === 'search' ? 'active' : ''}" href="/search">全文检索</a>
        </nav>
      </div>
    </header>
    <main>${contentHtml}</main>
    <footer class="pub-footer">
      <span><strong>${SITE_NAME}</strong> · 报刊影印源于公开历史数字文献馆藏，结构化摘要与 OCR 文本由 AI 辅助辨识，仅供历史阅读与研究参考。</span>
      <span><a href="/">首页</a> · <a href="/archive/">往期目录</a> · <a href="/search">全文检索</a> · <a href="/sitemap.xml">站点地图</a></span>
    </footer>
  </div>
  ${extraScript}
</body>
</html>`;
}

function htmlResponse(html, { status = 200, cacheControl = 'public, max-age=600, s-maxage=86400, stale-while-revalidate=604800' } = {}) {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
}

function xmlResponse(xml, { status = 200 } = {}) {
  return new Response(xml, {
    status,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=600, s-maxage=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function jsonResponse(data, { status = 200, cacheControl = 'public, max-age=300, s-maxage=3600' } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function renderNotFoundHtml(message = '未找到对应的民国报刊档案条目。') {
  return renderShell({
    title: `未找到档案 - ${SITE_NAME}`,
    description: message,
    canonicalPath: '/404.html',
    robots: 'noindex, nofollow',
    contentHtml: `<section class="card"><h1 class="article-h1">未找到对应档案</h1><p>${escapeHtml(
      message
    )}</p><p><a class="btn-primary" href="/search">前往全文检索</a> <a class="btn-ghost" href="/archive/">浏览往期目录</a></p></section>`,
  });
}

export function isD1QuotaError(err) {
  const msg = String(err?.message || err || '');
  return /exceeded.*limit|code:\s*7500|D1_ERROR.*7500|daily row read/i.test(msg);
}

export function renderArchiveUnavailableResponse(request, err) {
  const url = new URL(request.url);
  const quotaExceeded = isD1QuotaError(err);
  const hint = quotaExceeded
    ? '今日档案库免费查询额度已用完，将于次日 08:00（UTC 00:00）自动恢复。期间首页左图右史、往期目录与每日要闻静态页均可正常浏览。'
    : '档案检索服务暂时不可用，请稍后重试。期间首页左图右史、往期目录与每日要闻静态页均可正常浏览。';

  if (url.pathname.startsWith('/api/')) {
    return new Response(
      JSON.stringify({
        error: quotaExceeded ? 'd1_daily_quota_exceeded' : 'archive_temporarily_unavailable',
        message: hint,
      }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Retry-After': quotaExceeded ? '3600' : '60',
          'Access-Control-Allow-Origin': '*',
          'X-Content-Type-Options': 'nosniff',
        },
      }
    );
  }

  const html = renderShell({
    title: `档案检索暂时繁忙 - ${SITE_NAME}`,
    description: hint,
    canonicalPath: url.pathname,
    robots: 'noindex, nofollow',
    activeNav: url.pathname.startsWith('/search') ? 'search' : 'archive',
    contentHtml: `<section class="card">
      <h1 class="article-h1">档案检索暂时繁忙（503）</h1>
      <p style="margin:0 0 16px">${escapeHtml(hint)}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn-primary" href="/">返回首页（左图右史）</a>
        <a class="btn-ghost" href="/archive/">浏览往期目录</a>
      </div>
    </section>`,
  });

  return new Response(html, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': quotaExceeded ? '3600' : '60',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
}

/**
 * 1. 单条历史档案独立永久页：/article/<short_id>/<title_slug>/
 */
async function handleArticlePage(db, lookupId, url, { since, until }) {
  const article = await db
    .prepare(
      `SELECT a.*, p.view_url, p.image_width, p.image_height
       FROM articles a
       LEFT JOIN pages p ON p.page_key = a.page_key
       WHERE (a.short_id = ? OR a.article_id = ?)
         AND a.paper_date BETWEEN ? AND ?
       LIMIT 1`
    )
    .bind(lookupId, lookupId, since, until)
    .first();

  if (!article) {
    return htmlResponse(renderNotFoundHtml('该条民国报刊档案尚未收录或暂未到公开日期。'), {
      status: 404,
      cacheControl: 'public, max-age=300',
    });
  }

  const canonicalPath = buildArticlePath(article);
  if (url && url.pathname !== canonicalPath) {
    return Response.redirect(`${url.origin}${canonicalPath}`, 301);
  }

  const [neighborsRes, relatedRes] = await Promise.all([
    db
      .prepare(
        `SELECT article_id, short_id, title
         FROM articles
         WHERE page_key = ?
         ORDER BY top_y ASC, article_id ASC`
      )
      .bind(article.page_key)
      .all(),
    db
      .prepare(
        `SELECT article_id, short_id, paper_name, edition, category, article_type, title, summary
         FROM articles
         WHERE paper_date = ? AND category = ? AND article_id != ?
         ORDER BY importance_hint DESC, top_y ASC
         LIMIT 6`
      )
      .bind(article.paper_date, article.category, article.article_id)
      .all(),
  ]);

  const neighbors = neighborsRes?.results || [];
  const curIdx = neighbors.findIndex((r) => r.article_id === article.article_id);
  const prevItem = curIdx > 0 ? neighbors[curIdx - 1] : null;
  const nextItem = curIdx >= 0 && curIdx < neighbors.length - 1 ? neighbors[curIdx + 1] : null;
  const related = relatedRes?.results || [];

  const entities = safeJsonParse(article.entities_json, {});
  const prices = safeJsonParse(article.prices_json, []);
  const bbox = parseBbox(article.bbox_1000_json);
  const minguo = formatMinguoDate(article.paper_date);
  const pagePath = `/day/${article.paper_date}/${article.paper_slug}/${article.edition_number}/`;
  const readerAnchor = `${pagePath}#a-${encodeURIComponent(article.article_id)}`;
  const viewUrl =
    article.view_url ||
    `/media/view/${encodeURIComponent(`${article.paper_date}_${article.paper_name}_${article.edition}.webp`)}`;

  const persons = Array.isArray(entities.persons) ? entities.persons.filter(Boolean) : [];
  const locations = Array.isArray(entities.locations) ? entities.locations.filter(Boolean) : [];
  const orgs = Array.isArray(entities.orgs) ? entities.orgs.filter(Boolean) : [];
  const aboutThings = [...persons, ...locations, ...orgs].slice(0, 12).map((name) => ({
    '@type': 'Thing',
    name,
  }));

  const pageTitle = `${article.title}（${article.paper_date}《${article.paper_name}》${article.edition}） - ${SITE_NAME}`;
  const pageDesc = article.summary || `${article.paper_date}《${article.paper_name}》${article.edition}历史报刊条目：${article.title}`;

  const jsonLdList = [
    {
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: article.title,
      description: pageDesc,
      datePublished: article.paper_date,
      inLanguage: 'zh-CN',
      articleSection: article.category,
      isPartOf: {
        '@type': 'Newspaper',
        name: `《${article.paper_name}》`,
      },
      publisher: {
        '@type': 'Organization',
        name: SITE_NAME,
        url: CANONICAL_ORIGIN,
      },
      image: `${CANONICAL_ORIGIN}${viewUrl}`,
      about: aboutThings,
      mainEntityOfPage: `${CANONICAL_ORIGIN}${canonicalPath}`,
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: `${CANONICAL_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: article.paper_date, item: `${CANONICAL_ORIGIN}/day/${article.paper_date}/` },
        { '@type': 'ListItem', position: 3, name: `${article.paper_name} ${article.edition}`, item: `${CANONICAL_ORIGIN}${pagePath}` },
        { '@type': 'ListItem', position: 4, name: article.title, item: `${CANONICAL_ORIGIN}${canonicalPath}` },
      ],
    },
  ];

  const renderEntityChips = (label, list) => {
    if (!list.length) return '';
    return `<div><span class="meta-label">${label}</span><div class="chip-list">${list
      .map((name) => `<a class="chip" rel="nofollow" href="/search?q=${encodeURIComponent(name)}">${escapeHtml(name)}</a>`)
      .join('')}</div></div>`;
  };

  const priceHtml =
    Array.isArray(prices) && prices.length > 0
      ? `<div><span class="meta-label">涉及物价 / 商情</span><div class="chip-list">${prices
          .map((p) => {
            const text = typeof p === 'string' ? p : [p.item, p.price, p.unit].filter(Boolean).join(' ');
            return text ? `<span class="chip">${escapeHtml(text)}</span>` : '';
          })
          .join('')}</div></div>`
      : '';

  const hasMetaGrid = persons.length || locations.length || orgs.length || priceHtml;
  const metaGridHtml = hasMetaGrid
    ? `<div class="meta-grid">${renderEntityChips('涉及人物', persons)}${renderEntityChips(
        '涉及地点',
        locations
      )}${renderEntityChips('涉及机构', orgs)}${priceHtml}</div>`
    : '';

  const bboxSvg = bbox
    ? `<svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"><rect x="${bbox[0]}" y="${bbox[1]}" width="${
        bbox[2] - bbox[0]
      }" height="${bbox[3] - bbox[1]}" fill="rgba(200,35,44,0.22)" stroke="#c8232c" stroke-width="8" /></svg>`
    : '';

  const citationText = `《${article.paper_name}》，${article.paper_date}（${minguo}），${article.edition}，“${article.title}”，收录于百年前的今天（${CANONICAL_ORIGIN}${canonicalPath}）。`;

  const relatedHtml = related.length
    ? `<section style="margin-top:24px"><h2 style="font-family:var(--serif);font-size:19px;margin:0 0 12px">同日相关报道（${escapeHtml(
        article.category
      )}）</h2><div class="related-grid">${related
        .map(
          (r) => `<a class="rel-card" href="${escapeHtml(buildArticlePath(r))}">
            <div class="tag-row" style="margin-bottom:4px"><span class="badge">《${escapeHtml(r.paper_name)}》${escapeHtml(
            r.edition
          )}</span><span class="badge">${escapeHtml(typeLabel(r.article_type))}</span></div>
            <div class="rel-title">${escapeHtml(r.title)}</div>
            <p class="rel-sum">${escapeHtml(r.summary)}</p>
          </a>`
        )
        .join('')}</div></section>`
    : '';

  const contentHtml = `
    <nav class="breadcrumb" aria-label="面包屑导航">
      <a href="/">首页</a><span>/</span>
      <a href="/day/${escapeHtml(article.paper_date)}/">${escapeHtml(article.paper_date)}</a><span>/</span>
      <a href="${escapeHtml(pagePath)}">《${escapeHtml(article.paper_name)}》${escapeHtml(article.edition)}</a><span>/</span>
      <span>正文档案</span>
    </nav>

    <article class="card">
      <div class="tag-row">
        <span class="badge badge-red">${escapeHtml(article.paper_date)}</span>
        ${minguo ? `<span class="badge badge-era">${escapeHtml(minguo)}</span>` : ''}
        <a class="badge" href="${escapeHtml(pagePath)}">《${escapeHtml(article.paper_name)}》${escapeHtml(article.edition)}</a>
        <span class="badge badge-cat">${escapeHtml(article.category)}</span>
        <span class="badge">${escapeHtml(typeLabel(article.article_type))}</span>
        ${article.dateline_city ? `<span class="badge">电头：${escapeHtml(article.dateline_city)}</span>` : ''}
        ${
          article.event_date && article.event_date !== article.paper_date
            ? `<span class="badge">事件日：${escapeHtml(article.event_date)}</span>`
            : ''
        }
      </div>

      <h1 class="article-h1">${escapeHtml(article.title)}</h1>
      <p class="summary-lead">${escapeHtml(article.summary)}</p>

      ${metaGridHtml}

      <div class="locate-box">
        <a class="locate-thumb" href="${escapeHtml(readerAnchor)}" aria-label="前往整版图文对照阅读器放大核对">
          <img src="${escapeHtml(viewUrl)}" alt="${escapeHtml(article.paper_date)}《${escapeHtml(
            article.paper_name
          )}》${escapeHtml(article.edition)}原报影印" loading="lazy" decoding="async" />
          ${bboxSvg}
        </a>
        <div>
          <strong style="font-family:var(--serif);font-size:16px;display:block;margin-bottom:6px">原报影印核对${
            bbox ? '（已红框定位版面位置）' : ''
          }</strong>
          <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">本条收录自 ${escapeHtml(
            article.paper_date
          )}《${escapeHtml(article.paper_name)}》${escapeHtml(
            article.edition
          )}。点击下方按钮可在整版高清影印中直接放大核对铅字原文，并浏览同版其余 ${Math.max(
            0,
            neighbors.length - 1
          )} 条报道。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <a class="btn-primary" href="${escapeHtml(readerAnchor)}">在整版阅读器中红框定位 →</a>
            <a class="btn-ghost" href="/day/${escapeHtml(article.paper_date)}/">返回当日要闻总览</a>
          </div>
        </div>
      </div>

      <details class="ocr-box" open>
        <summary>OCR 识别原文（共 ${escapeHtml(article.char_count || String(article.raw_text || '').length)} 字，供核对参考）</summary>
        <p class="ocr-note">说明：以下文字由本地版面分析与 OCR 模型自动识别自百年前竖排繁体铅字原报（已合并碎换行），可能存在个别形近字误差，学术引用请对照上方原报影印核实。</p>
        <pre class="ocr-pre">${escapeHtml(formatOcrForReading(article.raw_text))}</pre>
      </details>

      <div class="cite-box">
        <span id="citeText">${escapeHtml(citationText)}</span>
        <button type="button" class="btn-ghost" id="copyCiteBtn">复制出处</button>
      </div>
    </article>

    <nav class="pager" aria-label="同版前后条目">
      <div>${
        prevItem
          ? `<a href="${escapeHtml(buildArticlePath(prevItem))}">← 同版上一条：${escapeHtml(prevItem.title)}</a>`
          : ''
      }</div>
      <div>${
        nextItem
          ? `<a href="${escapeHtml(buildArticlePath(nextItem))}">同版下一条：${escapeHtml(nextItem.title)} →</a>`
          : ''
      }</div>
    </nav>

    ${relatedHtml}
  `;

  const extraScript = `<script>(function(){var b=document.getElementById('copyCiteBtn'),t=document.getElementById('citeText');if(!b||!t)return;b.addEventListener('click',function(){if(navigator.clipboard){navigator.clipboard.writeText(t.textContent||'').then(function(){b.textContent='已复制';setTimeout(function(){b.textContent='复制出处';},1600);});}});})();</script>`;

  return htmlResponse(
    renderShell({
      title: pageTitle,
      description: pageDesc,
      canonicalPath,
      ogType: 'article',
      ogImage: viewUrl,
      activeNav: 'archive',
      jsonLdList,
      contentHtml,
      extraScript,
    })
  );
}

/**
 * 2. 版面图文双向联动阅读器：/day/<date>/<paper_slug>/<edition_no>/
 */
async function handleEditionPage(db, paperDate, paperSlug, editionNumber) {
  const page = await db
    .prepare(
      `SELECT *
       FROM pages
       WHERE paper_date = ? AND paper_slug = ? AND edition_number = ?
       LIMIT 1`
    )
    .bind(paperDate, paperSlug, editionNumber)
    .first();

  if (!page) {
    return htmlResponse(renderNotFoundHtml('该日期或版面的结构化图文编目暂未收录。'), {
      status: 404,
      cacheControl: 'public, max-age=300',
    });
  }

  const [articlesRes, siblingPagesRes] = await Promise.all([
    db
      .prepare(
        `SELECT article_id, short_id, article_type, category, title, summary, raw_text, char_count,
                bbox_1000_json, top_y, importance_hint, entities_json, prices_json
         FROM articles
         WHERE page_key = ?
         ORDER BY top_y ASC, article_id ASC`
      )
      .bind(page.page_key)
      .all(),
    db
      .prepare(
        `SELECT paper_name, paper_slug, edition, edition_number, article_count
         FROM pages
         WHERE paper_date = ?
         ORDER BY paper_name ASC, edition_number ASC`
      )
      .bind(paperDate)
      .all(),
  ]);

  const articles = articlesRes?.results || [];
  const siblingPages = siblingPagesRes?.results || [];
  const minguo = formatMinguoDate(paperDate);
  const canonicalPath = `/day/${paperDate}/${page.paper_slug}/${page.edition_number}/`;
  const pageTitle = `${paperDate}《${page.paper_name}》${page.edition}全文编目与图文对照（共 ${articles.length} 条） - ${SITE_NAME}`;
  const topTitles = articles
    .slice(0, 4)
    .map((a) => a.title)
    .join('；');
  const pageDesc = `${paperDate}（${minguo}）《${page.paper_name}》${page.edition}共拆解 ${articles.length} 条历史新闻、专电与广告启事，包括：${topTitles}。支持原报影印红框双向定位阅读。`;

  const categories = [...new Set(articles.map((a) => a.category).filter(Boolean))];
  const types = [...new Set(articles.map((a) => a.article_type).filter(Boolean))];

  const rectsSvg = articles
    .map((a) => {
      const box = parseBbox(a.bbox_1000_json);
      if (!box) return '';
      return `<rect class="bbox-rect" data-id="${escapeHtml(a.article_id)}" x="${box[0]}" y="${box[1]}" width="${
        box[2] - box[0]
      }" height="${box[3] - box[1]}"><title>${escapeHtml(a.title)}</title></rect>`;
    })
    .join('');

  const switcherHtml = siblingPages
    .map((p) => {
      const active = p.paper_slug === page.paper_slug && Number(p.edition_number) === Number(page.edition_number);
      return `<a class="page-pill ${active ? 'active' : ''}" href="/day/${escapeHtml(paperDate)}/${escapeHtml(
        p.paper_slug
      )}/${escapeHtml(p.edition_number)}/">《${escapeHtml(p.paper_name)}》${escapeHtml(p.edition)} (${escapeHtml(
        p.article_count
      )})</a>`;
    })
    .join('');

  const cardsHtml = articles
    .map((a) => {
      const box = parseBbox(a.bbox_1000_json);
      const entities = safeJsonParse(a.entities_json, {});
      const entityList = [
        ...(Array.isArray(entities.persons) ? entities.persons : []),
        ...(Array.isArray(entities.locations) ? entities.locations : []),
      ].slice(0, 6);
      return `<article class="item-card" id="a-${escapeHtml(a.article_id)}" data-id="${escapeHtml(
        a.article_id
      )}" data-cat="${escapeHtml(a.category)}" data-type="${escapeHtml(a.article_type)}" data-text="${escapeHtml(
        `${a.title} ${a.summary}`.toLowerCase()
      )}">
        <div class="tag-row" style="margin-bottom:4px">
          <span class="badge badge-cat">${escapeHtml(a.category)}</span>
          <span class="badge">${escapeHtml(typeLabel(a.article_type))}</span>
          ${a.importance_hint >= 4 ? '<span class="badge badge-era">重点</span>' : ''}
        </div>
        <h2 class="item-title"><a href="${escapeHtml(buildArticlePath(a))}">${escapeHtml(a.title)}</a></h2>
        <p class="item-sum">${escapeHtml(a.summary)}</p>
        ${
          entityList.length
            ? `<div class="chip-list" style="margin-bottom:6px">${entityList
                .map((e) => `<a class="chip" rel="nofollow" href="/search?q=${encodeURIComponent(e)}">${escapeHtml(e)}</a>`)
                .join('')}</div>`
            : ''
        }
        <div class="item-actions">
          ${box ? `<button type="button" class="btn-ghost js-locate" data-id="${escapeHtml(a.article_id)}">定位原报红框</button>` : ''}
          <a class="btn-ghost" href="${escapeHtml(buildArticlePath(a))}">独立档案页 →</a>
        </div>
        <details class="ocr-box" style="margin:8px 0 0;padding:8px 10px">
          <summary>OCR 原文（${escapeHtml(a.char_count || String(a.raw_text || '').length)} 字，机识仅供参考）</summary>
          <pre class="ocr-pre" style="margin-top:8px">${escapeHtml(formatOcrForReading(a.raw_text))}</pre>
        </details>
      </article>`;
    })
    .join('');

  const jsonLdList = [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: pageTitle,
      description: pageDesc,
      url: `${CANONICAL_ORIGIN}${canonicalPath}`,
      inLanguage: 'zh-CN',
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: articles.length,
        itemListElement: articles.slice(0, 30).map((a, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: a.title,
          url: `${CANONICAL_ORIGIN}${buildArticlePath(a)}`,
        })),
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: `${CANONICAL_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: paperDate, item: `${CANONICAL_ORIGIN}/day/${paperDate}/` },
        { '@type': 'ListItem', position: 3, name: `${page.paper_name} ${page.edition}`, item: `${CANONICAL_ORIGIN}${canonicalPath}` },
      ],
    },
  ];

  const contentHtml = `
    <nav class="breadcrumb" aria-label="面包屑导航">
      <a href="/">首页</a><span>/</span>
      <a href="/day/${escapeHtml(paperDate)}/">${escapeHtml(paperDate)}</a><span>/</span>
      <span>《${escapeHtml(page.paper_name)}》${escapeHtml(page.edition)}</span>
    </nav>

    <div style="margin-bottom:14px">
      <div class="tag-row" style="margin-bottom:6px">
        <span class="badge badge-red">${escapeHtml(paperDate)}</span>
        ${minguo ? `<span class="badge badge-era">${escapeHtml(minguo)}</span>` : ''}
        <span class="badge">共 ${articles.length} 条结构化编目</span>
      </div>
      <h1 class="article-h1" style="margin-bottom:8px">《${escapeHtml(page.paper_name)}》${escapeHtml(
        page.edition
      )} · 图文双向对照阅读</h1>
      <div class="page-switcher" aria-label="切换当日其他版面">${switcherHtml}</div>
    </div>

    <div class="reader-layout">
      <aside class="reader-left" aria-label="原报高清影印与红框热区">
        <div class="reader-toolbar">
          <span style="color:var(--muted)">点击原报红框定位右侧摘要</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn-ghost" id="zoomOutBtn">－</button>
            <button type="button" class="btn-ghost" id="zoomResetBtn">100%</button>
            <button type="button" class="btn-ghost" id="zoomInBtn">＋</button>
            <a class="btn-ghost" href="${escapeHtml(page.view_url)}" target="_blank" rel="noreferrer">看大图</a>
          </div>
        </div>
        <div class="reader-stage" id="readerStage">
          <div class="reader-canvas" id="readerCanvas">
            <img src="${escapeHtml(page.view_url)}" alt="${escapeHtml(paperDate)}《${escapeHtml(
              page.paper_name
            )}》${escapeHtml(page.edition)}原报影印" decoding="async" />
            <svg class="reader-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">${rectsSvg}</svg>
          </div>
        </div>
      </aside>

      <section aria-label="版面结构化条目列表">
        <div class="filter-bar">
          <select id="catFilter" aria-label="按栏目筛选">
            <option value="">全部栏目 (${articles.length})</option>
            ${categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
          </select>
          <select id="typeFilter" aria-label="按体裁筛选">
            <option value="">全部体裁</option>
            ${types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(typeLabel(t))}</option>`).join('')}
          </select>
          <input type="search" id="kwFilter" placeholder="页内筛选标题或摘要…" aria-label="页内关键词筛选" />
        </div>
        <div id="articleList">${cardsHtml}</div>
      </section>
    </div>
  `;

  const extraScript = `<script>(function(){
    var stage=document.getElementById('readerStage'),canvas=document.getElementById('readerCanvas');
    var rects=[].slice.call(document.querySelectorAll('.bbox-rect'));
    var cards=[].slice.call(document.querySelectorAll('.item-card'));
    var zoom=100;
    function setZoom(z){zoom=Math.max(100,Math.min(260,z));canvas.style.width=zoom+'%';document.getElementById('zoomResetBtn').textContent=zoom+'%';}
    document.getElementById('zoomInBtn').addEventListener('click',function(){setZoom(zoom+35);});
    document.getElementById('zoomOutBtn').addEventListener('click',function(){setZoom(zoom-35);});
    document.getElementById('zoomResetBtn').addEventListener('click',function(){setZoom(100);});
    function activate(id, opts){
      opts=opts||{};
      rects.forEach(function(r){r.classList.toggle('active', r.getAttribute('data-id')===id);});
      cards.forEach(function(c){c.classList.toggle('active', c.getAttribute('data-id')===id);});
      if(opts.scrollCard){
        var el=document.getElementById('a-'+id);
        if(el) el.scrollIntoView({behavior:'smooth',block:'center'});
      }
      if(opts.scrollImage){
        var rect=document.querySelector('.bbox-rect[data-id="'+CSS.escape(id)+'"]');
        if(rect && stage){
          var y=Number(rect.getAttribute('y')||0)/1000;
          var x=Number(rect.getAttribute('x')||0)/1000;
          if(zoom<150) setZoom(160);
          setTimeout(function(){
            stage.scrollTo({top:Math.max(0, canvas.scrollHeight*y-80), left:Math.max(0, canvas.scrollWidth*x-60), behavior:'smooth'});
          }, 160);
        }
      }
    }
    rects.forEach(function(r){
      r.addEventListener('click',function(){activate(r.getAttribute('data-id'),{scrollCard:true});});
    });
    document.querySelectorAll('.js-locate').forEach(function(b){
      b.addEventListener('click',function(){activate(b.getAttribute('data-id'),{scrollImage:true});});
    });
    function applyFilter(){
      var cat=document.getElementById('catFilter').value;
      var typ=document.getElementById('typeFilter').value;
      var kw=(document.getElementById('kwFilter').value||'').trim().toLowerCase();
      cards.forEach(function(c){
        var ok=(!cat||c.dataset.cat===cat)&&(!typ||c.dataset.type===typ)&&(!kw||(c.dataset.text||'').indexOf(kw)!==-1);
        c.style.display=ok?'':'none';
      });
    }
    document.getElementById('catFilter').addEventListener('change',applyFilter);
    document.getElementById('typeFilter').addEventListener('change',applyFilter);
    document.getElementById('kwFilter').addEventListener('input',applyFilter);
    if(location.hash && location.hash.indexOf('#a-')===0){
      var hid;
      try { hid=decodeURIComponent(location.hash.slice(3)); } catch { return; }
      if(hid) activate(hid,{scrollCard:true,scrollImage:true});
    }
  })();</script>`;

  return htmlResponse(
    renderShell({
      title: pageTitle,
      description: pageDesc,
      canonicalPath,
      ogType: 'website',
      ogImage: page.view_url,
      activeNav: 'archive',
      jsonLdList,
      contentHtml,
      extraScript,
    })
  );
}

let cachedSearchMeta = null;
let cachedSearchMetaAt = 0;
const SEARCH_META_TTL_MS = 10 * 60 * 1000;

async function loadStaticSearchMeta(env, origin, { since, until }) {
  if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') return null;
  const now = Date.now();
  if (cachedSearchMeta?.since === since && cachedSearchMeta.until === until && now - cachedSearchMetaAt < SEARCH_META_TTL_MS) {
    return cachedSearchMeta;
  }
  try {
    const res = await env.ASSETS.fetch(new Request(`${origin}/search-meta.json`, { method: 'GET' }));
    if (!res || !res.ok) return null;
    const text = await res.text();
    const data = safeJsonParse(text, null);
    if (!data || !Array.isArray(data.papers)) return null;
    const min = data.window?.since ?? data.stats?.min_date;
    const max = data.window?.until ?? data.stats?.max_date;
    if (!min || !max || min < since || max > until) return null;
    cachedSearchMeta = {
      since, until,
      stats: data.stats || null,
      papers: data.papers,
      hotEntities: Array.isArray(data.hotEntities) ? data.hotEntities : [],
    };
    cachedSearchMetaAt = now;
    return cachedSearchMeta;
  } catch {
    return null;
  }
}

/**
 * 3. 跨日全文检索：/search
 */
async function handleSearchPage(db, url, env, { since, until }) {
  const q = (url.searchParams.get('q') || '').trim();
  const paper = (url.searchParams.get('paper') || '').trim();
  const category = (url.searchParams.get('category') || '').trim();
  const articleType = (url.searchParams.get('type') || '').trim();
  const pageNum = Math.min(40, Math.max(1, Number(url.searchParams.get('page') || 1) || 1));
  const pageSize = 25;
  const offset = (pageNum - 1) * pageSize;

  const hasFilter = Boolean(q || paper || category || articleType);
  const staticMeta = await loadStaticSearchMeta(env, url.origin, { since, until });

  let statsRow = staticMeta?.stats || null;
  let paperOptions = staticMeta?.papers || null;
  let hotEntities = staticMeta?.hotEntities || null;

  if (!paperOptions) {
    const papersRes = await db
      .prepare(`SELECT DISTINCT paper_name FROM pages WHERE paper_date BETWEEN ? AND ? ORDER BY paper_name ASC`)
      .bind(since, until)
      .all();
    paperOptions = (papersRes?.results || []).map((r) => r.paper_name);
  }

  if (!hasFilter && (!statsRow || !hotEntities)) {
    const [d1Stats, d1Hot] = await Promise.all([
      statsRow
        ? Promise.resolve(statsRow)
        : db
            .prepare(
              `SELECT COUNT(*) AS total, COUNT(DISTINCT paper_date) AS days, MIN(paper_date) AS min_date, MAX(paper_date) AS max_date FROM articles WHERE paper_date BETWEEN ? AND ?`
            )
            .bind(since, until)
            .first(),
      hotEntities
        ? Promise.resolve({ results: hotEntities })
        : db
            .prepare(
              `SELECT entity_name, COUNT(*) AS cnt
               FROM article_entities WHERE paper_date BETWEEN ? AND ?
               GROUP BY entity_name
               ORDER BY cnt DESC
               LIMIT 24`
            )
            .bind(since, until)
            .all(),
    ]);
    statsRow = d1Stats;
    hotEntities = d1Hot?.results || [];
  }
  hotEntities = hotEntities || [];

  let results = [];
  let totalMatches = 0;

  if (hasFilter) {
    const ftsQuery = q ? buildCjkFtsQuery(q) : '';
    const where = ['a.paper_date BETWEEN ? AND ?'];
    const binds = [since, until];

    if (paper) {
      where.push('a.paper_name = ?');
      binds.push(paper);
    }
    if (category) {
      where.push('a.category = ?');
      binds.push(category);
    }
    if (articleType) {
      where.push('a.article_type = ?');
      binds.push(articleType);
    }

    if (ftsQuery) {
      const whereSql = where.length ? `AND ${where.join(' AND ')}` : '';
      const countRow = await db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM articles_fts f
           JOIN articles a ON a.article_id = f.article_id
           WHERE articles_fts MATCH ? ${whereSql}`
        )
        .bind(ftsQuery, ...binds)
        .first();
      totalMatches = Number(countRow?.c || 0);

      const rowsRes = await db
        .prepare(
          `SELECT a.article_id, a.short_id, a.paper_date, a.paper_name, a.paper_slug, a.edition, a.edition_number,
                  a.category, a.article_type, a.title, a.summary, a.importance_hint
           FROM articles_fts f
           JOIN articles a ON a.article_id = f.article_id
           WHERE articles_fts MATCH ? ${whereSql}
           ORDER BY bm25(articles_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 5.0, 1.0, 4.0), a.paper_date DESC
           LIMIT ? OFFSET ?`
        )
        .bind(ftsQuery, ...binds, pageSize, offset)
        .all();
      results = rowsRes?.results || [];
    } else {
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const countRow = await db
        .prepare(`SELECT COUNT(*) AS c FROM articles a ${whereSql}`)
        .bind(...binds)
        .first();
      totalMatches = Number(countRow?.c || 0);

      const rowsRes = await db
        .prepare(
          `SELECT a.article_id, a.short_id, a.paper_date, a.paper_name, a.paper_slug, a.edition, a.edition_number,
                  a.category, a.article_type, a.title, a.summary, a.importance_hint
           FROM articles a
           ${whereSql}
           ORDER BY a.paper_date DESC, a.importance_hint DESC, a.top_y ASC
           LIMIT ? OFFSET ?`
        )
        .bind(...binds, pageSize, offset)
        .all();
      results = rowsRes?.results || [];
    }
  }

  const buildPageUrl = (p) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (paper) sp.set('paper', paper);
    if (category) sp.set('category', category);
    if (articleType) sp.set('type', articleType);
    if (p > 1) sp.set('page', String(p));
    const qs = sp.toString();
    return qs ? `/search?${qs}` : '/search';
  };

  const resultsHtml = hasFilter
    ? results.length
      ? `<p style="font-size:13px;color:var(--muted);margin:0 0 12px">共找到 <strong>${totalMatches}</strong> 条民国旧报档案（第 ${pageNum} 页）</p>
        ${results
          .map(
            (r) => `<article class="item-card">
              <div class="tag-row" style="margin-bottom:4px">
                <a class="badge badge-red" href="/day/${escapeHtml(r.paper_date)}/">${escapeHtml(r.paper_date)}</a>
                <a class="badge" href="/day/${escapeHtml(r.paper_date)}/${escapeHtml(r.paper_slug)}/${escapeHtml(
              r.edition_number
            )}/#a-${encodeURIComponent(r.article_id)}">《${escapeHtml(r.paper_name)}》${escapeHtml(r.edition)}</a>
                <span class="badge badge-cat">${escapeHtml(r.category)}</span>
                <span class="badge">${escapeHtml(typeLabel(r.article_type))}</span>
              </div>
              <h2 class="item-title"><a href="${escapeHtml(buildArticlePath(r))}">${escapeHtml(r.title)}</a></h2>
              <p class="item-sum">${escapeHtml(r.summary)}</p>
            </article>`
          )
          .join('')}
        <nav class="pager">
          <div>${pageNum > 1 ? `<a href="${escapeHtml(buildPageUrl(pageNum - 1))}">← 上一页</a>` : ''}</div>
          <div>${offset + results.length < totalMatches ? `<a href="${escapeHtml(buildPageUrl(pageNum + 1))}">下一页 →</a>` : ''}</div>
        </nav>`
      : `<div class="card"><p style="margin:0">未检索到匹配记录，建议缩短关键词或切换筛选条件。</p></div>`
    : `<section class="card">
        <h2 style="font-family:var(--serif);font-size:18px;margin:0 0 10px">高频历史人物、地点与机构</h2>
        <p style="font-size:13px;color:var(--muted);margin:0 0 12px">已索引 ${escapeHtml(
          statsRow?.min_date || ''
        )} 至 ${escapeHtml(statsRow?.max_date || '')} 共 ${escapeHtml(statsRow?.days || 0)} 天、${escapeHtml(
        statsRow?.total || 0
      )} 条结构化民国旧报档案（含新闻、专电、广告、启事与商情）。</p>
        <div class="chip-list">${hotEntities
          .map(
            (e) =>
              `<a class="chip" rel="nofollow" href="/search?q=${encodeURIComponent(e.entity_name)}">${escapeHtml(e.entity_name)} (${escapeHtml(
                e.cnt
              )})</a>`
          )
          .join('')}</div>
      </section>`;

  const contentHtml = `
    <h1 class="article-h1">民国旧报全文检索</h1>
    <form class="search-form" method="GET" action="/search">
      <input type="search" name="q" value="${escapeHtml(q)}" placeholder="搜索人名、地名、商号、事件或物价（如：孙传芳、面粉、银行）" />
      <select name="paper" aria-label="按报纸筛选">
        <option value="">全部报纸</option>
        ${paperOptions
          .map((p) => `<option value="${escapeHtml(p)}" ${paper === p ? 'selected' : ''}>《${escapeHtml(p)}》</option>`)
          .join('')}
      </select>
      <select name="category" aria-label="按栏目筛选">
        <option value="">全部栏目</option>
        ${['军事', '时政', '外交', '国际', '社会民生', '金融商业', '广告物价']
          .map((c) => `<option value="${c}" ${category === c ? 'selected' : ''}>${c}</option>`)
          .join('')}
      </select>
      <select name="type" aria-label="按体裁筛选">
        <option value="">全部体裁</option>
        ${Object.entries(TYPE_LABELS)
          .map(([k, v]) => `<option value="${k}" ${articleType === k ? 'selected' : ''}>${v}</option>`)
          .join('')}
      </select>
      <button type="submit" class="btn-primary">检索</button>
    </form>
    ${resultsHtml}
  `;

  return htmlResponse(
    renderShell({
      title: q ? `“${q}”民国旧报检索结果 - ${SITE_NAME}` : `民国旧报全文检索 - ${SITE_NAME}`,
      description: '跨报刊、跨日期全文检索百年前民国老报的新闻、专电、广告、启事与商情物价，支持一键红框定位原报影印。',
      canonicalPath: '/search',
      robots: hasFilter ? 'noindex, follow' : 'index, follow',
      activeNav: 'search',
      contentHtml,
    }),
    { cacheControl: hasFilter ? 'public, max-age=120, s-maxage=600' : 'public, max-age=600, s-maxage=3600' }
  );
}

/**
 * 4. 动态 Sitemap Index + 版面/文章分片 Sitemap
 */
async function handleSitemapIndex(db, { since, until }) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS c FROM articles WHERE paper_date BETWEEN ? AND ?`)
    .bind(since, until)
    .first();
  const totalArticles = Number(row?.c || 0);
  const articlePages = Math.max(1, Math.ceil(totalArticles / SITEMAP_PAGE_SIZE));
  const nowIso = new Date().toISOString();

  const entries = [`${CANONICAL_ORIGIN}/sitemap-core.xml`];
  for (let i = 1; i <= articlePages; i += 1) {
    entries.push(`${CANONICAL_ORIGIN}/sitemap-articles-${i}.xml`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map((loc) => `  <sitemap><loc>${escapeXml(loc)}</loc><lastmod>${nowIso}</lastmod></sitemap>`).join('\n')}
</sitemapindex>\n`;
  return xmlResponse(xml);
}

async function handleSitemapPages(db, { since, until }) {
  const res = await db
    .prepare(`SELECT paper_date, paper_slug, edition_number, updated_at FROM pages WHERE paper_date BETWEEN ? AND ? ORDER BY paper_date DESC, paper_slug, edition_number`)
    .bind(since, until)
    .all();
  const rows = res?.results || [];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows
  .map((r) => {
    const loc = `${CANONICAL_ORIGIN}/day/${r.paper_date}/${r.paper_slug}/${r.edition_number}/`;
    return `  <url><loc>${escapeXml(loc)}</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>`;
  })
  .join('\n')}
</urlset>\n`;
  return xmlResponse(xml);
}

async function handleSitemapArticles(db, pageIndex, { since, until }) {
  const safePage = Math.max(1, Number(pageIndex || 1) || 1);
  const offset = (safePage - 1) * SITEMAP_PAGE_SIZE;
  const res = await db
    .prepare(
      `SELECT article_id, short_id, title, importance_hint
       FROM articles WHERE paper_date BETWEEN ? AND ?
       ORDER BY paper_date DESC, importance_hint DESC, article_id ASC
       LIMIT ? OFFSET ?`
    )
    .bind(since, until, SITEMAP_PAGE_SIZE, offset)
    .all();
  const rows = res?.results || [];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows
  .map((r) => {
    const loc = `${CANONICAL_ORIGIN}${buildArticlePath(r)}`;
    const pri = Number(r.importance_hint || 2) >= 4 ? '0.6' : '0.5';
    return `  <url><loc>${escapeXml(loc)}</loc><changefreq>yearly</changefreq><priority>${pri}</priority></url>`;
  })
  .join('\n')}
</urlset>\n`;
  return xmlResponse(xml);
}

/**
 * 5. 只读编目 JSON API：/api/catalog/day/<date>
 */
async function handleDayCatalogApi(db, paperDate) {
  const [pagesRes, articlesRes] = await Promise.all([
    db
      .prepare(
        `SELECT page_key, paper_name, paper_slug, edition, edition_number, view_url, article_count
         FROM pages WHERE paper_date = ? ORDER BY paper_name, edition_number`
      )
      .bind(paperDate)
      .all(),
    db
      .prepare(
        `SELECT article_id, page_key, paper_name, paper_slug, edition, edition_number,
                article_type, category, title, summary, importance_hint, bbox_1000_json
         FROM articles WHERE paper_date = ? ORDER BY importance_hint DESC, top_y ASC`
      )
      .bind(paperDate)
      .all(),
  ]);

  return jsonResponse({
    paper_date: paperDate,
    pages: pagesRes?.results || [],
    articles: articlesRes?.results || [],
  });
}

/**
 * 统一分发动态档案路由；未命中则返回 null，交给 Static Assets。
 */
export async function handleArchiveRequest(request, env, dateWindow = publicWindow(env)) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const db = env?.ARCHIVE_DB;
  if (!db) return null;

  const url = new URL(request.url);
  const pathname = url.pathname;

  const datedPath = /^\/(?:day|api\/catalog\/day)\/(\d{4}-\d{2}-\d{2})(?:\/|$)/.exec(pathname);
  if (datedPath && (datedPath[1] < dateWindow.since || datedPath[1] > dateWindow.until)) {
    return new Response('Not Found', { status: 404 });
  }

  // 1. 单条档案独立页：/article/<short_id>/<title_slug>/（兼容 /article/<id>/ 自动 301 到带标题的规范路径）
  const articleMatch = /^\/article\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (articleMatch) {
    let lookupId;
    try {
      lookupId = decodeURIComponent(articleMatch[1]);
      if (articleMatch[2]) decodeURIComponent(articleMatch[2]);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    return handleArticlePage(db, lookupId, url, dateWindow);
  }

  // 2. 版面图文双向联动阅读器：/day/<date>/<paper_slug>/<edition_no>/
  const editionMatch = /^\/day\/(\d{4}-\d{2}-\d{2})\/([a-z0-9-]+)\/(\d+)(\/?)$/.exec(pathname);
  if (editionMatch) {
    if (!editionMatch[4]) {
      return Response.redirect(`${url.origin}${pathname}/`, 301);
    }
    return handleEditionPage(db, editionMatch[1], editionMatch[2], Number(editionMatch[3]));
  }

  // 3. 跨日全文检索：/search
  if (pathname === '/search' || pathname === '/search/') {
    return handleSearchPage(db, url, env, dateWindow);
  }

  // 4. 动态 Sitemap 体系
  if (pathname === '/sitemap.xml') {
    return handleSitemapIndex(db, dateWindow);
  }
  if (pathname === '/sitemap-pages.xml') {
    return handleSitemapPages(db, dateWindow);
  }
  const smArticlesMatch = /^\/sitemap-articles(?:-(\d+))?\.xml$/.exec(pathname);
  if (smArticlesMatch) {
    return handleSitemapArticles(db, Number(smArticlesMatch[1] || 1), dateWindow);
  }

  // 5. 只读当日编目 API
  const dayApiMatch = /^\/api\/catalog\/day\/(\d{4}-\d{2}-\d{2})$/.exec(pathname);
  if (dayApiMatch) {
    return handleDayCatalogApi(db, dayApiMatch[1]);
  }

  return null;
}
