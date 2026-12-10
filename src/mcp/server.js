#!/usr/bin/env node
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { buildXhsCoverPrompt } from '../cover-prompt.js';
import { getHundredYearsAgoDate, toMinguoDate } from '../utils.js';

const PAPER_PRIORITY = [
  '申报',
  '大公报',
  '人民日报',
  '益世报',
  '中央日报',
  '新华日报',
  '解放日报',
  '晨报',
  '时报',
  '大刚报',
  '华北日报',
];

const PLATFORM_GUIDES = {
  xiaohongshu: {
    name: '小红书',
    titleRule:
      '不超过22字，采用《新闻联播》式正式新闻标题，直接陈述当日核心人名、事件、决策或数据，严禁对比反差句式、煽情词或空泛大词，优先参考 candidate_titles。',
    bodyRule:
      '严格采用《新闻联播》正式新闻体：总字数 350~700 字，1段平实导语 + 4~6条平权新闻短讯（政军外交与金融商业民生同等重要）。金融商业、社会民生、广告物价类合计不少于 40%，军政线保留但不独占。每条必须直接以事件当事方为主语陈述“谁在哪里发生了什么事”，严禁“《XX报》第X版报道/载……”目录式转述腔，严禁地域对比（如“北方打仗/上海歌舞升平”）或编者元评论；出处一律以括号附于句末（《报纸名》第X版）。统一使用品牌名「百年前的今天」，严禁出现“百年报海”等旧称；文末附 5~8 个事实向话题标签（含 #百年前的今天 #民国老报纸）。',
    imagePick:
      '优先使用 3:4 复古封面头图 xhs_cover_image_url 作为第 1 张首图，随后优先搭配 3:4 报摘切片图文卡 xhs_cards（画幅统一且附现代汉语标题与摘要）；若无卡片再回退到原版报纸图，共 4~7 张。',
  },
  x: {
    name: 'X (Twitter)',
    titleRule:
      '采用《新闻联播》式正式新闻主标题，庄重克制，直接并列陈述当天2~3项核实见报的具体政军、外交或金融民生事实，严禁对比反差句式或空泛大词。',
    bodyRule:
      '按 X 长文（Long-form Post / X Article）整篇发布，严格遵循《新闻联播》正式新闻通稿体：以事件当事方（人物、部队、政府部门、银行、机构、商号）为主语，直接陈述时间、地点、行动、电文或公告内容与关键数字；严禁“《XX报》第X版报道/载/刊……”“内容涉及……”“……等事件”等目录式转述腔，出处一律用括号附于句末（《报纸名》第X版）。零评论、零地域反差对比（严禁“一边…一边…”“北方打仗/上海歌舞升平”及编者元评论），政军外交与商业民生并重；统一使用品牌名「百年前的今天」，严禁出现“百年报海”等旧称；文末附 bainian.today 完整影印链接。逐条发 news_clips 单帖时：不加日期抬头，直接写足 90~130 字有效事实（人物、时间、地点、行动、关键数字），句末括注《报纸名》第X版，再附 article_url 与 #百年前的今天 #bainianToday。',
    imagePick: '配附 1~4 张当日代表性新闻与商业广告原版大图，方便读者对照查阅。',
  },
};

function getOutputDir() {
  return path.resolve(process.cwd(), process.env.OUTPUT_DIR || './output');
}

function getSiteUrl() {
  return (process.env.PUBLIC_SITE_URL || 'https://bainian.today').replace(/\/+$/, '');
}

async function fileExistsQuiet(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function getPaperRank(name) {
  const idx = PAPER_PRIORITY.indexOf(name);
  return idx === -1 ? 999 : idx;
}

function stripFrontMatter(markdown) {
  const text = String(markdown || '').trim();
  if (!text) return '';
  const sep = text.indexOf('\n---\n');
  if (sep !== -1 && sep < 500) {
    return text.slice(sep + 5).trim();
  }
  return text;
}

function cleanCandidateTitle(raw) {
  let s = String(raw || '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
  if (s.startsWith('《') && s.endsWith('》') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/^(?:百年前的今天|\d{4}年\d{1,2}月\d{1,2}日)[：:｜|\s]+/, '').trim();
}

function parseDigestMarkdown(markdown) {
  const publishedMatch = /^-\s+\*\*生成时间\*\*[：:]\s*([^\r\n]+)$/m.exec(String(markdown || ''));
  const publishedAt = publishedMatch ? publishedMatch[1].trim() : null;
  const body = stripFrontMatter(markdown);
  if (!body) {
    return { headline: '', candidateTitles: [], excerpt: '', bodyMarkdown: '', publishedAt };
  }

  const lines = body.split(/\r?\n/);
  const outLines = [];
  const contextLines = [];
  const candidateTitles = [];
  let headline = '';
  let inTitleCandidates = false;
  let inCoverKeywords = false;
  let inContextSection = false;
  let expectingLead = false;
  let leadParagraph = '';
  let seenRealContent = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (inCoverKeywords) {
      if (!line) continue;
      inCoverKeywords = false;
      if (/^#{1,4}\s+/.test(line)) {
        // fall through to heading check
      } else {
        continue;
      }
    }
    if (/^#{1,4}\s*封面关键词/.test(line)) {
      inCoverKeywords = true;
      continue;
    }
    if (/^封面关键词[：:]/.test(line)) {
      continue;
    }
    if (inContextSection) {
      if (line === '---') {
        inContextSection = false;
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) {
        inContextSection = false;
      } else {
        if (line) contextLines.push(rawLine);
        continue;
      }
    }
    if (
      /^#{1,4}\s*(?:\*\*)?(?:时代背景速览|30秒读懂当日历史坐标)(?:\*\*)?$/.test(line) ||
      /^(?:\d+\.\s*)?\*\*(?:时代背景速览|30秒读懂当日历史坐标)\*\*$/.test(line)
    ) {
      inContextSection = true;
      continue;
    }
    if (inTitleCandidates) {
      if (!line) continue;
      const listMatch = /^(?:\d+\.|[-*])\s+(.+)$/.exec(line);
      if (listMatch) {
        const cleaned = cleanCandidateTitle(listMatch[1]);
        if (cleaned) {
          candidateTitles.push(cleaned);
          if (!headline) headline = cleaned;
        }
        continue;
      }
      if (line === '---') {
        inTitleCandidates = false;
        continue;
      }
      if (/^#{1,4}\s+/.test(line) || /^\*\*.+\*\*$/.test(line)) {
        inTitleCandidates = false;
      } else {
        continue;
      }
    }

    if (/^#{1,4}\s+.*备选.*标题/.test(line) || /^(?:\d+\.\s*)?\*\*.*备选.*标题\*\*$/.test(line)) {
      inTitleCandidates = true;
      continue;
    }
    if (!seenRealContent && /^#{1,3}\s+.*(?:百年前的今天|综合日报|发布稿)/.test(line)) {
      continue;
    }
    if (/^#{1,4}\s*(?:\*\*)?(?:卷首导语|开篇导语)(?:\*\*)?$/.test(line)) {
      expectingLead = true;
      continue;
    }
    if (!seenRealContent && (!line || line === '---')) {
      continue;
    }
    if (expectingLead && line && line !== '---' && !line.startsWith('#')) {
      leadParagraph = line.replace(/\*\*/g, '').replace(/`([^`]+)`/g, '$1').trim();
      expectingLead = false;
    }
    if (line && line !== '---') seenRealContent = true;
    outLines.push(rawLine);
  }

  return {
    headline,
    candidateTitles,
    excerpt: leadParagraph,
    contextMarkdown: contextLines.join('\n').trim(),
    bodyMarkdown: outLines.join('\n').trim(),
    publishedAt,
  };
}

function toWebpBaseName(rawFilename) {
  return String(rawFilename || '').replace(/\.[^.]+$/, '.webp');
}

async function readLocalDayDigest(date) {
  const outputDir = getOutputDir();
  const siteUrl = getSiteUrl();
  const metaPath = path.join(outputDir, `${date}_meta.json`);
  const digestPath = path.join(outputDir, `${date}_百年前的今天_汇总稿.md`);

  const hasMeta = await fileExistsQuiet(metaPath);
  const hasDigest = await fileExistsQuiet(digestPath);
  if (!hasMeta && !hasDigest) return null;

  let meta = {};
  if (hasMeta) {
    try {
      meta = JSON.parse(await fs.readFile(metaPath, 'utf-8'));
    } catch {
      meta = {};
    }
  }

  let minguoDate = meta.minguo_date || '';
  if (!minguoDate) {
    try {
      minguoDate = toMinguoDate(date).eraLabel;
    } catch {
      minguoDate = '';
    }
  }

  const rawPapers = Array.isArray(meta.papers) ? meta.papers : [];
  const papers = rawPapers
    .filter((p) => p?.image_path)
    .map((p) => {
      const rawName = path.basename(p.image_path);
      const webpName = toWebpBaseName(rawName);
      const edNum = Number(p.edition_number) || Number(/^第(\d+)版$/.exec(p.edition || '')?.[1]) || 1;
      return {
        paper_name: p.paper_name,
        edition: p.edition || `第${edNum}版`,
        edition_number: edNum,
        thumb_url: `${siteUrl}/media/thumb/${encodeURIComponent(webpName)}`,
        view_url: `${siteUrl}/media/view/${encodeURIComponent(webpName)}`,
        local_image_path: path.resolve(outputDir, rawName),
      };
    })
    .sort(
      (a, b) =>
        getPaperRank(a.paper_name) - getPaperRank(b.paper_name) ||
        a.paper_name.localeCompare(b.paper_name, 'zh-CN') ||
        a.edition_number - b.edition_number
    );

  const digestMarkdown = hasDigest ? await fs.readFile(digestPath, 'utf-8') : '';
  const parsed = parseDigestMarkdown(digestMarkdown);
  const coverInfo = buildXhsCoverPrompt({
    date,
    minguoDate,
    digestMarkdown,
    headline: parsed.headline,
  });
  const localCoverPng = path.join(outputDir, `${date}_小红书头图.png`);
  const hasLocalCover = await fileExistsQuiet(localCoverPng);

  const newsClips = [];
  const itemsPath = path.join(outputDir, `${date}_新闻条目.json`);
  if (await fileExistsQuiet(itemsPath)) {
    try {
      const itemsData = JSON.parse(await fs.readFile(itemsPath, 'utf-8'));
      const selectedItems = [...(itemsData?.items || [])]
        .filter((it) => it.selected)
        .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      for (const item of selectedItems) {
        const clipSources = [];
        for (const src of item.sources || []) {
          if (!src?.clip_file) continue;
          const localClipPath = path.join(outputDir, 'clips', date, src.clip_file);
          if (!(await fileExistsQuiet(localClipPath))) continue;
          const webpClipName = toWebpBaseName(src.clip_file);
          clipSources.push({
            paper_name: src.paper_name,
            edition: src.edition || '第1版',
            box_2d: Array.isArray(src.box_2d) ? src.box_2d : null,
            clip_url: `${siteUrl}/media/clips/${date}/${encodeURIComponent(webpClipName)}`,
            local_clip_path: localClipPath,
          });
        }
        if (clipSources.length > 0) {
          newsClips.push({
            item_id: item.id,
            title: item.title || '',
            category: item.category || '',
            summary: item.summary || '',
            sources: clipSources,
          });
        }
      }
    } catch {
      // ignore invalid items json
    }
  }

  const xhsCards = [];
  const cardsManifestPath = path.join(outputDir, 'xhs-cards', date, 'cards.json');
  if (await fileExistsQuiet(cardsManifestPath)) {
    try {
      const manifest = JSON.parse(await fs.readFile(cardsManifestPath, 'utf-8'));
      for (const c of manifest?.cards || []) {
        if (!c?.card_file) continue;
        const localCardPath = path.join(outputDir, 'xhs-cards', date, c.card_file);
        if (!(await fileExistsQuiet(localCardPath))) continue;
        const webpCardName = toWebpBaseName(c.card_file);
        xhsCards.push({
          index: c.index,
          item_id: c.item_id,
          title: c.title || '',
          paper_name: c.paper_name || '',
          edition: c.edition || '第1版',
          card_url: `${siteUrl}/media/xhs-cards/${date}/${encodeURIComponent(webpCardName)}`,
          local_card_path: localCardPath,
          width: c.width || 1200,
          height: c.height || 1600,
        });
      }
    } catch {
      // ignore invalid cards manifest
    }
  }

  return {
    source: 'local',
    site_url: `${siteUrl}/`,
    article_url: `${siteUrl}/day/${date}/`,
    digest_json_url: `${siteUrl}/day/${date}/digest.json`,
    date,
    minguo_date: minguoDate,
    has_digest: Boolean(digestMarkdown),
    headline: parsed.headline || `${date}（${minguoDate}）百年前的今天`,
    candidate_titles: parsed.candidateTitles,
    excerpt: parsed.excerpt,
    published_at: parsed.publishedAt || meta.scraped_at || null,
    xhs_cover_keywords: coverInfo.keywords,
    xhs_cover_prompt: coverInfo.prompt,
    xhs_cover_image_url: hasLocalCover ? `${siteUrl}/media/cover/${date}_xhs_cover.webp` : '',
    xhs_cover_local_path: hasLocalCover ? localCoverPng : null,
    xhs_cards: xhsCards,
    news_clips: newsClips,
    paper_names: [...new Set(papers.map((p) => p.paper_name))],
    digest_markdown: digestMarkdown,
    background_context: parsed.contextMarkdown || '',
    digest_body_markdown: parsed.bodyMarkdown,
    papers,
  };
}

async function fetchRemoteDigestFallback(date) {
  const siteUrl = getSiteUrl();
  const targetUrl = date ? `${siteUrl}/day/${date}/digest.json` : `${siteUrl}/today.json`;
  try {
    const res = await fetch(targetUrl, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const data = await res.json();
    return { source: 'remote', ...data };
  } catch {
    return null;
  }
}

async function resolveDigestByDate(inputDate) {
  const hy = getHundredYearsAgoDate({ offsetDays: 0 });
  const targetDate = inputDate || hy.isoDate;

  let record = await readLocalDayDigest(targetDate);
  if (!record || (!record.has_digest && !inputDate)) {
    const remote = await fetchRemoteDigestFallback(inputDate);
    if (remote && (remote.has_digest || !record)) {
      record = remote;
    }
  }
  return { targetDate, todayIso: hy.todayIso, record };
}

async function listLocalArchiveDates({ limit = 15, onlyWithDigest = true } = {}) {
  const outputDir = getOutputDir();
  if (!(await fileExistsQuiet(outputDir))) return [];
  const files = await fs.readdir(outputDir);
  const dates = new Set();
  for (const f of files) {
    const m = /^(\d{4}-\d{2}-\d{2})_(?:meta\.json|百年前的今天_汇总稿\.md)$/.exec(f);
    if (m) dates.add(m[1]);
  }
  const sorted = Array.from(dates).sort((a, b) => b.localeCompare(a));
  const out = [];
  for (const d of sorted) {
    const hasDigest = files.includes(`${d}_百年前的今天_汇总稿.md`);
    if (onlyWithDigest && !hasDigest) continue;
    const item = await readLocalDayDigest(d);
    if (!item) continue;
    out.push({
      date: item.date,
      minguo_date: item.minguo_date,
      has_digest: item.has_digest,
      headline: item.headline,
      paper_names: item.paper_names,
      edition_count: item.papers.length,
      article_url: item.article_url,
    });
    if (out.length >= limit) break;
  }
  return out;
}

const server = new McpServer({
  name: 'bainian-today-mcp',
  version: '1.0.0',
});

server.registerTool(
  'get_today_digest',
  {
    title: '获取百年前的今天每日汇总',
    description:
      '获取“百年前的今天”（默认自动对应今天100年前，如 2026-11-29 对应 1926-11-29）或指定日期的每日报纸汇总稿、备选标题、导语、原版图片 URL 与详情页链接。',
    inputSchema: {
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('可选历史日期 YYYY-MM-DD；省略则自动取今日对应的“百年前的今天”'),
    },
  },
  async ({ date }) => {
    const { targetDate, todayIso, record } = await resolveDigestByDate(date);
    if (!record) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `未找到 ${targetDate}（今日 ${todayIso} 的百年前）对应的报刊档案或汇总稿，请先在内网工作台抓取并生成汇总。`,
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(record, null, 2),
        },
      ],
    };
  }
);

server.registerTool(
  'get_social_post_pack',
  {
    title: '获取社交媒体发帖素材包',
    description:
      '按目标社交媒体平台（xiaohongshu/x）打包当天的《百年前的今天》图文发布素材，包含备选标题、新闻联播体平台规范、精选配图 URL 与原文回链。',
    inputSchema: {
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('可选历史日期 YYYY-MM-DD；省略则默认获取当天的“百年前的今天”'),
      platform: z
        .enum(['xiaohongshu', 'x'])
        .default('xiaohongshu')
        .describe('目标社交媒体平台（仅保留小红书与 X 长文）'),
    },
  },
  async ({ date, platform }) => {
    const { targetDate, todayIso, record } = await resolveDigestByDate(date);
    if (!record || !record.has_digest) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `${targetDate} 尚未生成每日汇总稿，无法打包社媒素材。请先在内网生成 ${targetDate} 的汇总稿。`,
          },
        ],
      };
    }

    const guide = PLATFORM_GUIDES[platform] || PLATFORM_GUIDES.xiaohongshu;
    const allPapers = Array.isArray(record.papers) ? record.papers : [];
    const xhsCards = Array.isArray(record.xhs_cards) ? record.xhs_cards : [];
    const newsClips = Array.isArray(record.news_clips) ? record.news_clips : [];
    const frontPages = allPapers.filter((p) => p.edition_number === 1).slice(0, 3);
    const newsPages = allPapers.filter((p) => p.edition_number === 2 || p.edition_number === 3).slice(0, 4);
    let recommendedImages = [...frontPages, ...newsPages].slice(0, 6);
    if (platform === 'xiaohongshu') {
      const cardEntries = xhsCards.slice(0, 6).map((c) => ({
        type: 'xhs_card',
        title: c.title,
        paper_name: c.paper_name,
        edition: c.edition,
        view_url: c.card_url,
        local_image_path: c.local_card_path || null,
      }));
      const baseImages = cardEntries.length > 0 ? cardEntries : recommendedImages;
      if (record.xhs_cover_image_url) {
        recommendedImages = [
          {
            type: 'xhs_cover',
            title: `小红书 3:4 复古封面头图（${record.date}）`,
            view_url: record.xhs_cover_image_url,
            local_image_path: record.xhs_cover_local_path || null,
          },
          ...baseImages,
        ].slice(0, 7);
      } else {
        recommendedImages = baseImages;
      }
    }

    const payload = {
      today_iso: todayIso,
      date: record.date,
      minguo_date: record.minguo_date,
      target_platform: guide.name,
      platform_writing_rules: guide,
      article_url: record.article_url,
      candidate_titles: record.candidate_titles,
      headline: record.headline,
      excerpt: record.excerpt,
      xhs_cover_keywords: record.xhs_cover_keywords || [],
      xhs_cover_prompt: record.xhs_cover_prompt || '',
      xhs_cover_image_url: record.xhs_cover_image_url || '',
      xhs_cover_local_path: record.xhs_cover_local_path || null,
      xhs_cards: xhsCards,
      news_clips: newsClips,
      recommended_images: recommendedImages,
      all_papers: allPapers,
      digest_body_markdown: record.digest_body_markdown || record.digest_markdown,
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        },
      ],
    };
  }
);

server.registerTool(
  'list_available_digests',
  {
    title: '列出已生成的百年前的今天汇总日期',
    description: '列出本地仓库中已有每日新闻汇总稿（或已抓取原报）的日期目录，便于回溯或选择日期。',
    inputSchema: {
      limit: z.number().int().min(1).max(50).default(10).describe('最多返回条数'),
      only_with_digest: z
        .boolean()
        .default(true)
        .describe('是否仅返回已生成汇总稿的日期（默认 true）'),
    },
  },
  async ({ limit, only_with_digest }) => {
    const items = await listLocalArchiveDates({ limit, onlyWithDigest: only_with_digest });
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ count: items.length, items }, null, 2),
        },
      ],
    };
  }
);

server.registerTool(
  'get_xhs_cover_prompt',
  {
    title: '生成小红书 3:4 复古封面生图 Prompt',
    description:
      '根据指定日期（或默认今日对应的百年前的今天）的民国纪年、月日与汇总关键词，生成专用于绘制小红书 3:4 复古头图的英文生图 Prompt 与已有封面图地址。',
    inputSchema: {
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('可选历史日期 YYYY-MM-DD；省略则取今日对应百年前的今天'),
      keywords: z
        .array(z.string())
        .min(2)
        .max(2)
        .optional()
        .describe('可选自定义 2 个关键词；不传则自动从当日汇总稿提取'),
    },
  },
  async ({ date, keywords }) => {
    const { targetDate, record } = await resolveDigestByDate(date);
    const coverInfo = buildXhsCoverPrompt({
      date: targetDate,
      minguoDate: record?.minguo_date || '',
      digestMarkdown: record?.digest_markdown || '',
      headline: record?.headline || '',
      keywords: keywords || null,
    });
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ...coverInfo,
              xhs_cover_image_url: record?.xhs_cover_image_url || '',
              xhs_cover_local_path: record?.xhs_cover_local_path || null,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.registerResource(
  'today_digest',
  'bainian://today/digest',
  {
    title: '百年前的今天当日汇总 JSON',
    description: '直接读取当天对应的百年前的今天汇总稿与报刊配图 URL',
    mimeType: 'application/json',
  },
  async (uri) => {
    const { record } = await resolveDigestByDate();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(record || { error: '暂无当日汇总稿' }, null, 2),
        },
      ],
    };
  }
);

server.registerPrompt(
  'social_media_post',
  {
    title: '自动撰写百年前的今天社媒帖',
    description: '指导 Bot 调用 get_social_post_pack 工具并按指定平台风格撰写待发布帖子',
    argsSchema: {
      platform: z
        .enum(['xiaohongshu', 'x'])
        .optional()
        .describe('目标平台（xiaohongshu 或 x）'),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('可选日期 YYYY-MM-DD'),
    },
  },
  async ({ platform = 'xiaohongshu', date }) => {
    const argHint = date ? `date="${date}", platform="${platform}"` : `platform="${platform}"`;
    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请调用 MCP 工具 get_social_post_pack(${argHint}) 获取《百年前的今天》原始汇总素材与配图 URL，严格忠于史料事实（绝不杜撰未载人物/价格/事件），严格按《新闻联播》正式新闻体与平台规范撰写可直接发布的标题、正文、话题标签与配图顺序清单（严禁目录转述腔、反差对比、编者元评论及“百年报海”等旧称），并在末尾保留原文链接。`,
          },
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[bainian-today-mcp] MCP stdio server ready.');
}

main().catch((err) => {
  console.error('[bainian-today-mcp] Fatal error:', err);
  process.exit(1);
});
