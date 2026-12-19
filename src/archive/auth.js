import 'dotenv/config';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import selectors from '../../config/selectors.js';
import {
  ensureDir,
  fileExists,
  findFirstLocator,
  isDirectRun,
  logger,
  readJson,
} from '../shared/utils.js';

/**
 * 获取会话持久化文件路径（默认 ./auth/state.json）
 */
export function getAuthStatePath() {
  return path.resolve(process.cwd(), process.env.AUTH_STATE_PATH || './auth/state.json');
}

/**
 * 根据目标平台解析对应的登录页 URL
 * @param {'nlc'|'modernhistory'} source
 */
export function getLoginUrlForSource(source = 'nlc') {
  if (source === 'modernhistory') {
    return selectors.modernhistory?.loginUrl || 'https://www.modernhistory.org.cn/#/login';
  }
  return selectors.nlc?.loginUrl || selectors.urls.loginUrl;
}

/**
 * 检查本地是否存在有效的登录状态文件
 * - 当 required = false（默认：针对公开免登录资源直采）且无 state.json 时返回 null
 * - 当 required = true 且缺失时抛出明确错误引导运行 npm run auth
 */
export async function ensureAuthStateExists(options = {}) {
  const { required = process.env.REQUIRE_AUTH === 'true' } = options;
  const authStatePath = getAuthStatePath();
  const exists = await fileExists(authStatePath);

  if (!exists) {
    if (!required) {
      logger.info(
        `未检测到本地登录态 (${authStatePath})，当前以公开访问模式运行；如需访问受限馆藏，请先执行 "npm run auth"。`
      );
      return null;
    }
    throw new Error(
      `未找到登录会话文件：${authStatePath}\n` +
        `请先运行 "npm run auth" 启动有头浏览器完成读者证或扫码登录。`
    );
  }

  try {
    const state = await readJson(authStatePath);
    if (!state || (!Array.isArray(state.cookies) && !Array.isArray(state.origins))) {
      throw new Error('会话文件格式无效');
    }
  } catch (error) {
    throw new Error(
      `登录会话文件损坏或无法解析（${authStatePath}）：${error.message}\n` +
        `请重新运行 "npm run auth" 生成新的会话状态。`
    );
  }

  return authStatePath;
}

/**
 * 检测当前页面是否因 Session 过期而跳转到登录页或出现登录表单
 * @param {import('playwright').Page} page
 */
export async function isSessionExpired(page) {
  const currentUrl = page.url();
  const loginUrlPatterns = selectors.auth?.loginUrlPatterns || [];
  if (loginUrlPatterns.some((pattern) => pattern.test(currentUrl))) {
    return true;
  }

  const loggedInMatch = await findFirstLocator(
    page,
    selectors.auth?.loggedInIndicators || [],
    { timeout: 1200, state: 'visible' }
  );
  if (loggedInMatch) {
    return false;
  }

  const loginFormMatch = await findFirstLocator(
    page,
    selectors.auth?.loginFormIndicators || [],
    { timeout: 1200, state: 'visible' }
  );
  return Boolean(loginFormMatch);
}

/**
 * 启动有头模式（headless: false）引导用户手动完成登录，并保存 Cookies 与 LocalStorage
 * 支持通过 --source nlc | modernhistory 选择登录国图或近代史文献平台
 */
export async function runInteractiveAuth(options = {}) {
  const source = options.source || 'nlc';
  const authStatePath = getAuthStatePath();
  await ensureDir(path.dirname(authStatePath));

  const loginUrl = getLoginUrlForSource(source);
  const navigationTimeout = Number(process.env.NAVIGATION_TIMEOUT_MS) || 60000;

  logger.info(`正在启动有头浏览器（headless: false），目标平台：${source}`);
  logger.info(`目标登录页：${loginUrl}`);

  const browser = await chromium.launch({
    headless: false,
    slowMo: Number(process.env.BROWSER_SLOW_MO) || 0,
  });

  const rl = readline.createInterface({ input, output });
  let closed = false;

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    rl.close();
    await browser.close().catch(() => {});
  };

  const onSigint = async () => {
    logger.warn('收到中断信号，正在关闭浏览器...');
    await cleanup();
    process.exit(130);
  };
  process.once('SIGINT', onSigint);

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(navigationTimeout);

    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: navigationTimeout });

    console.log('\n====================================================================');
    console.log(`请在弹出的 Chromium 浏览器窗口中完成 [${source}] 账号/读者证/扫码登录。`);
    console.log('确认页面已跳转并显示已登录状态后，返回本终端按【回车键 (Enter)】保存会话。');
    console.log('====================================================================\n');

    while (true) {
      await rl.question('完成登录后请按 Enter 键继续 > ');

      const expired = await isSessionExpired(page);
      if (!expired) {
        break;
      }

      logger.warn(`当前页面 (${page.url()}) 似乎仍停留在登录页或存在登录表单。`);
      const answer = await rl.question('输入 "y" 强制保存当前状态，或直接按 Enter 返回继续等待登录 > ');
      if (answer.trim().toLowerCase() === 'y') {
        break;
      }
    }

    const storageState = await context.storageState({ path: authStatePath });
    const cookieCount = storageState.cookies?.length || 0;
    const originCount = storageState.origins?.length || 0;

    logger.success(`登录会话已持久化保存至：${authStatePath}`);
    logger.info(`已保存 ${cookieCount} 条 Cookie，${originCount} 个 Origin 的 LocalStorage 数据。`);
    logger.info('后续可执行 "npm start" 启动无头模式自动抓取。');
  } finally {
    process.off('SIGINT', onSigint);
    await cleanup();
  }
}

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      source: { type: 'string', default: 'nlc' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.log(`
用法:
  npm run auth [-- --source <nlc|modernhistory>]

选项:
  --source <nlc|modernhistory>  选择登录国家图书馆 SSO (默认 nlc) 或抗战近代文献平台 (modernhistory)
`);
    process.exit(0);
  }

  runInteractiveAuth({ source: values.source }).catch((error) => {
    logger.error(`登录流程异常终止：${error.message}`);
    process.exit(1);
  });
}
