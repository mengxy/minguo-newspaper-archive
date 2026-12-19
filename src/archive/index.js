import 'dotenv/config';
import { parseArgs } from 'node:util';
import selectors from '../../config/selectors.js';
import { scrapeTimeline } from './scraper.js';
import { generateDailyBrief } from './summarizer.js';
import {
  getHundredYearsAgoDate,
  logger,
  parseEditionsSpec,
  SessionExpiredError,
} from '../shared/utils.js';

function printHelp() {
  console.log(`
民国历史报纸高清抓取与“百年前的今天”运营系统（支持 modernhistory.org.cn + read.nlc.cn）

用法:
  npm start [-- [选项]]
  node src/index.js [选项]

选项:
  --today-100                       自动计算“百年前的今天”（默认抓取《申报,大公报,益世报》第 1-4 版）
  --days <N>                        配合 --today-100 连续抓取未来 N 天（用于提前备稿，默认 1）
  --offset <N>                      配合 --today-100 偏移天数（例如 1 表示百年前的明天，默认 0）
  --date <YYYY-MM-DD>               抓取指定历史日期节点（如 --date 1926-11-29）
  --from <YYYY-MM-DD>               连续日期区间起始日期（需与 --to 成对使用）
  --to <YYYY-MM-DD>                 连续日期区间结束日期（需与 --from 成对使用）
  --paper <报纸名>                  指定报纸（支持逗号分隔多份，如 --paper 申报,大公报,益世报）
  --editions <版次>                 指定版次范围（如 1、1-4、1,2,3，默认 1；--today-100 默认 1-4）
  --source <auto|modernhistory|nlc> 指定数据源（默认 auto：自动路由最优高清源）
  --summarize                       抓取后立即调用多模态大模型生成单版《当日历史新闻速览》Markdown
  --force                           强制重抓（即使已存在或状态为 "done"）
  --headed                          强制使用有头模式（headless: false），便于实时观察页面
  -h, --help                        显示本帮助信息

示例:
  npm start                                                   # 抓取 timeline.json 中所有 pending 节点
  node src/index.js --today-100                               # 抓取百年前的今天（1-4版，《申报,大公报,益世报》）
  node src/index.js --today-100 --days 7                      # 提前备稿未来 7 天（1-4版）
  node src/index.js --date 1926-11-29 --editions 1-4 --paper 申报,大公报
  node src/index.js --from 1911-10-10 --to 1911-10-31 --paper 申报
`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      'today-100': { type: 'boolean', default: false },
      days: { type: 'string' },
      offset: { type: 'string' },
      date: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      paper: { type: 'string' },
      editions: { type: 'string' },
      event: { type: 'string' },
      source: { type: 'string' },
      summarize: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    printHelp();
    return;
  }

  if (values.date && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) {
    throw new Error(`--date 参数格式无效 "${values.date}"，应为 YYYY-MM-DD（例如 1926-11-29）。`);
  }

  if ((values.from && !values.to) || (!values.from && values.to)) {
    throw new Error('--from 与 --to 必须成对使用（例如 --from 1926-11-29 --to 1926-12-05）。');
  }

  if (values.from && (!/^\d{4}-\d{2}-\d{2}$/.test(values.from) || !/^\d{4}-\d{2}-\d{2}$/.test(values.to))) {
    throw new Error('--from/--to 日期格式无效，应为 YYYY-MM-DD。');
  }

  const source = values.source || selectors.sourceMode || 'auto';
  if (!['auto', 'modernhistory', 'nlc'].includes(source)) {
    throw new Error(`--source 参数无效 "${source}"，可选值为 auto | modernhistory | nlc。`);
  }

  let targetDate = values.date || null;
  let fromDate = values.from || null;
  let toDate = values.to || null;
  let targetPaper = values.paper || null;
  let editions = parseEditionsSpec(values.editions, [1]);
  let eventLabel = values.event || null;

  if (values['today-100']) {
    const offset = Number(values.offset || 0);
    const days = Math.max(1, Math.min(31, Number(values.days || 1)));
    const startInfo = getHundredYearsAgoDate({ offsetDays: offset });
    const endInfo = getHundredYearsAgoDate({ offsetDays: offset + days - 1 });
    fromDate = startInfo.isoDate;
    toDate = endInfo.isoDate;
    targetDate = null;
    if (!targetPaper) {
      targetPaper = '申报,大公报,益世报';
    }
    if (!values.editions) {
      editions = [1, 2, 3, 4];
    }
    if (!eventLabel) {
      eventLabel = days === 1 ? `百年前的今天 (${startInfo.todayIso})` : `百年前的今天备稿 (${fromDate} ~ ${toDate})`;
    }
  }

  const enableSummarizer = values.summarize || process.env.ENABLE_SUMMARIZER === 'true';
  const headless = values.headed ? false : process.env.HEADLESS !== 'false';
  const briefResults = [];

  logger.info('=== 启动民国历史报纸抓取调度任务 ===');
  logger.info(`数据源路由：${source}`);
  if (fromDate && toDate) {
    logger.info(`指定连续日期区间：${fromDate} ~ ${toDate}`);
  } else if (targetDate) {
    logger.info(`指定抓取日期：${targetDate}`);
  }
  if (targetPaper) {
    logger.info(`指定抓取报纸：${targetPaper}`);
  }
  logger.info(`目标版次：第 ${editions.join('、')} 版`);
  logger.info(`自动多模态摘要：${enableSummarizer ? '开启' : '关闭'}`);

  const summary = await scrapeTimeline({
    targetDate,
    fromDate,
    toDate,
    targetPaper,
    editions,
    eventLabel,
    source,
    force: values.force,
    headless,
    onPaperScraped: enableSummarizer
      ? async (result) => {
          const recs = result.paperRecords || (result.paperRecord ? [result.paperRecord] : []);
          for (const rec of recs) {
            try {
              const brief = await generateDailyBrief(rec.image_path, {
                ...result.metadata,
                paperName: result.paperName,
                edition: rec.edition,
                source_url: rec.source_url,
                mime_type: rec.mime_type,
              });
              briefResults.push(brief.markdownPath);
            } catch (err) {
              logger.error(
                `[${result.date} 《${result.paperName}》 ${rec.edition}] 图片已保存，但生成多模态摘要失败：${err.message}`
              );
            }
          }
        }
      : null,
  });

  const savedRecords = [];
  for (const item of summary.capturedPapers) {
    const recs = item.paperRecords || (item.paperRecord ? [item.paperRecord] : []);
    for (const rec of recs) {
      savedRecords.push({ date: item.date, paperName: item.paperName, rec });
    }
  }

  console.log('\n-------------------- 执行汇总 --------------------');
  logger.success(`处理历史节点数：${summary.processedNodes}`);
  logger.success(`成功保存版面数：${savedRecords.length}`);
  for (const { date, paperName, rec } of savedRecords) {
    logger.info(
      `  • [${date}] 《${paperName}》 ${rec.edition} -> ${rec.image_path} (${rec.source} / ${rec.capture_method})`
    );
  }
  if (enableSummarizer) {
    logger.success(`生成新闻速览数：${briefResults.length}`);
    for (const mdPath of briefResults) {
      logger.info(`  • ${mdPath}`);
    }
  }
  console.log('--------------------------------------------------\n');
}

main().catch((error) => {
  if (error instanceof SessionExpiredError) {
    process.exit(2);
  }
  logger.error(`主程序执行出错：${error.message}`);
  process.exit(1);
});
