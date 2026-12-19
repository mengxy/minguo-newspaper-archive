import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPublicSiteConfig, renderHomePage, renderShareFollowCard } from './render.js';

test('renderShareFollowCard renders action buttons, 3 QR cards and lightbox script', () => {
  assert.deepEqual(renderShareFollowCard(null, getPublicSiteConfig()), { html: '', script: '' });

  const siteConfig = getPublicSiteConfig({ siteUrl: 'https://bainian.today' });
  const day = {
    date: '1926-12-19',
    minguo_date: '民国十五年十二月十九日',
    headline: '汉口劳资协定签字',
  };
  const { html, script } = renderShareFollowCard(day, siteConfig);

  assert.match(html, /id="follow-share"/);
  assert.match(html, /id="pubShareBtn"/);
  assert.match(html, /关注 X \(@bainianToday\)/);
  assert.match(html, /href="\/feed\.xml"/);
  assert.match(html, /src="\/assets\/qr-channels\.png"/);
  assert.match(html, /src="\/assets\/qr-xiaohongshu\.png"/);
  assert.match(html, /src="\/assets\/qr-douyin\.png"/);
  assert.match(html, /id="qrLightbox"/);
  assert.match(script, /qrLightbox/);
  assert.match(script, /Escape/);
});

test('renderHomePage embeds follow-share QR cards and responsive 720px grid CSS', () => {
  const siteConfig = getPublicSiteConfig({ siteUrl: 'https://bainian.today' });
  const featured = {
    date: '1926-12-19',
    minguo_date: '民国十五年十二月十九日',
    headline: '汉口劳资协定签字',
    excerpt: '测试摘要',
    paper_names: ['申报'],
    papers: [
      {
        paper_name: '申报',
        edition: '第1版',
        thumb_url: '/media/thumb/test.webp',
        view_url: '/media/view/test.webp',
        thumb_width: 480,
        thumb_height: 640,
      },
    ],
    cover: {
      paper_name: '申报',
      edition: '第1版',
      thumb_url: '/media/thumb/test.webp',
      view_url: '/media/view/test.webp',
      thumb_width: 480,
      thumb_height: 640,
    },
  };
  const html = renderHomePage(
    {
      featuredDay: featured,
      days: [featured],
      years: [['1926', [featured]]],
      today100: { isoDate: '1926-12-19' },
      stats: { totalDays: 1, totalPages: 1, totalPapers: 1 },
    },
    siteConfig
  );

  assert.match(html, /@media\(max-width:720px\)\{.*\.share-qrs\{[^}]*repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(html, /id="follow-share"/);
  assert.match(html, /\/assets\/qr-channels\.png/);
  assert.match(html, /\/assets\/qr-xiaohongshu\.png/);
  assert.match(html, /\/assets\/qr-douyin\.png/);
});
