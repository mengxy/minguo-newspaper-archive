import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeArchiveDb, searchArchiveArticles, upsertPageCatalog } from './archive-db.js';

test('SQLite BM25 ranks title above entity above body at equal token lengths', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'archive-rank-'));
  const options = { dbPath: path.join(dir, 'archive.sqlite') };
  t.after(() => {
    closeArchiveDb();
    rmSync(dir, { recursive: true, force: true });
  });
  upsertPageCatalog({
    paper_name: '申报',
    paper_date: '1926-11-29',
    articles: [
      { article_id: 'body', raw_text: 'bank' },
      { article_id: 'entity', entities: { orgs: ['bank'] } },
      { article_id: 'title', title: 'bank' },
    ],
  }, options);
  const rows = searchArchiveArticles('bank', options);
  assert.deepEqual(rows.map((r) => r.article_id), ['title', 'entity', 'body']);
  assert.ok(rows[0].rank_score < rows[1].rank_score && rows[1].rank_score < rows[2].rank_score);
});
