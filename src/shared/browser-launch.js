import { chromium } from 'playwright';

const BUNDLED_LAUNCH_FAILURE =
  /Target page, context or browser has been closed|Executable doesn't exist/;

/**
 * 启动 Chromium（默认无头）。
 *
 * 2026-12-09 起本机（macOS 27.2.1）ms-playwright 自带的 chrome-headless-shell /
 * chromium 是 adhoc 链接签名，系统更新后内核以 `CODESIGNING: Invalid Page`
 * SIGKILL 掉进程，Playwright 只报 “Target page, context or browser has been closed”；
 * Playwright 升级后若未重下自带二进制也会报 “Executable doesn't exist”。
 * 系统安装的 Google Chrome（已公证）不受影响，故失败时回退到 `channel: 'chrome'`。
 *
 * 可用 PLAYWRIGHT_CHANNEL 显式指定通道（如 `chrome`），或设为 `bundled` 强制用自带浏览器。
 */
export async function launchHeadlessBrowser(options = {}) {
  const launchOpts = { headless: true, ...options };
  const preferred = (process.env.PLAYWRIGHT_CHANNEL || '').trim();
  if (preferred && preferred !== 'bundled') {
    return chromium.launch({ ...launchOpts, channel: preferred });
  }
  if (preferred === 'bundled') {
    return chromium.launch(launchOpts);
  }
  try {
    return await chromium.launch(launchOpts);
  } catch (error) {
    if (process.platform !== 'darwin' || !BUNDLED_LAUNCH_FAILURE.test(String(error?.message))) {
      throw error;
    }
    return chromium.launch({ ...launchOpts, channel: 'chrome' });
  }
}
