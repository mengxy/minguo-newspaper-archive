import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { tokenizeForCjkFts } from '../archive-db.js';
import worker from './worker.js';

/**
 * 用 Node 内置 sqlite 内存库模拟 Cloudflare D1 binding。
 */
async function createMockD1() {
  const db = new DatabaseSync(':memory:');
  const schema = await fs.readFile(path.resolve(process.cwd(), 'migrations/0001_archive_schema.sql'), 'utf-8');
  db.exec(schema);

  db.prepare(
    `INSERT INTO pages (page_key, paper_date, paper_name, paper_slug, edition, edition_number, image_width, image_height, view_url, article_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    '1926-12-18::大公报::第2版',
    '1926-12-18',
    '大公报',
    'dagongbao',
    '第2版',
    2,
    1480,
    2188,
    '/media/view/1926-12-18_%E5%A4%A7%E5%85%AC%E6%8A%A5_%E7%AC%AC2%E7%89%88.webp',
    2,
    '2026-12-18T00:00:00Z'
  );

  const sampleArticles = [
    {
      article_id: 'art_test_001',
      short_id: '1926-12-18-dagongbao-2-a001',
      title: '奉军备战河南 欲与冯军求痛快解决',
      summary: '奉直各军集结正定、石家庄、保定、大名一带，若冯军进抵郑州，奉军即可与其主力接触。',
      raw_text: '奉\n軍\n意\n氣\n甚\n盛\n準備在豫求一痛快解決',
      category: '军事',
      article_type: 'news',
      bbox: '[617,37,949,303]',
      top_y: 37,
      importance: 5,
      entities: JSON.stringify({ persons: ['张作霖', '吴佩孚'], orgs: ['奉军'], locations: ['郑州', '北京'] }),
      prices: '[]',
    },
    {
      article_id: 'art_test_002',
      short_id: '1926-12-18-dagongbao-2-a002',
      title: '新华商业储蓄银行京津分行广告',
      summary: '新华商业储蓄银行设总办事处北京廊房头条，办理储蓄与货币兑换业务。',
      raw_text: '新華商業儲蓄銀行\n總辦事處\n北京廊房頭條',
      category: '金融商业',
      article_type: 'ad',
      bbox: '[100,400,450,700]',
      top_y: 400,
      importance: 2,
      entities: JSON.stringify({ persons: [], orgs: ['新华商业储蓄银行'], locations: ['北京', '天津'] }),
      prices: JSON.stringify([{ item: '定期存款', price: '年息八厘' }]),
    },
  ];

  for (const a of sampleArticles) {
    db.prepare(
      `INSERT INTO articles (article_id, short_id, page_key, paper_date, paper_name, paper_slug, edition, edition_number, event_date, event_date_precision, dateline_city, article_type, category, title, summary, raw_text, char_count, bbox_1000_json, top_y, importance_hint, entities_json, keywords_json, prices_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      a.article_id,
      a.short_id,
      '1926-12-18::大公报::第2版',
      '1926-12-18',
      '大公报',
      'dagongbao',
      '第2版',
      2,
      '1926-12-18',
      'exact',
      '北京',
      a.article_type,
      a.category,
      a.title,
      a.summary,
      a.raw_text,
      a.raw_text.length,
      a.bbox,
      a.top_y,
      a.importance,
      a.entities,
      '[]',
      a.prices,
      '2026-12-18T00:00:00Z'
    );

    db.prepare(
      `INSERT INTO articles_fts (article_id, paper_date, paper_name, category, article_type, title_fts, summary_fts, raw_text_fts, entities_fts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      a.article_id,
      '1926-12-18',
      '大公报',
      a.category,
      a.article_type,
      tokenizeForCjkFts(a.title, { includeUnigrams: true }),
      tokenizeForCjkFts(a.summary, { includeUnigrams: false }),
      tokenizeForCjkFts(a.raw_text, { includeUnigrams: false }),
      tokenizeForCjkFts('张作霖 吴佩孚 奉军 郑州 北京 新华商业储蓄银行', { includeUnigrams: true })
    );
  }

  db.prepare(`INSERT INTO article_entities (article_id, paper_date, entity_type, entity_name) VALUES (?, ?, ?, ?)`).run(
    'art_test_001',
    '1926-12-18',
    'person',
    '张作霖'
  );

  return {
    prepare(sql) {
      let args = [];
      const stmt = db.prepare(sql);
      return {
        bind(...params) {
          args = params;
          return this;
        },
        async first() {
          return stmt.get(...args) || null;
        },
        async all() {
          return { results: stmt.all(...args) };
        },
      };
    },
  };
}

function createEnv(d1) {
  return {
    ARCHIVE_DB: d1,
    ASSETS: {
      async fetch() {
        return new Response('STATIC_FALLBACK', { status: 200 });
      },
    },
  };
}

describe('Cloudflare Worker archive SSR & SEO routes', () => {
  it('renders /article/<short_id>/<title_slug>/ with NewsArticle JSON-LD, expanded joined OCR and 301 canonicalization', async () => {
    const env = createEnv(await createMockD1());

    const redir = await worker.fetch(new Request('https://bainian.today/article/art_test_001/'), env);
    assert.equal(redir.status, 301);
    const canonicalLoc = redir.headers.get('location');
    assert.match(canonicalLoc, /^https:\/\/bainian\.today\/article\/1926-12-18-dagongbao-2-a001\/.+\/$/);

    const res = await worker.fetch(new Request(canonicalLoc), env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /"@type":"NewsArticle"/);
    assert.match(html, /"@type":"BreadcrumbList"/);
    assert.match(html, /奉军备战河南/);
    assert.match(html, /<details class="ocr-box" open>/);
    assert.match(html, /奉軍意氣甚盛準備在豫求一痛快解決/);
    assert.match(html, /\/day\/1926-12-18\/dagongbao\/2\/#a-art_test_001/);
  });

  it('renders /day/<date>/<paper>/<edition>/ with interactive bbox SVG and semantic article links', async () => {
    const env = createEnv(await createMockD1());
    const res = await worker.fetch(new Request('https://bainian.today/day/1926-12-18/dagongbao/2/'), env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /class="bbox-rect" data-id="art_test_001"/);
    assert.match(html, /href="\/article\/1926-12-18-dagongbao-2-a001\//);
    assert.match(html, /href="\/article\/1926-12-18-dagongbao-2-a002\//);
  });

  it('supports Chinese FTS5 search at /search and blocks non-catalog /api/* paths', async () => {
    const env = createEnv(await createMockD1());
    const res = await worker.fetch(new Request('https://bainian.today/search?q=%E5%A5%89%E5%86%9B'), env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /奉军备战河南/);
    assert.match(html, /noindex, follow/);

    const apiOk = await worker.fetch(new Request('https://bainian.today/api/catalog/day/1926-12-18'), env);
    assert.equal(apiOk.status, 200);
    const json = await apiOk.json();
    assert.equal(json.articles.length, 2);

    const apiBlocked = await worker.fetch(new Request('https://bainian.today/api/internal/secret'), env);
    assert.equal(apiBlocked.status, 404);
  });

  it('serves dynamic sitemap index focused on core and semantic article URLs', async () => {
    const env = createEnv(await createMockD1());

    const idxRes = await worker.fetch(new Request('https://bainian.today/sitemap.xml'), env);
    assert.equal(idxRes.status, 200);
    const idxXml = await idxRes.text();
    assert.match(idxXml, /<sitemapindex/);
    assert.match(idxXml, /sitemap-core\.xml/);
    assert.doesNotMatch(idxXml, /sitemap-pages\.xml/);
    assert.match(idxXml, /sitemap-articles-1\.xml/);

    const artRes = await worker.fetch(new Request('https://bainian.today/sitemap-articles-1.xml'), env);
    assert.equal(artRes.status, 200);
    const artXml = await artRes.text();
    assert.match(artXml, /https:\/\/bainian\.today\/article\/1926-12-18-dagongbao-2-a001\//);
    assert.match(artXml, /https:\/\/bainian\.today\/article\/1926-12-18-dagongbao-2-a002\//);
  });
});
