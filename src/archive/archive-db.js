import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDir, logger } from '../shared/utils.js';
import { normalizeEntityList, normalizeEntityName, toSimplifiedZh } from '../shared/zh-normalize.js';

export const ARCHIVE_SCHEMA_VERSION = 'articles-v1';

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const ALNUM_RUN_RE = /[a-z0-9]+/gi;

let cachedDb = null;
let cachedDbPath = '';

export function getArchiveOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

export function getArticlesRootDir() {
  return path.join(getArchiveOutputDir(), 'articles');
}

export function getArchiveDbPath(customPath = '') {
  const configured = String(customPath || process.env.ARCHIVE_DB_PATH || '').trim();
  if (configured) return path.resolve(process.cwd(), configured);
  return path.join(getArchiveOutputDir(), 'archive.sqlite');
}

export function sanitizePageSegment(raw) {
  return (
    String(raw || 'unknown')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'unknown'
  );
}

export function makePageKey(paperDate, paperName, edition) {
  return `${String(paperDate || '').trim()}::${String(paperName || '').trim()}::${String(edition || '第1版').trim() || '第1版'}`;
}

export function getPageArticlesJsonPath(paperDate, paperName, edition) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(paperDate || '')) ? paperDate : 'misc';
  const paper = sanitizePageSegment(paperName);
  const ed = sanitizePageSegment(edition || '第1版');
  return path.join(getArticlesRootDir(), safeDate, `${paper}_${ed}.json`);
}

/**
 * 面向 SQLite FTS5 的轻量中文 bigram + 英文数字分词器。
 * 解决 SQLite 默认 unicode61 不分中文、trigram 无法匹配 2 字人名/地名的问题。
 */
export function tokenizeForCjkFts(text, { includeUnigrams = false } = {}) {
  const input = toSimplifiedZh(String(text || '').trim());
  if (!input) return '';

  const tokens = [];
  for (const m of input.matchAll(CJK_RUN_RE)) {
    const run = m[0];
    if (run.length === 1) {
      tokens.push(run);
    } else {
      if (includeUnigrams) {
        for (let i = 0; i < run.length; i += 1) {
          tokens.push(run[i]);
        }
      }
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }
  for (const m of input.matchAll(ALNUM_RUN_RE)) {
    tokens.push(m[0].toLowerCase());
  }
  return tokens.join(' ');
}

export function buildCjkFtsQuery(rawQuery) {
  const parts = String(rawQuery || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '';

  const clauses = [];
  for (const part of parts) {
    const subTokens = tokenizeForCjkFts(part, { includeUnigrams: false })
      .split(/\s+/)
      .filter(Boolean);
    for (const tok of subTokens) {
      const escaped = tok.replace(/"/g, '');
      if (escaped) clauses.push(`"${escaped}"`);
    }
  }
  if (clauses.length === 0) return '';
  return [...new Set(clauses)].join(' AND ');
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function hydrateArticleRow(row) {
  if (!row) return null;
  return {
    article_id: row.article_id,
    page_key: row.page_key,
    paper_date: row.paper_date,
    paper_name: row.paper_name,
    edition: row.edition,
    edition_number: row.edition_number,
    event_date: row.event_date || null,
    event_date_precision: row.event_date_precision || 'unknown',
    lag_days: row.lag_days == null ? null : Number(row.lag_days),
    date_evidence: row.date_evidence || '',
    dateline_city: row.dateline_city || '',
    article_type: row.article_type || 'news',
    category: row.category || '社会民生',
    title: row.title || '',
    summary: row.summary || '',
    raw_text: row.raw_text || '',
    char_count: Number(row.char_count) || 0,
    block_ids: safeJsonParse(row.block_ids_json, []),
    bbox_1000: safeJsonParse(row.bbox_1000_json, null),
    block_count: Number(row.block_count) || 0,
    area_ratio: row.area_ratio == null ? null : Number(row.area_ratio),
    top_y: row.top_y == null ? null : Number(row.top_y),
    title_height_ratio: row.title_height_ratio == null ? null : Number(row.title_height_ratio),
    entities: safeJsonParse(row.entities_json, { persons: [], orgs: [], locations: [] }),
    keywords: safeJsonParse(row.keywords_json, []),
    prices: safeJsonParse(row.prices_json, []),
    importance_hint: Number(row.importance_hint) || 3,
    schema_version: row.schema_version || ARCHIVE_SCHEMA_VERSION,
    updated_at: row.updated_at || '',
  };
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS pages (
      page_key TEXT PRIMARY KEY,
      paper_date TEXT NOT NULL,
      paper_name TEXT NOT NULL,
      edition TEXT NOT NULL,
      edition_number INTEGER,
      image_path TEXT,
      layout_path TEXT,
      articles_json_path TEXT,
      image_width INTEGER,
      image_height INTEGER,
      blocks_count INTEGER DEFAULT 0,
      raw_char_count INTEGER DEFAULT 0,
      article_count INTEGER DEFAULT 0,
      ocr_model TEXT,
      catalog_model TEXT,
      schema_version TEXT NOT NULL,
      cataloged_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS articles (
      article_id TEXT PRIMARY KEY,
      page_key TEXT NOT NULL REFERENCES pages(page_key) ON DELETE CASCADE,
      paper_date TEXT NOT NULL,
      paper_name TEXT NOT NULL,
      edition TEXT NOT NULL,
      edition_number INTEGER,
      event_date TEXT,
      event_date_precision TEXT NOT NULL DEFAULT 'unknown',
      lag_days INTEGER,
      date_evidence TEXT DEFAULT '',
      dateline_city TEXT DEFAULT '',
      article_type TEXT NOT NULL DEFAULT 'news',
      category TEXT NOT NULL DEFAULT '社会民生',
      title TEXT NOT NULL,
      summary TEXT DEFAULT '',
      raw_text TEXT NOT NULL,
      char_count INTEGER NOT NULL DEFAULT 0,
      block_ids_json TEXT NOT NULL DEFAULT '[]',
      bbox_1000_json TEXT,
      block_count INTEGER NOT NULL DEFAULT 0,
      area_ratio REAL,
      top_y INTEGER,
      title_height_ratio REAL,
      entities_json TEXT NOT NULL DEFAULT '{"persons":[],"orgs":[],"locations":[]}',
      keywords_json TEXT NOT NULL DEFAULT '[]',
      prices_json TEXT NOT NULL DEFAULT '[]',
      importance_hint INTEGER NOT NULL DEFAULT 3,
      schema_version TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS article_entities (
      article_id TEXT NOT NULL REFERENCES articles(article_id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      entity_name TEXT NOT NULL,
      PRIMARY KEY (article_id, entity_type, entity_name)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
      article_id UNINDEXED,
      title_tokens,
      body_tokens,
      entity_tokens,
      tokenize = 'unicode61 remove_diacritics 0'
    );

    CREATE TABLE IF NOT EXISTS article_clusters (
      run_id TEXT NOT NULL,
      article_id TEXT NOT NULL REFERENCES articles(article_id) ON DELETE CASCADE,
      cluster_id TEXT NOT NULL,
      cluster_label TEXT DEFAULT '',
      score REAL,
      metadata_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL,
      PRIMARY KEY (run_id, article_id)
    );

    CREATE INDEX IF NOT EXISTS idx_pages_date ON pages(paper_date, paper_name, edition_number);
    CREATE INDEX IF NOT EXISTS idx_articles_event_date ON articles(event_date, article_type, importance_hint DESC);
    CREATE INDEX IF NOT EXISTS idx_articles_paper_date ON articles(paper_date, paper_name, edition_number);
    CREATE INDEX IF NOT EXISTS idx_articles_type_cat ON articles(article_type, category, paper_date);
    CREATE INDEX IF NOT EXISTS idx_articles_lag ON articles(lag_days, paper_date);
    CREATE INDEX IF NOT EXISTS idx_entities_lookup ON article_entities(entity_type, entity_name, article_id);
  `);
}

export function openArchiveDb(customPath = '') {
  const dbPath = getArchiveDbPath(customPath);
  if (cachedDb && cachedDbPath === dbPath) {
    return cachedDb;
  }
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
    cachedDb = null;
    cachedDbPath = '';
  }
  fsSync.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  initSchema(db);
  cachedDb = db;
  cachedDbPath = dbPath;
  return db;
}

export function closeArchiveDb() {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
    cachedDb = null;
    cachedDbPath = '';
  }
}

/**
 * 将单版结构化编目结果幂等写入 SQLite（同 page_key 事务内先清旧后插新）。
 */
export function upsertPageCatalog(pageCatalog, options = {}) {
  const db = openArchiveDb(options.dbPath);
  const pageKey =
    pageCatalog.page_key ||
    makePageKey(pageCatalog.paper_date, pageCatalog.paper_name, pageCatalog.edition);
  const articles = Array.isArray(pageCatalog.articles) ? pageCatalog.articles : [];
  const nowIso = pageCatalog.cataloged_at || new Date().toISOString();

  const selectOldIds = db.prepare('SELECT article_id FROM articles WHERE page_key = ?');
  const deleteFtsById = db.prepare('DELETE FROM articles_fts WHERE article_id = ?');
  const deleteArticlesByPage = db.prepare('DELETE FROM articles WHERE page_key = ?');
  const upsertPageStmt = db.prepare(`
    INSERT INTO pages (
      page_key, paper_date, paper_name, edition, edition_number,
      image_path, layout_path, articles_json_path,
      image_width, image_height, blocks_count, raw_char_count, article_count,
      ocr_model, catalog_model, schema_version, cataloged_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(page_key) DO UPDATE SET
      paper_date = excluded.paper_date,
      paper_name = excluded.paper_name,
      edition = excluded.edition,
      edition_number = excluded.edition_number,
      image_path = excluded.image_path,
      layout_path = excluded.layout_path,
      articles_json_path = excluded.articles_json_path,
      image_width = excluded.image_width,
      image_height = excluded.image_height,
      blocks_count = excluded.blocks_count,
      raw_char_count = excluded.raw_char_count,
      article_count = excluded.article_count,
      ocr_model = excluded.ocr_model,
      catalog_model = excluded.catalog_model,
      schema_version = excluded.schema_version,
      cataloged_at = excluded.cataloged_at
  `);

  const insertArticleStmt = db.prepare(`
    INSERT INTO articles (
      article_id, page_key, paper_date, paper_name, edition, edition_number,
      event_date, event_date_precision, lag_days, date_evidence, dateline_city,
      article_type, category, title, summary, raw_text, char_count,
      block_ids_json, bbox_1000_json, block_count, area_ratio, top_y, title_height_ratio,
      entities_json, keywords_json, prices_json, importance_hint, schema_version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertEntityStmt = db.prepare(`
    INSERT OR IGNORE INTO article_entities (article_id, entity_type, entity_name)
    VALUES (?, ?, ?)
  `);

  const insertFtsStmt = db.prepare(`
    INSERT INTO articles_fts (article_id, title_tokens, body_tokens, entity_tokens)
    VALUES (?, ?, ?, ?)
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    const oldRows = selectOldIds.all(pageKey);
    for (const r of oldRows) {
      deleteFtsById.run(r.article_id);
    }
    deleteArticlesByPage.run(pageKey);

    upsertPageStmt.run(
      pageKey,
      pageCatalog.paper_date,
      pageCatalog.paper_name,
      pageCatalog.edition || '第1版',
      pageCatalog.edition_number == null ? null : Number(pageCatalog.edition_number),
      pageCatalog.image_path || null,
      pageCatalog.layout_path || null,
      pageCatalog.articles_json_path || null,
      pageCatalog.image_width == null ? null : Number(pageCatalog.image_width),
      pageCatalog.image_height == null ? null : Number(pageCatalog.image_height),
      Number(pageCatalog.blocks_count) || 0,
      Number(pageCatalog.raw_char_count) || 0,
      articles.length,
      pageCatalog.ocr_model || null,
      pageCatalog.catalog_model || null,
      pageCatalog.schema_version || ARCHIVE_SCHEMA_VERSION,
      nowIso
    );

    for (const art of articles) {
      const entities = art.entities || { persons: [], orgs: [], locations: [] };
      const persons = normalizeEntityList(entities.persons, 12);
      const orgs = normalizeEntityList(entities.orgs, 12);
      const locations = normalizeEntityList(entities.locations, 12);
      const keywords = normalizeEntityList(art.keywords, 12);
      const datelineCity = normalizeEntityName(art.dateline_city || '');
      const prices = Array.isArray(art.prices) ? art.prices : [];
      const blockIds = Array.isArray(art.block_ids) ? art.block_ids : [];

      insertArticleStmt.run(
        art.article_id,
        pageKey,
        art.paper_date || pageCatalog.paper_date,
        art.paper_name || pageCatalog.paper_name,
        art.edition || pageCatalog.edition || '第1版',
        art.edition_number == null ? (pageCatalog.edition_number ?? null) : Number(art.edition_number),
        art.event_date || null,
        art.event_date_precision || 'unknown',
        art.lag_days == null ? null : Number(art.lag_days),
        art.date_evidence || '',
        datelineCity,
        art.article_type || 'news',
        art.category || '社会民生',
        art.title || '',
        art.summary || '',
        art.raw_text || '',
        Number(art.char_count) || String(art.raw_text || '').length,
        JSON.stringify(blockIds),
        art.bbox_1000 ? JSON.stringify(art.bbox_1000) : null,
        Number(art.block_count) || blockIds.length,
        art.area_ratio == null ? null : Number(art.area_ratio),
        art.top_y == null ? null : Number(art.top_y),
        art.title_height_ratio == null ? null : Number(art.title_height_ratio),
        JSON.stringify({ persons, orgs, locations }),
        JSON.stringify(keywords),
        JSON.stringify(prices),
        Number(art.importance_hint) || 3,
        art.schema_version || pageCatalog.schema_version || ARCHIVE_SCHEMA_VERSION,
        art.updated_at || nowIso
      );

      for (const name of persons) {
        if (name) insertEntityStmt.run(art.article_id, 'person', name);
      }
      for (const name of orgs) {
        if (name) insertEntityStmt.run(art.article_id, 'org', name);
      }
      for (const name of locations) {
        if (name) insertEntityStmt.run(art.article_id, 'location', name);
      }

      const entityText = [...persons, ...orgs, ...locations, ...keywords, datelineCity]
        .filter(Boolean)
        .join(' ');
      insertFtsStmt.run(
        art.article_id,
        tokenizeForCjkFts(art.title || '', { includeUnigrams: true }),
        tokenizeForCjkFts(`${art.summary || ''} ${art.raw_text || ''}`),
        tokenizeForCjkFts(entityText, { includeUnigrams: true })
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { page_key: pageKey, article_count: articles.length };
}

/**
 * 扫描 output/articles/ 下的所有单版 JSON 源真相文件，一键重建完整 SQLite 索引。
 */
export async function rebuildArchiveDbFromJson(options = {}) {
  const dbPath = getArchiveDbPath(options.dbPath);
  const articlesRoot = getArticlesRootDir();

  closeArchiveDb();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    try {
      await fs.rm(p, { force: true });
    } catch {
      // ignore
    }
  }

  await ensureDir(path.dirname(dbPath));
  openArchiveDb(dbPath);

  let dateDirs = [];
  try {
    dateDirs = (await fs.readdir(articlesRoot, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return { dbPath, pagesIndexed: 0, articlesIndexed: 0 };
  }

  let pagesIndexed = 0;
  let articlesIndexed = 0;
  for (const dateDir of dateDirs) {
    const fullDir = path.join(articlesRoot, dateDir);
    const files = (await fs.readdir(fullDir))
      .filter((f) => f.endsWith('.json'))
      .sort();
    for (const file of files) {
      const filePath = path.join(fullDir, file);
      try {
        const raw = await fs.readFile(filePath, 'utf-8');
        const catalog = JSON.parse(raw);
        if (!catalog?.paper_date || !catalog?.paper_name) continue;
        catalog.articles_json_path = filePath;
        const res = upsertPageCatalog(catalog, { dbPath });
        pagesIndexed += 1;
        articlesIndexed += res.article_count;
      } catch (err) {
        logger.warn(`[ArchiveDB 重建] 跳过损坏文件 ${filePath}: ${err.message}`);
      }
    }
  }

  return { dbPath, pagesIndexed, articlesIndexed };
}

export function listCatalogedPages(paperDate = '', options = {}) {
  const db = openArchiveDb(options.dbPath);
  if (paperDate) {
    return db
      .prepare('SELECT * FROM pages WHERE paper_date = ? ORDER BY paper_name, edition_number')
      .all(paperDate);
  }
  return db
    .prepare('SELECT * FROM pages ORDER BY paper_date, paper_name, edition_number')
    .all();
}

/**
 * 查所有真实发生日期 = targetDate 的跨日报道（支持覆盖任意已入库的后续见报日 T ~ T+maxLagDays）。
 */
export function queryArticlesByEventDate(targetDate, options = {}) {
  const db = openArchiveDb(options.dbPath);
  const maxLagDays = Math.max(0, Number(options.maxLagDays ?? 14));
  const includePublished = Boolean(options.includePublished);
  const excludeTypes = Array.isArray(options.excludeTypes) ? options.excludeTypes : [];
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 120));

  const conditions = ['event_date = ?'];
  const params = [targetDate];

  if (!includePublished) {
    conditions.push("event_date_precision IN ('exact', 'inferred')");
  }
  conditions.push('(lag_days IS NULL OR (lag_days >= 0 AND lag_days <= ?))');
  params.push(maxLagDays);

  if (excludeTypes.length > 0) {
    conditions.push(`article_type NOT IN (${excludeTypes.map(() => '?').join(', ')})`);
    params.push(...excludeTypes);
  }

  const sql = `
    SELECT * FROM articles
    WHERE ${conditions.join(' AND ')}
    ORDER BY importance_hint DESC, COALESCE(area_ratio, 0) DESC, char_count DESC
    LIMIT ?
  `;
  params.push(limit);
  return db.prepare(sql).all(...params).map(hydrateArticleRow);
}

/**
 * 查见报日 = paperDate 的刊登生效类条目（广告/物价/行情/启事/本埠民生）或未标明确发生日的补充条目。
 */
export function queryPublishedDayArticles(paperDate, options = {}) {
  const db = openArchiveDb(options.dbPath);
  const articleTypes = Array.isArray(options.articleTypes) ? options.articleTypes : null;
  const onlyUnattributedNews = Boolean(options.onlyUnattributedNews);
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 120));

  const conditions = ['paper_date = ?'];
  const params = [paperDate];

  if (articleTypes && articleTypes.length > 0) {
    conditions.push(`article_type IN (${articleTypes.map(() => '?').join(', ')})`);
    params.push(...articleTypes);
  }
  if (onlyUnattributedNews) {
    conditions.push("(event_date IS NULL OR event_date_precision IN ('published', 'unknown'))");
  }

  const sql = `
    SELECT * FROM articles
    WHERE ${conditions.join(' AND ')}
    ORDER BY importance_hint DESC, COALESCE(area_ratio, 0) DESC, char_count DESC
    LIMIT ?
  `;
  params.push(limit);
  return db.prepare(sql).all(...params).map(hydrateArticleRow);
}

/**
 * 中文 bigram FTS5 全文检索（支持按见报日/发生日区间、报刊、体裁、分类过滤）。
 */
export function searchArchiveArticles(query, options = {}) {
  const db = openArchiveDb(options.dbPath);
  const ftsQuery = buildCjkFtsQuery(query);
  if (!ftsQuery) return [];

  const conditions = ['articles_fts MATCH ?'];
  const params = [ftsQuery];

  if (options.paperDateFrom) {
    conditions.push('a.paper_date >= ?');
    params.push(options.paperDateFrom);
  }
  if (options.paperDateTo) {
    conditions.push('a.paper_date <= ?');
    params.push(options.paperDateTo);
  }
  if (options.eventDateFrom) {
    conditions.push('a.event_date >= ?');
    params.push(options.eventDateFrom);
  }
  if (options.eventDateTo) {
    conditions.push('a.event_date <= ?');
    params.push(options.eventDateTo);
  }
  if (options.paperName) {
    conditions.push('a.paper_name = ?');
    params.push(options.paperName);
  }
  if (options.articleType) {
    conditions.push('a.article_type = ?');
    params.push(options.articleType);
  }
  if (options.category) {
    conditions.push('a.category = ?');
    params.push(options.category);
  }

  const limit = Math.max(1, Math.min(200, Number(options.limit) || 30));
  params.push(limit);

  const sql = `
    SELECT a.*, bm25(articles_fts, 0.0, 3.0, 1.0, 2.0) AS rank_score
    FROM articles_fts
    JOIN articles a ON a.article_id = articles_fts.article_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY rank_score ASC, a.importance_hint DESC
    LIMIT ?
  `;
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => ({ ...hydrateArticleRow(row), rank_score: Number(row.rank_score) || 0 }));
}

/**
 * 统计概览（供核验质量、分析新闻特征与 CLI 速查）。
 */
export function getArchiveStats(options = {}) {
  const db = openArchiveDb(options.dbPath);
  const dateFilter = options.paperDate ? 'WHERE paper_date = ?' : '';
  const params = options.paperDate ? [options.paperDate] : [];

  const totalsParams = options.paperDate ? [options.paperDate, options.paperDate] : [];
  const totals = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM pages ${dateFilter}) AS total_pages,
        COUNT(*) AS total_articles,
        COALESCE(SUM(char_count), 0) AS total_chars,
        COUNT(DISTINCT paper_date) AS distinct_paper_dates,
        MIN(paper_date) AS min_paper_date,
        MAX(paper_date) AS max_paper_date,
        SUM(CASE WHEN event_date IS NOT NULL AND event_date_precision IN ('exact','inferred') THEN 1 ELSE 0 END) AS dated_events_count,
        ROUND(AVG(CASE WHEN lag_days IS NOT NULL AND event_date_precision IN ('exact','inferred') THEN lag_days END), 2) AS avg_lag_days
      FROM articles ${dateFilter}`
    )
    .get(...totalsParams);

  const byType = db
    .prepare(
      `SELECT article_type, COUNT(*) AS count, ROUND(AVG(char_count), 0) AS avg_chars
       FROM articles ${dateFilter}
       GROUP BY article_type
       ORDER BY count DESC`
    )
    .all(...params);

  const byCategory = db
    .prepare(
      `SELECT category, COUNT(*) AS count
       FROM articles ${dateFilter}
       GROUP BY category
       ORDER BY count DESC`
    )
    .all(...params);

  const byPaper = db
    .prepare(
      `SELECT paper_name, COUNT(*) AS count,
              ROUND(AVG(CASE WHEN lag_days IS NOT NULL AND event_date_precision IN ('exact','inferred') THEN lag_days END), 2) AS avg_lag_days
       FROM articles ${dateFilter}
       GROUP BY paper_name
       ORDER BY count DESC`
    )
    .all(...params);

  const lagDistribution = db
    .prepare(
      `SELECT lag_days, COUNT(*) AS count
       FROM articles
       ${dateFilter ? `${dateFilter} AND` : 'WHERE'} event_date_precision IN ('exact', 'inferred') AND lag_days IS NOT NULL
       GROUP BY lag_days
       ORDER BY lag_days ASC`
    )
    .all(...params);

  const topPersons = db
    .prepare(
      `SELECT e.entity_name AS name, COUNT(*) AS count
       FROM article_entities e
       JOIN articles a ON a.article_id = e.article_id
       ${dateFilter ? `WHERE a.paper_date = ? AND` : 'WHERE'} e.entity_type = 'person'
       GROUP BY e.entity_name
       ORDER BY count DESC
       LIMIT 15`
    )
    .all(...params);

  const topLocations = db
    .prepare(
      `SELECT e.entity_name AS name, COUNT(*) AS count
       FROM article_entities e
       JOIN articles a ON a.article_id = e.article_id
       ${dateFilter ? `WHERE a.paper_date = ? AND` : 'WHERE'} e.entity_type = 'location'
       GROUP BY e.entity_name
       ORDER BY count DESC
       LIMIT 15`
    )
    .all(...params);

  return {
    db_path: getArchiveDbPath(options.dbPath),
    totals,
    by_type: byType,
    by_category: byCategory,
    by_paper: byPaper,
    lag_distribution: lagDistribution,
    top_persons: topPersons,
    top_locations: topLocations,
  };
}
