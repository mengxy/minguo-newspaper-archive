import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { getArchiveDbPath, tokenizeForCjkFts } from '../../archive/archive-db.js';
import { ensureDir, getHundredYearsAgoDate, isDirectRun, logger } from '../../shared/utils.js';
import { execFileWithRetry } from './wrangler-retry.js';

export const PAPER_SLUG_MAP = {
  申报: 'shenbao',
  大公报: 'dagongbao',
  人民日报: 'renminribao',
  益世报: 'yishibao',
  中央日报: 'zhongyangribao',
  新华日报: 'xinhuaribao',
  晨报: 'chenbao',
  时报: 'shibao',
  民国日报: 'minguoribao',
  顺天时报: 'shuntianshibao',
  世界日报: 'shijieribao',
  大刚报: 'dagangbao',
  华北日报: 'huabeiribao',
};

export function resolvePaperSlug(paperName) {
  const name = String(paperName || '').trim();
  if (PAPER_SLUG_MAP[name]) return PAPER_SLUG_MAP[name];
  const hex = Buffer.from(name || 'paper', 'utf8').toString('hex').slice(0, 12);
  return `paper-${hex}`;
}

export function buildArticleShortId(articleId, paperDate, paperSlug, editionNumber) {
  const suffixMatch = /_([a-z0-9]+)$/i.exec(String(articleId || '').trim());
  if (suffixMatch && /^\d{4}-\d{2}-\d{2}$/.test(String(paperDate || ''))) {
    return `${paperDate}-${paperSlug}-${Number(editionNumber || 1)}-${suffixMatch[1].toLowerCase()}`;
  }
  const clean = String(articleId || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'item';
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

export function sqlQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

function checkedDate(name, value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} 必须是有效日期 YYYY-MM-DD`);
  }
  return value;
}

export function resolvePublicDateWindow(options = {}) {
  if (options.local && options.remote) throw new Error('--local 与 --remote 不能同时使用');
  if (options.allowFuture && options.local !== true) throw new Error('--allow-future 仅限 --local');
  const since = checkedDate('since', options.since ?? process.env.PUBLIC_SINCE_DATE ?? '1926-11-29');
  const flag = String(process.env.PUBLIC_UNTIL_TODAY_100 ?? 'true').trim().toLowerCase();
  const ceiling = ['0', 'false', 'no', 'off'].includes(flag) ? '9999-12-31' : getHundredYearsAgoDate().isoDate;
  const until = checkedDate('until', options.until ?? ceiling);
  if (since > until) throw new Error('since 不能晚于 until');
  if (until > ceiling && !options.allowFuture) throw new Error(`until 超过公开上限 ${ceiling}`);
  return { since, until };
}

const MAX_PRUNE_ROWS = 10_000;
const MAX_DAY_ROWS = 50_000;
const SYNC_TABLES = ['articles_fts', 'article_entities', 'articles', 'pages'];

// 在目标库同一批 SQL 内检查四表总行数，离线导出的 SQL 也受保护。
// SQLite 的 RAISE 仅限触发器，CASE 惰性求值，仅超限时以整数溢出中止批次。
function guardedDeletes(predicate, maxRows) {
  const counts = SYNC_TABLES.map((table) => `(SELECT COUNT(*) FROM ${table} WHERE ${predicate})`);
  return [
    `SELECT CASE WHEN ${counts.join(' + ')} > ${maxRows} THEN abs(-9223372036854775808) END;`,
    ...SYNC_TABLES.map((table) => `DELETE FROM ${table} WHERE ${predicate};`),
  ];
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function buildViewUrl(paperDate, paperName, edition, mediaUrlPrefix = '/media') {
  const prefix = String(mediaUrlPrefix || '/media').replace(/\/+$/, '');
  const filename = `${paperDate}_${paperName}_${edition}.webp`;
  return `${prefix}/view/${encodeURIComponent(filename)}`;
}

function flattenEntitiesForFts(entitiesJson) {
  const obj = safeJsonParse(entitiesJson, {});
  const list = [];
  for (const key of ['persons', 'orgs', 'locations']) {
    if (Array.isArray(obj?.[key])) {
      for (const name of obj[key]) {
        const s = String(name || '').trim();
        if (s) list.push(s);
      }
    }
  }
  return list.join(' ');
}

/**
 * 从本地 archive.sqlite 生成公网窗口内的幂等 D1 同步 SQL 批次（按天拆分，避免单批过大）。
 */
export async function generateD1SyncSqlBatches(options = {}) {
  const dbPath = getArchiveDbPath(options.dbPath);
  const { since, until } = resolvePublicDateWindow(options);
  const mediaUrlPrefix = options.mediaUrlPrefix || process.env.PUBLIC_MEDIA_BASE_URL || '/media';
  const outDir = path.resolve(process.cwd(), options.sqlDir || './tmp/d1-sync');

  await fs.rm(outDir, { recursive: true, force: true });
  await ensureDir(outDir);

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const dateRows = db
      .prepare(
        `SELECT DISTINCT paper_date
         FROM articles
         WHERE paper_date >= ? AND paper_date <= ?
         ORDER BY paper_date ASC`
      )
      .all(since, until);

    const publicDates = dateRows.map((r) => r.paper_date);
    const batchFiles = [];

    if (options.prune === true) {
      if (!publicDates.length) throw new Error('窗口内没有本地文章，拒绝 --prune');
      const outside = `paper_date < ${sqlQuote(since)} OR paper_date > ${sqlQuote(until)}`;
      const cleanupPath = path.join(outDir, '000_window_cleanup.sql');
      await fs.writeFile(cleanupPath, guardedDeletes(outside, MAX_PRUNE_ROWS).join('\n') + '\n', 'utf-8');
      batchFiles.push({ file: cleanupPath, date: null, pages: 0, articles: 0 });
    }

    const selectPages = db.prepare(
      `SELECT page_key, paper_date, paper_name, edition, edition_number,
              image_width, image_height, article_count, cataloged_at
       FROM pages
       WHERE paper_date = ?
       ORDER BY paper_name, edition_number`
    );
    const selectArticles = db.prepare(
      `SELECT article_id, page_key, paper_date, paper_name, edition, edition_number,
              event_date, event_date_precision, dateline_city, article_type, category,
              title, summary, raw_text, char_count, bbox_1000_json, top_y,
              importance_hint, entities_json, keywords_json, prices_json, updated_at
       FROM articles
       WHERE paper_date = ?
       ORDER BY page_key, top_y, article_id`
    );
    const selectEntities = db.prepare(
      `SELECT article_id, entity_type, entity_name
       FROM article_entities
       WHERE article_id IN (SELECT article_id FROM articles WHERE paper_date = ?)`
    );

    let totalPages = 0;
    let totalArticles = 0;

    for (let i = 0; i < publicDates.length; i += 1) {
      const date = publicDates[i];
      const pages = selectPages.all(date);
      const articles = selectArticles.all(date);
      const entities = selectEntities.all(date);

      const stmts = guardedDeletes(`paper_date = ${sqlQuote(date)}`, MAX_DAY_ROWS);

      for (const p of pages) {
        const paperSlug = resolvePaperSlug(p.paper_name);
        const viewUrl = buildViewUrl(p.paper_date, p.paper_name, p.edition, mediaUrlPrefix);
        stmts.push(
          `INSERT OR REPLACE INTO pages (page_key, paper_date, paper_name, paper_slug, edition, edition_number, image_width, image_height, view_url, article_count, updated_at) VALUES (${[
            sqlQuote(p.page_key),
            sqlQuote(p.paper_date),
            sqlQuote(p.paper_name),
            sqlQuote(paperSlug),
            sqlQuote(p.edition),
            sqlQuote(Number(p.edition_number || 1)),
            sqlQuote(Number(p.image_width || 0)),
            sqlQuote(Number(p.image_height || 0)),
            sqlQuote(viewUrl),
            sqlQuote(Number(p.article_count || 0)),
            sqlQuote(p.cataloged_at || ''),
          ].join(', ')});`
        );
      }

      for (const a of articles) {
        const paperSlug = resolvePaperSlug(a.paper_name);
        const shortId = buildArticleShortId(a.article_id, a.paper_date, paperSlug, a.edition_number);
        stmts.push(
          `INSERT OR REPLACE INTO articles (article_id, short_id, page_key, paper_date, paper_name, paper_slug, edition, edition_number, event_date, event_date_precision, dateline_city, article_type, category, title, summary, raw_text, char_count, bbox_1000_json, top_y, importance_hint, entities_json, keywords_json, prices_json, updated_at) VALUES (${[
            sqlQuote(a.article_id),
            sqlQuote(shortId),
            sqlQuote(a.page_key),
            sqlQuote(a.paper_date),
            sqlQuote(a.paper_name),
            sqlQuote(paperSlug),
            sqlQuote(a.edition),
            sqlQuote(Number(a.edition_number || 1)),
            sqlQuote(a.event_date || null),
            sqlQuote(a.event_date_precision || 'unknown'),
            sqlQuote(a.dateline_city || null),
            sqlQuote(a.article_type || 'news'),
            sqlQuote(a.category || '时政'),
            sqlQuote(a.title || ''),
            sqlQuote(a.summary || ''),
            sqlQuote(a.raw_text || ''),
            sqlQuote(Number(a.char_count || 0)),
            sqlQuote(a.bbox_1000_json || null),
            sqlQuote(Number(a.top_y || 0)),
            sqlQuote(Number(a.importance_hint || 2)),
            sqlQuote(a.entities_json || '{}'),
            sqlQuote(a.keywords_json || '[]'),
            sqlQuote(a.prices_json || '[]'),
            sqlQuote(a.updated_at || ''),
          ].join(', ')});`
        );

        const titleFts = tokenizeForCjkFts(a.title, { includeUnigrams: true });
        const summaryFts = tokenizeForCjkFts(a.summary, { includeUnigrams: false });
        const rawTextFts = tokenizeForCjkFts(a.raw_text, { includeUnigrams: false });
        const entitiesFts = tokenizeForCjkFts(flattenEntitiesForFts(a.entities_json), {
          includeUnigrams: true,
        });

        stmts.push(
          `INSERT INTO articles_fts (article_id, paper_date, paper_name, category, article_type, title_fts, summary_fts, raw_text_fts, entities_fts) VALUES (${[
            sqlQuote(a.article_id),
            sqlQuote(a.paper_date),
            sqlQuote(a.paper_name),
            sqlQuote(a.category || '时政'),
            sqlQuote(a.article_type || 'news'),
            sqlQuote(titleFts),
            sqlQuote(summaryFts),
            sqlQuote(rawTextFts),
            sqlQuote(entitiesFts),
          ].join(', ')});`
        );
      }

      for (const e of entities) {
        stmts.push(
          `INSERT OR IGNORE INTO article_entities (article_id, paper_date, entity_type, entity_name) VALUES (${[
            sqlQuote(e.article_id),
            sqlQuote(date),
            sqlQuote(e.entity_type),
            sqlQuote(e.entity_name),
          ].join(', ')});`
        );
      }

      const batchPath = path.join(outDir, `${String(i + 1).padStart(3, '0')}_${date}.sql`);
      await fs.writeFile(batchPath, `${stmts.join('\n')}\n`, 'utf-8');
      batchFiles.push({
        file: batchPath,
        date,
        pages: pages.length,
        articles: articles.length,
      });
      totalPages += pages.length;
      totalArticles += articles.length;
    }

    return {
      dbPath,
      since,
      until,
      outDir,
      dates: publicDates,
      totalPages,
      totalArticles,
      batchFiles,
    };
  } finally {
    db.close();
  }
}

async function runWranglerD1Execute(dbName, filePath, { remote = false } = {}) {
  const wranglerBin = path.resolve(process.cwd(), 'node_modules/.bin/wrangler');
  const args = ['d1', 'execute', dbName, remote ? '--remote' : '--local', '--file', filePath, '--yes'];
  const { stdout, stderr } = await execFileWithRetry(wranglerBin, args, {
    cwd: process.cwd(),
    maxBuffer: 20 * 1024 * 1024,
    label: `wrangler d1 execute (${path.basename(filePath)})`,
  });
  return { stdout, stderr };
}

export async function syncArchiveToD1(options = {}) {
  const dbName = options.d1Name || process.env.CLOUDFLARE_D1_NAME || 'bainian-archive';
  const remote = Boolean(options.remote);
  const dryRun = Boolean(options.dryRun);
  const schemaPath = path.resolve(process.cwd(), 'migrations/0001_archive_schema.sql');

  const plan = await generateD1SyncSqlBatches(options);
  logger.info(
    `D1 同步计划：窗口 ${plan.since} ~ ${plan.until}，共 ${plan.dates.length} 天、${plan.totalPages} 个版面、${plan.totalArticles} 条文章（${remote ? 'remote' : 'local'}）`
  );

  if (dryRun) {
    logger.info(`--dry-run 模式：SQL 批次已生成至 ${plan.outDir}，未执行写入。`);
    return plan;
  }

  logger.info(`正在应用 D1 schema：${path.relative(process.cwd(), schemaPath)}`);
  await runWranglerD1Execute(dbName, schemaPath, { remote });

  for (const batch of plan.batchFiles) {
    const label = batch.date ? `${batch.date} (${batch.pages} 版 / ${batch.articles} 条)` : '窗口清理';
    logger.info(`正在同步 D1 批次：${label}`);
    try {
      await runWranglerD1Execute(dbName, batch.file, { remote });
    } catch (err) {
      if (/integer overflow/i.test([err.message, err.stdout, err.stderr].join(' '))) {
        const limit = batch.date ? MAX_DAY_ROWS : MAX_PRUNE_ROWS;
        throw new Error(`${label} 已中止，请核对四表待删除总行数是否超过 ${limit} 行`, { cause: err });
      }
      throw err;
    }
  }

  logger.info(`D1 同步完成：${dbName}（${remote ? 'remote' : 'local'}），总计 ${plan.totalArticles} 条公开档案。`);
  return plan;
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: 'string' },
      since: { type: 'string' },
      until: { type: 'string' },
      'd1-name': { type: 'string' },
      prune: { type: 'boolean', default: false },
      'allow-future': { type: 'boolean', default: false },
      remote: { type: 'boolean', default: false },
      local: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  await syncArchiveToD1({
    dbPath: values.db,
    since: values.since,
    until: values.until,
    d1Name: values['d1-name'],
    remote: values.remote,
    local: values.local,
    prune: values.prune,
    allowFuture: values['allow-future'],
    dryRun: Boolean(values['dry-run']),
  });
}

if (isDirectRun(import.meta.url)) {
  main().catch((err) => {
    logger.error('D1 同步失败：', err);
    process.exitCode = 1;
  });
}
