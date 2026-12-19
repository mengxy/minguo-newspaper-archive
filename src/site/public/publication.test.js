import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { deployPublicDay } from '../../daily-job.js';
import { publicCalendar, publicWindow } from '../../shared/editorial/public-window.js';
import { validatePublicArchive } from './build.js';

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'publication-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('public dates use Beijing midnight, clamp leap day and recognize opt-outs', () => {
  const now = publicCalendar(Date.parse('2026-12-18T16:00:00Z'));
  assert.deepEqual(publicWindow({}, now), { since: '1926-11-29', until: '1926-12-19' });
  assert.equal(publicCalendar(Date.parse('2000-02-29T10:00:00Z')).isoDate, '1900-02-28');
  for (const flag of ['0', false, ' NO ', 'Off', 'false']) {
    assert.equal(publicWindow({ PUBLIC_UNTIL_TODAY_100: flag }, now).until, '9999-12-31');
  }
  assert.throws(() => publicWindow({ PUBLIC_SINCE_DATE: '1926-02-29' }), /YYYY-MM-DD/);
});

test('site checks rendered fields and fallback, allows links and only checks in-window catalog copy', (t) => {
  const dbPath = path.join(scratch(t), 'archive.sqlite');
  const day = {
    date: '1926-12-18', headline: '银行开业', excerpt: '资料 https://example.com',
    has_digest: true, digest_body_markdown: '今约100元', paper_names: ['申报'], papers: [{}],
  };
  const check = (extra) => validatePublicArchive([{ ...day, ...extra }], { since: day.date, until: day.date }, dbPath);
  check({});
  for (const key of ['headline', 'excerpt', 'digest_body_markdown', 'context_markdown']) {
    assert.throws(() => check({ [key]: '《申报》报道' }), /1926-12-18.*style/);
  }
  assert.throws(() => check({ has_digest: false, paper_names: ['今100银元'] }), /currency.*body/);
  assert.throws(() => check({ news_items: [{ summary: '今100银元' }] }), /currency.*summary/);
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE articles(paper_date,article_id,title,summary,raw_text);
    INSERT INTO articles VALUES ('1926-12-19','future','反观','',''),('1926-12-18','a','银行','','反观');`);
  check({});
  db.exec("UPDATE articles SET summary='今100银元' WHERE article_id='a'");
  db.close();
  assert.throws(() => check({}), /1926-12-18\/a.*currency/);
});

test('deployment requires built pages, successful D1 and the correct live canonical page', async (t) => {
  const distDir = scratch(t);
  const date = '1926-12-18';
  const siteUrl = 'https://example.org';
  const url = siteUrl + '/day/' + date + '/';
  const calls = [];
  const dateWindow = { since: date, until: '9999-12-31' };
  const deps = {
    siteUrl,
    build: async () => ({ distDir, dateWindow }),
    sync: async () => { throw new Error('D1 failed'); },
    exec: async (_, args) => { calls.push(args); return {}; },
    fetchPage: async () => new Response('', { status: 503 }),
  };
  writeFileSync(path.join(distDir, 'index.html'), 'home');
  mkdirSync(path.join(distDir, 'day', date), { recursive: true });
  const file = path.join(distDir, 'day', date, 'index.html');
  writeFileSync(file, '');
  await assert.rejects(deployPublicDay(date, deps), /产物无效/);
  writeFileSync(file, 'day');
  await assert.rejects(deployPublicDay(date, deps), /D1 failed/);
  assert.deepEqual(calls, []);
  deps.sync = async (options) => assert.deepEqual(options, { remote: true, ...dateWindow });
  await assert.rejects(deployPublicDay(date, deps), /HTTP 503/);
  deps.fetchPage = async () => new Response('home page links to ' + url);
  await assert.rejects(deployPublicDay(date, deps), /HTTP 200/);
  deps.fetchPage = async (target) => {
    assert.equal(target, url);
    return new Response(`<link rel="canonical" href="${url}" />`);
  };
  assert.equal(await deployPublicDay(date, deps), distDir);
  assert.deepEqual(calls.at(-1), [
    'wrangler', 'deploy', '--assets', distDir,
    '--var', 'PUBLIC_SINCE_DATE:1926-12-18', '--var', 'PUBLIC_UNTIL_TODAY_100:false',
  ]);
});

test('monthly generation reuses v2, v3 and v4 items without regenerating digests', (t) => {
  const dir = scratch(t);
  for (let i = 1; i <= 28; i++) {
    const date = '1927-02-' + String(i).padStart(2, '0');
    const prefix = path.join(dir, date + '_');
    const version = ['knowledge-v2', 'knowledge-v3', 'knowledge-v4-archive'][i % 3];
    writeFileSync(prefix + 'meta.json', '{"papers":[{}]}');
    writeFileSync(prefix + '新闻条目.json', JSON.stringify({ pipeline_version: version, items: [{}] }));
    writeFileSync(prefix + '校对报告.json', '{}');
    writeFileSync(prefix + '百年前的今天_汇总稿.md', '稿件');
  }
  const result = execFileSync(process.execPath, [
    'scripts/generate-month.js', '--month', '1927-02', '--skip-scrape', '--skip-clips',
  ], { env: { ...process.env, OUTPUT_DIR: dir }, encoding: 'utf8', timeout: 10000 });
  assert.match(result, /成功 28\/28/);
});
