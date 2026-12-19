/**
 * 新闻块定位与高清裁剪模块（clipper）：
 * - ensureGridOverlayImages: 为送往多模态模型的临时缩放图叠加 0~1000 红色标尺与边栏辅助线（优先走 Pillow 毫秒级渲染，自动回退 Playwright）
 * - renderRegionOverlay: 裁出高清局部/瓦片并叠加 0~1000 网格与半透明彩色候选框（用于可视化上下文精修与双框终审）
 * - computeCenteredCoverageBox: 围绕精准核心区生成「完整覆盖 + 宁大勿缺 + 严格居中」的安全裁切框
 * - cropNewsClip: 按模型返回的归一化 box_2d = [ymin, xmin, ymax, xmax] 从原始高清影印图中无损裁出独立新闻块截图
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launchHeadlessBrowser } from '../shared/browser-launch.js';
import { ensureEnhancedScan } from './image-enhance.js';
import { ensureDir, fileExists, sanitizeFilename } from '../shared/utils.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIP_IMAGE_PY = path.resolve(__dirname, '../../scripts/clip-image.py');

let pillowAvailablePromise = null;

async function isPillowHelperAvailable() {
  if (pillowAvailablePromise) return pillowAvailablePromise;
  pillowAvailablePromise = (async () => {
    if (!(await fileExists(CLIP_IMAGE_PY))) return false;
    try {
      await execFileAsync('python3', ['-c', 'import PIL'], { timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  })();
  return pillowAvailablePromise;
}

async function runPillowHelper(args) {
  const { stdout } = await execFileAsync('python3', [CLIP_IMAGE_PY, ...args], {
    maxBuffer: 4 * 1024 * 1024,
  });
  return JSON.parse(String(stdout || '{}').trim());
}

function getGridCacheDir() {
  return path.resolve(process.cwd(), process.env.GRID_VISION_CACHE_DIR || './.cache/grid-vision');
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export async function getImageDimensions(imagePath) {
  if (await isPillowHelperAvailable()) {
    try {
      const info = await runPillowHelper(['dims', imagePath]);
      if (info?.width > 0 && info?.height > 0) {
        return { width: Number(info.width), height: Number(info.height) };
      }
    } catch {
      // fallback to sips
    }
  }
  const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', imagePath]);
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1] || 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1] || 0);
  if (!width || !height) {
    throw new Error(`无法读取图片尺寸：${imagePath}`);
  }
  return { width, height };
}

/**
 * 裁出高清局部区域（或整版）并叠加 0~1000 网格与半透明高亮候选框
 * @param {{
 *   imagePath: string,
 *   outPath: string,
 *   region?: number[]|null,
 *   maxWidth?: number,
 *   minWidth?: number,
 *   gridStep?: number,
 *   noGrid?: boolean,
 *   boxes?: Array<{ box: number[], color?: string, label?: string }>,
 *   quality?: number,
 *   alreadyEnhanced?: boolean,
 * }} params
 */
export async function renderRegionOverlay({
  imagePath,
  outPath,
  region = null,
  maxWidth = 1800,
  minWidth = 0,
  gridStep = 100,
  noGrid = false,
  boxes = [],
  quality = 86,
  alreadyEnhanced = false,
}) {
  const srcPath = alreadyEnhanced ? imagePath : (await ensureEnhancedScan(imagePath)).path;
  await ensureDir(path.dirname(outPath));

  if (await isPillowHelperAvailable()) {
    const args = [
      'overlay',
      srcPath,
      outPath,
      '--max-width',
      String(maxWidth),
      '--quality',
      String(quality),
      '--grid-step',
      String(gridStep),
    ];
    if (minWidth > 0) {
      args.push('--min-width', String(minWidth));
    }
    if (Array.isArray(region) && region.length === 4) {
      args.push('--region', normalizeBox2d(region).join(','));
    }
    if (noGrid) {
      args.push('--no-grid');
    }
    if (Array.isArray(boxes) && boxes.length > 0) {
      args.push('--boxes-json', JSON.stringify(boxes));
    }
    return runPillowHelper(args);
  }

  // Fallback without Pillow: crop with sips and overlay grid via Playwright
  let workPath = srcPath;
  let tmpCrop = '';
  if (Array.isArray(region) && region.length === 4) {
    tmpCrop = `${outPath}.region.tmp.jpg`;
    await cropNewsClip({
      imagePath: srcPath,
      box2d: region,
      outPath: tmpCrop,
      padX: 0,
      padY: 0,
      maxOutWidth: maxWidth,
    });
    workPath = tmpCrop;
  }
  const gridMap = await ensureGridOverlayImages([workPath], { maxWidth });
  const generated = gridMap.get(path.resolve(workPath)) || workPath;
  await fs.copyFile(generated, outPath);
  if (tmpCrop) {
    await fs.unlink(tmpCrop).catch(() => {});
  }
  return getImageDimensions(outPath);
}

/**
 * 批量为待定位版面生成带 0~1000 红色标尺网格的临时送检图（跳过已有且未过期的缓存）
 * @param {string[]} imagePaths
 * @param {{ maxWidth?: number }} options
 * @returns {Promise<Map<string, string>>} absImagePath -> gridFilePath
 */
export async function ensureGridOverlayImages(imagePaths, options = {}) {
  const maxWidth = Number(options.maxWidth) || Number(process.env.GRID_VISION_MAX_WIDTH) || 2200;
  const cacheDir = getGridCacheDir();
  await ensureDir(cacheDir);

  const uniqueAbsPaths = [...new Set((imagePaths || []).map((p) => path.resolve(p)))];
  const resultMap = new Map();
  const pending = [];

  for (const absPath of uniqueAbsPaths) {
    if (!(await fileExists(absPath))) continue;
    const enhanced = await ensureEnhancedScan(absPath);
    const stem = sanitizeFilename(path.basename(absPath, path.extname(absPath)));
    const gridPath = path.join(cacheDir, `${stem}_${maxWidth}_grid.jpg`);
    if (await fileExists(gridPath)) {
      const cacheStat = await fs.stat(gridPath);
      if (cacheStat.size > 0 && cacheStat.mtimeMs >= enhanced.mtimeMs) {
        resultMap.set(absPath, gridPath);
        continue;
      }
    }
    const resizedPath = path.join(cacheDir, `${stem}_${maxWidth}_raw.jpg`);
    pending.push({ absPath, sourcePath: enhanced.path, resizedPath, gridPath });
  }

  if (pending.length === 0) {
    return resultMap;
  }

  // Fast path: Python Pillow (tens of milliseconds per page, zero browser overhead)
  if (await isPillowHelperAvailable()) {
    await Promise.all(
      pending.map(async (item) => {
        await runPillowHelper([
          'overlay',
          item.sourcePath,
          item.gridPath,
          '--max-width',
          String(maxWidth),
          '--grid-step',
          '100',
          '--quality',
          '86',
        ]);
        resultMap.set(item.absPath, item.gridPath);
      })
    );
    return resultMap;
  }

  // Legacy fallback: sips + Playwright Chromium canvas
  for (const item of pending) {
    await execFileAsync('sips', [
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '84',
      '--resampleWidth',
      String(maxWidth),
      item.sourcePath,
      '--out',
      item.resizedPath,
    ]);
  }

  const browser = await launchHeadlessBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: maxWidth, height: 2200 } });
    for (const item of pending) {
      const rawB64 = (await fs.readFile(item.resizedPath)).toString('base64');
      const gridB64 = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('浏览器无法解码临时版面图'));
        });

        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);

        const drawLabel = (text, x, y) => {
          const metrics = ctx.measureText(text);
          const w = Math.ceil(metrics.width) + 8;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
          ctx.fillRect(x - w / 2, y - 14, w, 24);
          ctx.fillStyle = '#dc2626';
          ctx.fillText(text, x - metrics.width / 2, y + 6);
        };

        ctx.font = 'bold 22px sans-serif';
        for (let v = 100; v <= 900; v += 100) {
          const y = (v / 1000) * canvas.height;
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(220, 38, 38, 0.36)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(canvas.width, y);
          ctx.stroke();
          drawLabel(`y${v}`, 38, y);
          drawLabel(`y${v}`, canvas.width - 38, y);

          const x = (v / 1000) * canvas.width;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, canvas.height);
          ctx.stroke();
          drawLabel(`x${v}`, x, 18);
          drawLabel(`x${v}`, x, canvas.height - 14);
        }

        ctx.font = 'bold 19px sans-serif';
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.45)';
        ctx.lineWidth = 1.5;
        for (const edge of [50, 950]) {
          const ey = (edge / 1000) * canvas.height;
          ctx.beginPath();
          ctx.moveTo(0, ey);
          ctx.lineTo(canvas.width, ey);
          ctx.stroke();
          drawLabel(`y${edge}`, 36, ey);
          drawLabel(`y${edge}`, canvas.width - 36, ey);

          const ex = (edge / 1000) * canvas.width;
          ctx.beginPath();
          ctx.moveTo(ex, 0);
          ctx.lineTo(ex, canvas.height);
          ctx.stroke();
          drawLabel(`x${edge}`, ex, 42);
          drawLabel(`x${edge}`, ex, canvas.height - 38);
        }

        return canvas.toDataURL('image/jpeg', 0.86).split(',')[1];
      }, rawB64);

      await fs.writeFile(item.gridPath, Buffer.from(gridB64, 'base64'));
      await fs.unlink(item.resizedPath).catch(() => {});
      resultMap.set(item.absPath, item.gridPath);
    }
  } finally {
    await browser.close();
  }

  return resultMap;
}

/**
 * 规范化归一化矩形框 box_2d = [ymin, xmin, ymax, xmax]（0~1000 整数）
 * @param {number[]} box2d
 * @returns {number[]}
 */
export function normalizeBox2d(box2d) {
  if (!Array.isArray(box2d) || box2d.length !== 4) {
    throw new Error('无效的 box_2d 坐标数组');
  }
  const nums = box2d.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) {
    throw new Error('box_2d 包含非数字坐标');
  }
  let y1 = clamp(Math.round(Math.min(nums[0], nums[2])), 0, 1000);
  let x1 = clamp(Math.round(Math.min(nums[1], nums[3])), 0, 1000);
  let y2 = clamp(Math.round(Math.max(nums[0], nums[2])), 0, 1000);
  let x2 = clamp(Math.round(Math.max(nums[1], nums[3])), 0, 1000);
  if (x1 >= x2) x1 = Math.max(0, x2 - 1);
  if (y1 >= y2) y1 = Math.max(0, y2 - 1);
  return [y1, x1, y2, x2];
}

/**
 * 将局部视窗 region 内的 0~1000 坐标映射回全版 0~1000 坐标
 */
export function mapLocalToFull(region, localBox) {
  const [ry1, rx1, ry2, rx2] = normalizeBox2d(region);
  const rh = Math.max(1, ry2 - ry1);
  const rw = Math.max(1, rx2 - rx1);
  const [ly1, lx1, ly2, lx2] = normalizeBox2d(localBox);
  return normalizeBox2d([
    ry1 + (ly1 / 1000) * rh,
    rx1 + (lx1 / 1000) * rw,
    ry1 + (ly2 / 1000) * rh,
    rx1 + (lx2 / 1000) * rw,
  ]);
}

/**
 * 将全版 0~1000 坐标映射到局部视窗 region 内的 0~1000 坐标
 */
export function mapFullToLocal(region, fullBox) {
  const [ry1, rx1, ry2, rx2] = normalizeBox2d(region);
  const rh = Math.max(1, ry2 - ry1);
  const rw = Math.max(1, rx2 - rx1);
  const [y1, x1, y2, x2] = normalizeBox2d(fullBox);
  return normalizeBox2d([
    ((y1 - ry1) / rh) * 1000,
    ((x1 - rx1) / rw) * 1000,
    ((y2 - ry1) / rh) * 1000,
    ((x2 - rx1) / rw) * 1000,
  ]);
}

/**
 * 围绕候选框构建充足四周上下文的高清局部视窗（至少覆盖 46% 边长或目标跨度的 2.3 倍）
 */
export function buildContextRegion(box2d, options = {}) {
  const [y1, x1, y2, x2] = normalizeBox2d(box2d);
  const scale = Number(options.scale) > 0 ? Number(options.scale) : 1.15;
  const minHalf = Number(options.minHalf) > 0 ? Number(options.minHalf) : 230;
  const maxHalf = Number(options.maxHalf) > 0 ? Number(options.maxHalf) : 480;
  const w = Math.max(60, x2 - x1);
  const h = Math.max(60, y2 - y1);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const halfW = clamp(Math.max(w * scale, minHalf), minHalf, maxHalf);
  const halfH = clamp(Math.max(h * scale, minHalf), minHalf, maxHalf);
  let rx1 = Math.round(cx - halfW);
  let rx2 = Math.round(cx + halfW);
  let ry1 = Math.round(cy - halfH);
  let ry2 = Math.round(cy + halfH);
  if (rx1 < 0) {
    rx2 = Math.min(1000, rx2 - rx1);
    rx1 = 0;
  }
  if (rx2 > 1000) {
    rx1 = Math.max(0, rx1 - (rx2 - 1000));
    rx2 = 1000;
  }
  if (ry1 < 0) {
    ry2 = Math.min(1000, ry2 - ry1);
    ry1 = 0;
  }
  if (ry2 > 1000) {
    ry1 = Math.max(0, ry1 - (ry2 - 1000));
    ry2 = 1000;
  }
  return normalizeBox2d([ry1, rx1, ry2, rx2]);
}

/**
 * 计算「完整覆盖 + 宁大勿缺 + 目标居中」的安全裁切框：
 * - 始终完整包裹 coreBox 并在四周留出对称呼吸余量
 * - 柔和宽高比保护仅在两侧均可对称扩展的余量内生效，避免贴边时单侧过度外扩导致新闻偏心
 * - 触及版边时优先保证不切字（每侧 >= minSafePad 或至版边），并尽量收拢对侧余量维持居中平衡
 *
 * @param {number[]} coreBox - 精准定位到的目标新闻核心区 [cy1, cx1, cy2, cx2]
 * @param {{ imgWidth?: number, imgHeight?: number, marginRatio?: number, minPad?: number, maxPad?: number, minSafePad?: number }} options
 * @returns {{ frameBox: number[], coreInClip: number[], centerOffset: { x: number, y: number } }}
 */
export function computeCenteredCoverageBox(coreBox, options = {}) {
  const [cy1, cx1, cy2, cx2] = normalizeBox2d(coreBox);
  const imgW = Number(options.imgWidth) > 0 ? Number(options.imgWidth) : 1000;
  const imgH = Number(options.imgHeight) > 0 ? Number(options.imgHeight) : 1400;
  const marginRatio = Number(options.marginRatio) > 0 ? Number(options.marginRatio) : 0.16;
  const minPad = Number(options.minPad) > 0 ? Number(options.minPad) : 24;
  const maxPad = Number(options.maxPad) > 0 ? Number(options.maxPad) : 65;
  const minSafePad = Number(options.minSafePad) > 0 ? Number(options.minSafePad) : 18;

  const coreW = Math.max(20, cx2 - cx1);
  const coreH = Math.max(20, cy2 - cy1);
  const centerX = (cx1 + cx2) / 2;
  const centerY = (cy1 + cy2) / 2;

  let padX = clamp(Math.round(coreW * marginRatio), minPad, maxPad);
  let padY = clamp(Math.round(coreH * marginRatio), minPad, maxPad);

  // Soft aspect ratio guard ONLY within symmetric headroom available on both sides
  const maxSymPadX = Math.min(cx1, 1000 - cx2);
  const maxSymPadY = Math.min(cy1, 1000 - cy2);
  const basePixelW = (coreW + 2 * padX) * imgW;
  const basePixelH = (coreH + 2 * padY) * imgH;
  const ratio = basePixelW / Math.max(1, basePixelH);

  if (ratio < 0.42 && maxSymPadX > padX) {
    const desiredTotalW = (0.42 * basePixelH) / Math.max(1, imgW);
    const desiredPadX = Math.round((desiredTotalW - coreW) / 2);
    padX = clamp(desiredPadX, padX, Math.min(maxSymPadX, Math.max(padX + 60, 120)));
  } else if (ratio > 2.4 && maxSymPadY > padY) {
    const desiredTotalH = basePixelW / (2.4 * Math.max(1, imgH));
    const desiredPadY = Math.round((desiredTotalH - coreH) / 2);
    padY = clamp(desiredPadY, padY, Math.min(maxSymPadY, Math.max(padY + 60, 120)));
  }

  const resolveAxis = (c1, c2, pad) => {
    let a = c1 - pad;
    let b = c2 + pad;
    if (a < 0 && b > 1000) {
      return [0, 1000];
    }
    if (a < 0) {
      a = 0;
      const edgePad = c1 - a;
      // Balance the opposite side toward edgePad so the article stays centered, while never cutting below minSafePad
      const balancedOtherPad = clamp(Math.round(edgePad + 14), minSafePad, pad);
      b = Math.min(1000, c2 + balancedOtherPad);
    } else if (b > 1000) {
      b = 1000;
      const edgePad = b - c2;
      const balancedOtherPad = clamp(Math.round(edgePad + 14), minSafePad, pad);
      a = Math.max(0, c1 - balancedOtherPad);
    }
    return [Math.round(a), Math.round(b)];
  };

  const [fx1, fx2] = resolveAxis(cx1, cx2, padX);
  const [fy1, fy2] = resolveAxis(cy1, cy2, padY);
  const frameBox = normalizeBox2d([fy1, fx1, fy2, fx2]);
  const coreInClip = mapFullToLocal(frameBox, [cy1, cx1, cy2, cx2]);
  const coreCenterInClipX = (coreInClip[1] + coreInClip[3]) / 2;
  const coreCenterInClipY = (coreInClip[0] + coreInClip[2]) / 2;

  return {
    frameBox,
    coreInClip,
    centerOffset: {
      x: Math.round(coreCenterInClipX - 500),
      y: Math.round(coreCenterInClipY - 500),
    },
  };
}

/**
 * 针对民国竖排报纸的几何护栏：结合标题锚点 headlineBox 与同页邻条 peerBoxes 纠正偏框
 * @param {number[]} box2d - [ymin, xmin, ymax, xmax]
 * @param {number[]|null|undefined} headlineBox - [hy1, hx1, hy2, hx2]
 * @param {number[][]} peerBoxes - 同页其他条目的 [ymin, xmin, ymax, xmax]
 * @returns {number[]} [y1, x1, y2, x2]
 */
export function refineVerticalNewsBox(box2d, headlineBox, peerBoxes = []) {
  if (!Array.isArray(box2d) || box2d.length !== 4) return box2d;
  const nums = box2d.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return box2d;

  let y1 = clamp(Math.round(Math.min(nums[0], nums[2])), 0, 1000);
  let x1 = clamp(Math.round(Math.min(nums[1], nums[3])), 0, 1000);
  let y2 = clamp(Math.round(Math.max(nums[0], nums[2])), 0, 1000);
  let x2 = clamp(Math.round(Math.max(nums[1], nums[3])), 0, 1000);

  if (!Array.isArray(headlineBox) || headlineBox.length !== 4) {
    return [y1, x1, y2, x2];
  }
  const hNums = headlineBox.map((n) => Number(n));
  if (hNums.some((n) => !Number.isFinite(n))) {
    return [y1, x1, y2, x2];
  }

  const hy1 = clamp(Math.round(Math.min(hNums[0], hNums[2])), 0, 1000);
  const hx1 = clamp(Math.round(Math.min(hNums[1], hNums[3])), 0, 1000);
  const hy2 = clamp(Math.round(Math.max(hNums[0], hNums[2])), 0, 1000);
  const hx2 = clamp(Math.round(Math.max(hNums[1], hNums[3])), 0, 1000);

  const hHeight = hy2 - hy1;
  const hWidth = hx2 - hx1;
  if (hHeight <= 0 || hWidth <= 0 || hHeight < hWidth * 1.15) {
    return [y1, x1, y2, x2];
  }

  if (x2 > hx2 + 25) {
    x2 = Math.min(1000, hx2 + 10);
  }
  y1 = Math.min(y1, hy1);
  y2 = Math.max(y2, hy2);
  if (hx1 - x1 < 55) {
    x1 = Math.max(0, hx1 - Math.max(115, Math.round(hWidth * 1.8)));
    if (Array.isArray(peerBoxes)) {
      for (const peer of peerBoxes) {
        if (!Array.isArray(peer) || peer.length !== 4) continue;
        const pNums = peer.map((n) => Number(n));
        if (pNums.some((n) => !Number.isFinite(n))) continue;
        const py1 = Math.min(pNums[0], pNums[2]);
        const py2 = Math.max(pNums[0], pNums[2]);
        const px2 = Math.round(Math.max(pNums[1], pNums[3]));
        const overlapY = Math.min(y2, py2) - Math.max(y1, py1);
        if (overlapY > 40 && px2 <= hx1) {
          x1 = Math.max(x1, px2 + 4);
        }
      }
    }
  }

  x1 = clamp(Math.round(x1), 0, 1000);
  x2 = clamp(Math.round(x2), 0, 1000);
  if (x1 >= x2) x1 = Math.max(0, x2 - 1);
  if (y1 >= y2) y1 = Math.max(0, y2 - 1);

  return [y1, x1, y2, x2];
}

/**
 * 根据自检模型返回的 missing / extra 千分比确定性修正 box_2d（保留兼容导出）
 */
export function applyClipAdjustments(box2d, missing = {}, extra = {}, options = {}) {
  const [y1, x1, y2, x2] = normalizeBox2d(box2d);
  const maxInput = Number(options.maxInput) || 300;
  const maxStep = Number(options.maxStep) || 120;
  const minDelta = Number(options.minDelta) || 12;
  const minSpan = Number(options.minSpan) || 20;
  const missingScale = Number(options.missingScale) > 0 ? Number(options.missingScale) : 1;
  const extraScale = Number(options.extraScale) > 0 ? Number(options.extraScale) : 1;

  const clampRatio = (val, scale = 1) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return clamp(Math.round(n * scale), 0, maxInput);
  };

  const clampedMissing = {
    left: clampRatio(missing?.left, missingScale),
    right: clampRatio(missing?.right, missingScale),
    top: clampRatio(missing?.top, missingScale),
    bottom: clampRatio(missing?.bottom, missingScale),
  };
  const clampedExtra = {
    left: clampRatio(extra?.left, extraScale),
    right: clampRatio(extra?.right, extraScale),
    top: clampRatio(extra?.top, extraScale),
    bottom: clampRatio(extra?.bottom, extraScale),
  };

  const clampStep = (delta) => clamp(Math.round(delta), -maxStep, maxStep);

  const dTop = clampStep(-clampedMissing.top + clampedExtra.top);
  const dLeft = clampStep(-clampedMissing.left + clampedExtra.left);
  const dBottom = clampStep(clampedMissing.bottom - clampedExtra.bottom);
  const dRight = clampStep(clampedMissing.right - clampedExtra.right);

  let ny1 = clamp(y1 + dTop, 0, 1000);
  let nx1 = clamp(x1 + dLeft, 0, 1000);
  let ny2 = clamp(y2 + dBottom, 0, 1000);
  let nx2 = clamp(x2 + dRight, 0, 1000);

  if (ny2 - ny1 < minSpan) {
    ny1 = y1;
    ny2 = y2;
  }
  if (nx2 - nx1 < minSpan) {
    nx1 = x1;
    nx2 = x2;
  }

  const deltas = {
    top: ny1 - y1,
    left: nx1 - x1,
    bottom: ny2 - y2,
    right: nx2 - x2,
  };
  const maxDelta = Math.max(
    Math.abs(deltas.top),
    Math.abs(deltas.left),
    Math.abs(deltas.bottom),
    Math.abs(deltas.right)
  );
  const stepTotal =
    Math.abs(deltas.top) + Math.abs(deltas.left) + Math.abs(deltas.bottom) + Math.abs(deltas.right);

  return {
    box2d: [ny1, nx1, ny2, nx2],
    deltas,
    maxDelta,
    stepTotal,
    converged: maxDelta < minDelta,
    missing: clampedMissing,
    extra: clampedExtra,
  };
}

/**
 * 根据归一化坐标 box_2d = [ymin, xmin, ymax, xmax]（0~1000）从干净高清原图裁剪新闻块截图
 */
export async function cropNewsClip({
  imagePath,
  box2d,
  outPath,
  padX,
  padY,
  padLeft = 32,
  padRight = 14,
  padTop = 14,
  padBottom = 26,
  maxOutWidth = 1400,
  alreadyEnhanced = false,
}) {
  if (!Array.isArray(box2d) || box2d.length !== 4) {
    throw new Error('无效的 box_2d 坐标数组');
  }
  const nums = box2d.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) {
    throw new Error('box_2d 包含非数字坐标');
  }

  const rawY1 = clamp(Math.min(nums[0], nums[2]), 0, 1000);
  const rawX1 = clamp(Math.min(nums[1], nums[3]), 0, 1000);
  const rawY2 = clamp(Math.max(nums[0], nums[2]), 0, 1000);
  const rawX2 = clamp(Math.max(nums[1], nums[3]), 0, 1000);

  if (rawY2 - rawY1 < 15 || rawX2 - rawX1 < 15) {
    throw new Error(`box_2d 区域过小或无效: [${nums.join(',')}]`);
  }

  const effPadLeft = padX !== undefined ? padX : padLeft;
  const effPadRight = padX !== undefined ? padX : padRight;
  const effPadTop = padY !== undefined ? padY : padTop;
  const effPadBottom = padY !== undefined ? padY : padBottom;

  const y1 = Math.max(0, rawY1 - effPadTop);
  const x1 = Math.max(0, rawX1 - effPadLeft);
  const y2 = Math.min(1000, rawY2 + effPadBottom);
  const x2 = Math.min(1000, rawX2 + effPadRight);

  const cropSourcePath = alreadyEnhanced ? imagePath : (await ensureEnhancedScan(imagePath)).path;
  await ensureDir(path.dirname(outPath));

  if (await isPillowHelperAvailable()) {
    const info = await runPillowHelper([
      'crop',
      cropSourcePath,
      outPath,
      '--box',
      [y1, x1, y2, x2].join(','),
      '--max-width',
      String(maxOutWidth),
      '--quality',
      '88',
    ]);
    return {
      clipPath: outPath,
      width: Number(info.width) || 0,
      height: Number(info.height) || 0,
      box2d: [Math.round(y1), Math.round(x1), Math.round(y2), Math.round(x2)],
    };
  }

  const { width: W, height: H } = await getImageDimensions(cropSourcePath);
  const px = Math.max(0, Math.min(W - 40, Math.round((x1 / 1000) * W)));
  const py = Math.max(0, Math.min(H - 40, Math.round((y1 / 1000) * H)));
  const pw = Math.min(W - px, Math.max(40, Math.round(((x2 - x1) / 1000) * W)));
  const ph = Math.min(H - py, Math.max(40, Math.round(((y2 - y1) / 1000) * H)));

  await execFileAsync('sips', [
    '-s',
    'format',
    'jpeg',
    '-s',
    'formatOptions',
    '86',
    '-c',
    String(ph),
    String(pw),
    '--cropOffset',
    String(py),
    String(px),
    cropSourcePath,
    '--out',
    outPath,
  ]);

  let finalW = pw;
  let finalH = ph;
  if (pw > maxOutWidth) {
    await execFileAsync('sips', [
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '86',
      '--resampleWidth',
      String(maxOutWidth),
      outPath,
      '--out',
      outPath,
    ]);
    const dims = await getImageDimensions(outPath);
    finalW = dims.width;
    finalH = dims.height;
  }

  return {
    clipPath: outPath,
    width: finalW,
    height: finalH,
    box2d: [Math.round(y1), Math.round(x1), Math.round(y2), Math.round(x2)],
  };
}
