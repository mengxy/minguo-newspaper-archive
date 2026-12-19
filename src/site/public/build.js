import 'dotenv/config';
import { checkRedlinePolicy, sitePolicy } from '../../shared/editorial/redline-check.js';
import { publicCalendar, publicWindow } from '../../shared/editorial/public-window.js';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { getArchiveDbPath } from '../../archive/archive-db.js';
import { ensureDir, isDirectRun, logger } from '../../shared/utils.js';
import {
  buildArticleShortId,
  buildArticleTitleSlug,
  resolvePaperSlug,
} from './d1-sync.js';
import {
  dayFallbackBody,
  getArchivePapers,
  getDefaultCacheDir,
  loadPublicArchive,
  renderArchivePage,
  renderDayDigestJson,
  renderDayMarkdown,
  renderDayPage,
  renderHomePage,
  renderLlmsTxt,
  renderNotFoundPage,
  renderPaperPage,
  renderRobotsTxt,
  renderRssFeed,
  renderSitemapXml,
  renderTodayJson,
  renderYearPage,
} from './render.js';
import { buildMapDataJson, renderMapRedirectPage, renderMapWorkbench } from './map.js';

function getDistDir() {
  return path.resolve(process.cwd(), process.env.PUBLIC_DIST_DIR || './dist-public');
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildCloudflareHeaders() {
  return [
    '/media/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '  X-Content-Type-Options: nosniff',
    '',
    '/day/*',
    '  Cache-Control: public, max-age=600, s-maxage=86400, stale-while-revalidate=604800',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/archive/*',
    '  Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/map/*',
    '  Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/map/data.json',
    '  Content-Type: application/json; charset=utf-8',
    '  Cache-Control: public, max-age=300, s-maxage=3600',
    '  Access-Control-Allow-Origin: *',
    '  X-Robots-Tag: noindex',
    '',
    '/',
    '  Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/404.html',
    '  Cache-Control: public, max-age=300',
    '  X-Content-Type-Options: nosniff',
    '  X-Robots-Tag: noindex',
    '',
    '/sitemap.xml',
    '  Content-Type: application/xml; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '',
    '/sitemap-core.xml',
    '  Content-Type: application/xml; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '',
    '/sitemap-articles-*.xml',
    '  Content-Type: application/xml; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '',
    '/search-meta.json',
    '  Content-Type: application/json; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '  X-Robots-Tag: noindex',
    '',
    '/feed.xml',
    '  Content-Type: application/rss+xml; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '',
    '/robots.txt',
    '  Content-Type: text/plain; charset=utf-8',
    '  Cache-Control: public, max-age=3600',
    '',
    '/llms.txt',
    '  Content-Type: text/plain; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=3600',
    '  Access-Control-Allow-Origin: *',
    '  X-Robots-Tag: noindex',
    '',
    '/day/*/index.md',
    '  Content-Type: text/markdown; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=86400',
    '  Access-Control-Allow-Origin: *',
    '  X-Robots-Tag: noindex',
    '',
    '/year/*',
    '  Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/paper/*',
    '  Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/today.json',
    '  Content-Type: application/json; charset=utf-8',
    '  Cache-Control: public, max-age=300, s-maxage=3600',
    '  Access-Control-Allow-Origin: *',
    '  X-Robots-Tag: noindex',
    '',
    '/logo.png',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/favicon.ico',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/favicon.svg',
    '  Content-Type: image/svg+xml; charset=utf-8',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/apple-touch-icon.png',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/favicon-48x48.png',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/favicon-192x192.png',
    '  Cache-Control: public, max-age=86400, s-maxage=604800',
    '  X-Content-Type-Options: nosniff',
    '',
    '/day/*/digest.json',
    '  Content-Type: application/json; charset=utf-8',
    '  Cache-Control: public, max-age=600, s-maxage=86400',
    '  Access-Control-Allow-Origin: *',
    '  X-Robots-Tag: noindex',
    '',
  ].join('\n');
}

function buildCloudflareRedirects() {
  return [
    '/today / 302',
    '/rss /feed.xml 301',
    '/day /archive/ 301',
    '/day/ /archive/ 301',
    '/paper /archive/ 301',
    '/paper/ /archive/ 301',
    '/year /archive/ 301',
    '/year/ /archive/ 301',
    '',
  ].join('\n');
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 构建期从本地 archive.sqlite 静态导出：
 * 1. /search-meta.json（检索页统计、报纸选项、高频实体，避免 Worker 每次访问 /search 扫全表）
 * 2. /sitemap.xml 与 /sitemap-articles-*.xml（静态 Sitemap，零 D1 行读取）
 */
async function exportStaticArchiveMetaAndSitemaps(distDir, { siteUrl, since, until }) {
  const dbPath = getArchiveDbPath();
  try {
    await fs.access(dbPath);
  } catch {
    return null;
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const statsRow = db
      .prepare(
        `SELECT COUNT(*) AS total,
                COUNT(DISTINCT paper_date) AS days,
                MIN(paper_date) AS min_date,
                MAX(paper_date) AS max_date
         FROM articles
         WHERE paper_date >= ? AND paper_date <= ?`
      )
      .get(since, until);

    const paperRows = db
      .prepare(
        `SELECT DISTINCT paper_name
         FROM pages
         WHERE paper_date >= ? AND paper_date <= ?
         ORDER BY paper_name ASC`
      )
      .all(since, until);

    const hotEntityRows = db
      .prepare(
        `SELECT ae.entity_name, COUNT(*) AS cnt
         FROM article_entities ae
         JOIN articles a ON a.article_id = ae.article_id
         WHERE a.paper_date >= ? AND a.paper_date <= ?
         GROUP BY ae.entity_name
         ORDER BY cnt DESC
         LIMIT 24`
      )
      .all(since, until);

    const searchMeta = {
      generated_at: new Date().toISOString(),
      window: { since, until },
      stats: {
        total: Number(statsRow?.total || 0),
        days: Number(statsRow?.days || 0),
        min_date: statsRow?.min_date || '',
        max_date: statsRow?.max_date || '',
      },
      papers: paperRows.map((r) => r.paper_name).filter(Boolean),
      hotEntities: hotEntityRows.map((r) => ({
        entity_name: r.entity_name,
        cnt: Number(r.cnt || 0),
      })),
    };

    await fs.writeFile(
      path.join(distDir, 'search-meta.json'),
      JSON.stringify(searchMeta),
      'utf-8'
    );

    const articles = db
      .prepare(
        `SELECT article_id, paper_date, paper_name, edition_number, title, importance_hint
         FROM articles
         WHERE paper_date >= ? AND paper_date <= ?
         ORDER BY paper_date DESC, importance_hint DESC, article_id ASC`
      )
      .all(since, until);

    if (articles.length > 0) {
      const pageSize = 10000;
      const totalPages = Math.max(1, Math.ceil(articles.length / pageSize));
      const nowIso = new Date().toISOString();
      const indexEntries = [`${siteUrl}/sitemap-core.xml`];

      for (let pageIdx = 1; pageIdx <= totalPages; pageIdx += 1) {
        const slice = articles.slice((pageIdx - 1) * pageSize, pageIdx * pageSize);
        const artXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${slice
  .map((r) => {
    const paperSlug = resolvePaperSlug(r.paper_name);
    const sid = buildArticleShortId(r.article_id, r.paper_date, paperSlug, r.edition_number);
    const slug = buildArticleTitleSlug(r.title || '');
    const articlePath = slug
      ? `/article/${encodeURIComponent(sid)}/${encodeURIComponent(slug)}/`
      : `/article/${encodeURIComponent(sid)}/`;
    const loc = `${siteUrl}${articlePath}`;
    const pri = Number(r.importance_hint || 2) >= 4 ? '0.6' : '0.5';
    return `  <url><loc>${escapeXml(loc)}</loc><changefreq>yearly</changefreq><priority>${pri}</priority></url>`;
  })
  .join('\n')}
</urlset>\n`;
        const fileName = `sitemap-articles-${pageIdx}.xml`;
        await fs.writeFile(path.join(distDir, fileName), artXml, 'utf-8');
        indexEntries.push(`${siteUrl}/${fileName}`);
      }

      const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${indexEntries
  .map((loc) => `  <sitemap><loc>${escapeXml(loc)}</loc><lastmod>${nowIso}</lastmod></sitemap>`)
  .join('\n')}
</sitemapindex>\n`;
      await fs.writeFile(path.join(distDir, 'sitemap.xml'), indexXml, 'utf-8');
      return { totalArticles: articles.length, sitemapShards: totalPages };
    }

    return { totalArticles: 0, sitemapShards: 0 };
  } catch (err) {
    logger.warn(`构建期导出静态 search-meta / sitemap 失败（将回退 D1 动态模式）：${err?.message || err}`);
    return null;
  } finally {
    db.close();
  }
}

async function inspectDistBundle(dirPath) {
  let fileCount = 0;
  let totalBytes = 0;
  let maxFileBytes = 0;
  let maxFileRel = '';

  async function walk(curDir) {
    const entries = await fs.readdir(curDir, { withFileTypes: true });
    for (const ent of entries) {
      const fullPath = path.join(curDir, ent.name);
      if (ent.isDirectory()) {
        await walk(fullPath);
      } else if (ent.isFile()) {
        const st = await fs.stat(fullPath);
        fileCount += 1;
        totalBytes += st.size;
        if (st.size > maxFileBytes) {
          maxFileBytes = st.size;
          maxFileRel = path.relative(dirPath, fullPath);
        }
      }
    }
  }

  await walk(dirPath);
  return { fileCount, totalBytes, maxFileBytes, maxFileRel };
}

function publicDayFields(day) {
  const fields = {
    event: day.event,
    headline: day.headline,
    excerpt: day.excerpt,
    context: day.context_markdown,
    body: day.has_digest ? day.digest_body_markdown : dayFallbackBody(day),
  };
  for (const [i, title] of (day.candidate_titles ?? []).entries()) fields[`candidate_titles[${i}]`] = title;
  for (const [i, item] of (day.news_items ?? []).entries()) {
    fields[`news_items[${i}].title`] = item.title;
    fields[`news_items[${i}].summary`] = item.summary;
  }
  return fields;
}

export function validatePublicArchive(days, { since, until }, dbPath = getArchiveDbPath()) {
  const errors = [];
  const warnings = [];
  function check(location, fields) {
    const result = checkRedlinePolicy(sitePolicy, fields);
    for (const error of result.errors) errors.push(`${location} ${error}`);
    for (const warning of result.warnings) warnings.push(`${location} ${warning}`);
  }
  for (const day of days) check(day.date, publicDayFields(day));

  // D1 与文章 Sitemap 还会公开没有日报的编目。只检查编辑文案，保留 OCR 原文。
  if (existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const articles = db.prepare(`SELECT paper_date, article_id, title, summary
        FROM articles WHERE paper_date BETWEEN ? AND ?`);
      for (const row of articles.iterate(since, until)) {
        check(`${row.paper_date}/${row.article_id}`, { title: row.title, summary: row.summary });
      }
    } finally {
      db.close();
    }
  }
  if (warnings.length) logger.warn(`[site] ${warnings.length} 处待复核，最多列出 10 处：${warnings.slice(0, 10).join('；')}`);
  if (errors.length) throw new Error(`[site] ${errors.length} 处红线错误：${errors.join('；')}`);
}

/**
 * 将整个外部公众版生成为纯静态站点 dist-public/（针对 Cloudflare Workers Static Assets 优化）
 */
export async function buildPublicStaticSite(options = {}) {
  const includeRaw = Boolean(options.includeRaw);
  const siteUrl = (options.siteUrl || process.env.PUBLIC_SITE_URL || 'https://bainian.today').replace(
    /\/+$/,
    ''
  );
  const mediaUrlPrefix = (
    options.mediaUrlPrefix ||
    process.env.PUBLIC_MEDIA_BASE_URL ||
    '/media'
  ).replace(/\/+$/, '');
  const distDir = getDistDir();
  const cacheDir = getDefaultCacheDir();

  logger.info(`正在构建外部公众版静态站点 (目标域名：${siteUrl}，WebP + Cloudflare 边缘缓存)...`);
  const calendar = publicCalendar();
  const dateWindow = publicWindow(process.env, calendar);
  const archive = await loadPublicArchive({ cacheDir, mediaUrlPrefix, calendar, dateWindow });
  validatePublicArchive(archive.days, dateWindow);

  await fs.rm(distDir, { recursive: true, force: true });
  await ensureDir(distDir);
  await ensureDir(path.join(distDir, 'archive'));
  await ensureDir(path.join(distDir, 'map'));
  await ensureDir(path.join(distDir, 'media', 'thumb'));
  await ensureDir(path.join(distDir, 'media', 'view'));
  await ensureDir(path.join(distDir, 'media', 'clips'));
  if (includeRaw) {
    await ensureDir(path.join(distDir, 'media', 'raw'));
  }

  const renderOpts = { siteUrl };
  const mapWorkbench = renderMapWorkbench(archive);
  await fs.writeFile(
    path.join(distDir, 'index.html'),
    renderHomePage(archive, { ...renderOpts, mapWorkbench }),
    'utf-8'
  );
  await fs.writeFile(
    path.join(distDir, 'archive', 'index.html'),
    renderArchivePage(archive, renderOpts),
    'utf-8'
  );
  await fs.writeFile(
    path.join(distDir, 'map', 'index.html'),
    renderMapRedirectPage(renderOpts),
    'utf-8'
  );
  await fs.writeFile(
    path.join(distDir, 'map', 'data.json'),
    await buildMapDataJson(archive, renderOpts),
    'utf-8'
  );
  await fs.writeFile(path.join(distDir, '404.html'), renderNotFoundPage(renderOpts), 'utf-8');
  const coreSitemapXml = renderSitemapXml(archive, renderOpts);
  await fs.writeFile(path.join(distDir, 'sitemap.xml'), coreSitemapXml, 'utf-8');
  await fs.writeFile(path.join(distDir, 'sitemap-core.xml'), coreSitemapXml, 'utf-8');
  const staticArchiveMeta = await exportStaticArchiveMetaAndSitemaps(distDir, { siteUrl, ...dateWindow });
  if (staticArchiveMeta) {
    logger.info(
      `已静态导出 search-meta.json 与 ${staticArchiveMeta.sitemapShards} 个文章 Sitemap 分片（共 ${staticArchiveMeta.totalArticles} 条，零 D1 行读取）`
    );
  }
  await fs.writeFile(path.join(distDir, 'robots.txt'), renderRobotsTxt(renderOpts), 'utf-8');
  await fs.writeFile(path.join(distDir, 'llms.txt'), renderLlmsTxt(archive, renderOpts), 'utf-8');
  await fs.writeFile(path.join(distDir, 'feed.xml'), renderRssFeed(archive, renderOpts), 'utf-8');
  await fs.writeFile(path.join(distDir, 'today.json'), renderTodayJson(archive, renderOpts), 'utf-8');
  await fs.writeFile(path.join(distDir, '_headers'), buildCloudflareHeaders(), 'utf-8');
  await fs.writeFile(path.join(distDir, '_redirects'), buildCloudflareRedirects(), 'utf-8');

  const assetsDir = path.resolve(process.cwd(), 'src', 'site', 'public', 'assets');
  for (const iconFile of ['logo.png', 'favicon.ico', 'favicon.svg', 'favicon-48x48.png', 'favicon-192x192.png', 'apple-touch-icon.png']) {
    await fs.copyFile(path.join(assetsDir, iconFile), path.join(distDir, iconFile));
  }
  const distAssetsDir = path.join(distDir, 'assets');
  await ensureDir(distAssetsDir);
  for (const entry of await fs.readdir(assetsDir)) {
    if (entry.toLowerCase().endsWith('.png')) {
      await fs.copyFile(path.join(assetsDir, entry), path.join(distAssetsDir, entry));
    }
  }

  for (const [yr] of archive.years) {
    const yearDir = path.join(distDir, 'year', yr);
    await ensureDir(yearDir);
    await fs.writeFile(path.join(yearDir, 'index.html'), renderYearPage(archive, yr, renderOpts), 'utf-8');
  }

  const archivePapers = getArchivePapers(archive);
  for (const p of archivePapers) {
    const paperDir = path.join(distDir, 'paper', p.slug);
    await ensureDir(paperDir);
    await fs.writeFile(path.join(paperDir, 'index.html'), renderPaperPage(archive, p.slug, renderOpts), 'utf-8');
  }

  const copiedThumbs = new Set();
  const copiedViews = new Set();
  const copiedCovers = new Set();

  for (const day of archive.days) {
    const dayDir = path.join(distDir, 'day', day.date);
    await ensureDir(dayDir);
    await fs.writeFile(
      path.join(dayDir, 'index.html'),
      renderDayPage(archive, day.date, { ...renderOpts, includeRaw }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(dayDir, 'digest.json'),
      renderDayDigestJson(archive, day.date, renderOpts),
      'utf-8'
    );
    await fs.writeFile(
      path.join(dayDir, 'index.md'),
      renderDayMarkdown(archive, day.date, renderOpts),
      'utf-8'
    );

    if (Array.isArray(day.news_clips) && day.news_clips.length > 0) {
      const dayClipDistDir = path.join(distDir, 'media', 'clips', day.date);
      await ensureDir(dayClipDistDir);
      const copiedClips = new Set();
      for (const item of day.news_clips) {
        for (const src of item.sources || []) {
          if (!src.clip_path || !src.clip_filename || copiedClips.has(src.clip_filename)) continue;
          await fs.copyFile(src.clip_path, path.join(dayClipDistDir, src.clip_filename));
          copiedClips.add(src.clip_filename);
        }
      }
    }

    for (const paper of day.papers) {
      if (!copiedThumbs.has(paper.thumb_filename)) {
        await fs.copyFile(
          paper.thumb_path,
          path.join(distDir, 'media', 'thumb', paper.thumb_filename)
        );
        copiedThumbs.add(paper.thumb_filename);
      }
      if (!copiedViews.has(paper.view_filename)) {
        await fs.copyFile(
          paper.view_path,
          path.join(distDir, 'media', 'view', paper.view_filename)
        );
        copiedViews.add(paper.view_filename);
      }
      if (includeRaw) {
        const rawSrc = path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output', paper.raw_filename);
        await fs.copyFile(rawSrc, path.join(distDir, 'media', 'raw', paper.raw_filename));
      }
    }
  }

  const bundle = await inspectDistBundle(distDir);
  const maxMiB = (bundle.maxFileBytes / (1024 * 1024)).toFixed(2);
  if (bundle.maxFileBytes > 25 * 1024 * 1024) {
    logger.warn(
      `存在超过 Cloudflare 25 MiB 单文件限制的资源：${bundle.maxFileRel} (${maxMiB} MiB)`
    );
  }
  if (bundle.fileCount > 20000) {
    logger.warn(`导出文件总数 (${bundle.fileCount}) 超过 Cloudflare 免费版 20,000 文件配额`);
  }

  logger.success(`静态站点已导出至：${distDir}`);
  logger.info(
    `共生成 ${archive.days.length + archive.years.length + archivePapers.length + 4} 个 HTML 页面 + ${archive.days.length} 份 index.md + map/data.json + _headers / _redirects / sitemap.xml / robots.txt / llms.txt / feed.xml`
  );
  logger.info(
    `Cloudflare 产物校验：总文件 ${bundle.fileCount} 个（上限 20,000），总大小 ${formatMb(
      bundle.totalBytes
    )}，最大单文件 ${bundle.maxFileRel || '-'} (${maxMiB} MiB，上限 25 MiB)`
  );
  logger.info(
    `图片极限压缩：原始扫描总体积 ${formatMb(archive.stats.rawBytesTotal)} ➔ 缩略图 ${formatMb(
      archive.stats.optimizedThumbBytesTotal
    )} / 高清阅览图 ${formatMb(archive.stats.optimizedViewBytesTotal)}`
  );

  return { distDir, archive, bundle, dateWindow };
}

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      'site-url': { type: 'string' },
      'media-url': { type: 'string' },
      'include-raw': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  npm run build:public [-- --site-url https://bainian.today --media-url /media --include-raw]
`);
    process.exit(0);
  }

  buildPublicStaticSite({
    siteUrl: values['site-url'],
    mediaUrlPrefix: values['media-url'],
    includeRaw: values['include-raw'],
  }).catch((error) => {
    logger.error(`构建外部静态站点失败：${error.message}`);
    process.exit(1);
  });
}
