-- Cloudflare D1 schema for public structured newspaper archive (bainian.today)
-- Synced idempotently from local output/archive.sqlite via src/public-site/d1-sync.js

CREATE TABLE IF NOT EXISTS pages (
  page_key TEXT PRIMARY KEY,
  paper_date TEXT NOT NULL,
  paper_name TEXT NOT NULL,
  paper_slug TEXT NOT NULL,
  edition TEXT NOT NULL,
  edition_number INTEGER NOT NULL DEFAULT 1,
  image_width INTEGER NOT NULL DEFAULT 0,
  image_height INTEGER NOT NULL DEFAULT 0,
  view_url TEXT NOT NULL,
  article_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_pages_date_slug
  ON pages(paper_date, paper_slug, edition_number);

CREATE TABLE IF NOT EXISTS articles (
  article_id TEXT PRIMARY KEY,
  short_id TEXT NOT NULL,
  page_key TEXT NOT NULL,
  paper_date TEXT NOT NULL,
  paper_name TEXT NOT NULL,
  paper_slug TEXT NOT NULL,
  edition TEXT NOT NULL,
  edition_number INTEGER NOT NULL DEFAULT 1,
  event_date TEXT,
  event_date_precision TEXT,
  dateline_city TEXT,
  article_type TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  raw_text TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  bbox_1000_json TEXT,
  top_y REAL NOT NULL DEFAULT 0,
  importance_hint INTEGER NOT NULL DEFAULT 2,
  entities_json TEXT,
  keywords_json TEXT,
  prices_json TEXT,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_articles_page
  ON articles(page_key, top_y, article_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_short_id
  ON articles(short_id);

CREATE INDEX IF NOT EXISTS idx_articles_date_imp
  ON articles(paper_date, importance_hint DESC, top_y, article_id);

CREATE INDEX IF NOT EXISTS idx_articles_date_cat
  ON articles(paper_date, category);

CREATE INDEX IF NOT EXISTS idx_articles_date_type
  ON articles(paper_date, article_type);

CREATE TABLE IF NOT EXISTS article_entities (
  article_id TEXT NOT NULL,
  paper_date TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  PRIMARY KEY (article_id, entity_type, entity_name)
);

CREATE INDEX IF NOT EXISTS idx_article_entities_name
  ON article_entities(entity_name, paper_date DESC);

CREATE INDEX IF NOT EXISTS idx_article_entities_date
  ON article_entities(paper_date);

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  article_id UNINDEXED,
  paper_date UNINDEXED,
  paper_name UNINDEXED,
  category UNINDEXED,
  article_type UNINDEXED,
  title_fts,
  summary_fts,
  raw_text_fts,
  entities_fts,
  tokenize='unicode61'
);
