import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { closeArchiveDb, upsertPageCatalog } from '../../archive/archive-db.js';
import { generateD1SyncSqlBatches, resolvePublicDateWindow } from './d1-sync.js';

test('rejects invalid windows and permits future dates only with explicit local override', (t) => {
  const old = process.env.PUBLIC_UNTIL_TODAY_100;
  t.after(() => {
    if (old === undefined) delete process.env.PUBLIC_UNTIL_TODAY_100;
    else process.env.PUBLIC_UNTIL_TODAY_100 = old;
  });
  process.env.PUBLIC_UNTIL_TODAY_100 = 'true';
  const since = '1926-11-29';
  for (const bad of ['', '1926-2-01', '1926-02-29', '1926-13-01', '1926-11-31']) {
    assert.throws(() => resolvePublicDateWindow({ since: bad }), /YYYY-MM-DD/);
    assert.throws(() => resolvePublicDateWindow({ since, until: bad }), /YYYY-MM-DD/);
  }
  assert.throws(() => resolvePublicDateWindow({ since, until: '1926-11-28' }), /晚于/);
  const future = { since, until: '2999-01-01' };
  assert.throws(() => resolvePublicDateWindow({ ...future, remote: true }), /公开上限/);
  assert.throws(() => resolvePublicDateWindow({ ...future, local: true }), /公开上限/);
  for (const flags of [{}, { remote: true }, { remote: true, local: true }]) {
    assert.throws(() => resolvePublicDateWindow({ ...future, ...flags, allowFuture: true }), /--local/);
  }
  assert.deepEqual(resolvePublicDateWindow({ ...future, local: true, allowFuture: true }), future);
  process.env.PUBLIC_UNTIL_TODAY_100 = 'false';
  assert.deepEqual(resolvePublicDateWindow({ ...future, remote: true }), future);
});

test('partial replay preserves other dates, explicit prune checks target volume before deleting', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'archive-sync-'));
  const options = { dbPath: path.join(dir, 'archive.sqlite'), sqlDir: path.join(dir, 'sql') };
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    db.close();
    closeArchiveDb();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(readFileSync(new URL('../../../migrations/0001_archive_schema.sql', import.meta.url), 'utf8'));
  const since = '1926-11-29';
  const until = '1926-11-30';
  for (const date of [since, until]) {
    upsertPageCatalog({
      paper_name: '申报', paper_date: date,
      articles: [{ article_id: 'art_' + date, title: '银行', entities: { persons: ['孙传芳'] } }],
    }, options);
  }
  closeArchiveDb();
  const execute = (plan) => {
    for (const batch of plan.batchFiles) db.exec(readFileSync(batch.file, 'utf8'));
  };
  const check = (count) => {
    for (const table of ['articles_fts', 'articles', 'article_entities', 'pages']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, count, table);
    }
  };
  execute(await generateD1SyncSqlBatches({ ...options, since, until }));
  const single = { ...options, since, until: since };
  execute(await generateD1SyncSqlBatches(single));
  check(2);
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
           INSERT INTO article_entities SELECT 'extra', '1926-11-29', 'person', i FROM n`);
  const replay = await generateD1SyncSqlBatches(single);
  assert.throws(() => execute(replay), /integer overflow/);
  assert.equal(db.prepare('SELECT count(*) n FROM article_entities').get().n, 50002);
  db.exec("DELETE FROM article_entities WHERE article_id='extra'");
  check(2);
  const prune = await generateD1SyncSqlBatches({ ...single, prune: true });
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
           INSERT INTO article_entities SELECT 'extra', '1926-11-28', 'person', i FROM n`);
  assert.throws(() => execute(prune), /integer overflow/);
  assert.equal(db.prepare('SELECT count(*) n FROM article_entities').get().n, 10002);
  db.exec("DELETE FROM article_entities WHERE article_id='extra'");
  check(2);
  execute(prune);
  check(1);
  assert.equal(db.prepare('SELECT paper_date FROM articles').get().paper_date, since);
  await assert.rejects(generateD1SyncSqlBatches({
    ...options, since: '1926-11-27', until: '1926-11-28', prune: true,
  }), /拒绝/);
});
