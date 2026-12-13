/**
 * 新闻块定位与高清裁剪模块（clipper）：
 * - ensureGridOverlayImages: 为送往多模态模型的临时缩放图叠加 0~1000 红色标尺与边栏辅助线（缓存于 .cache/grid-vision/，绝不污染原图）
 * - cropNewsClip: 按模型返回的归一化 box_2d = [ymin, xmin, ymax, xmax] 从原始高清影印图中无损裁出独立新闻块截图
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchHeadlessBrowser } from './browser-launch.js';
import { ensureEnhancedScan } from './image-enhance.js';
import { ensureDir, fileExists, sanitizeFilename } from './utils.js';

const execFileAsync = promisify(execFile);

function getGridCacheDir() {
  return path.resolve(process.cwd(), process.env.GRID_VISION_CACHE_DIR || './.cache/grid-vision');
}

async function getImageDimensions(imagePath) {
  const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', imagePath]);
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1] || 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1] || 0);
  if (!width || !height) {
    throw new Error(`无法读取图片尺寸：${imagePath}`);
  }
  return { width, height };
}

/**
 * 批量为待定位版面生成带 0~1000 红色标尺网格的临时送检图（跳过已有且未过期的缓存）
 * @param {string[]} imagePaths
 * @param {{ maxWidth?: number }} options
 * @returns {Promise<Map<string, string>>} absImagePath -> gridFilePath
 */
export async function ensureGridOverlayImages(imagePaths, options = {}) {
  const maxWidth = Number(options.maxWidth) || Number(process.env.GRID_VISION_MAX_WIDTH) || 1800;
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

        // 在左右/上下靠边位置（50 与 950）增加虚线刻度，方便精准定位贴近版边的竖排大标题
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

  let y1 = Math.max(0, Math.min(1000, Math.round(Math.min(nums[0], nums[2]))));
  let x1 = Math.max(0, Math.min(1000, Math.round(Math.min(nums[1], nums[3]))));
  let y2 = Math.max(0, Math.min(1000, Math.round(Math.max(nums[0], nums[2]))));
  let x2 = Math.max(0, Math.min(1000, Math.round(Math.max(nums[1], nums[3]))));

  if (!Array.isArray(headlineBox) || headlineBox.length !== 4) {
    return [y1, x1, y2, x2];
  }
  const hNums = headlineBox.map((n) => Number(n));
  if (hNums.some((n) => !Number.isFinite(n))) {
    return [y1, x1, y2, x2];
  }

  const hy1 = Math.max(0, Math.min(1000, Math.round(Math.min(hNums[0], hNums[2]))));
  const hx1 = Math.max(0, Math.min(1000, Math.round(Math.min(hNums[1], hNums[3]))));
  const hy2 = Math.max(0, Math.min(1000, Math.round(Math.max(hNums[0], hNums[2]))));
  const hx2 = Math.max(0, Math.min(1000, Math.round(Math.max(hNums[1], hNums[3]))));

  const hHeight = hy2 - hy1;
  const hWidth = hx2 - hx1;
  if (hHeight <= 0 || hWidth <= 0 || hHeight < hWidth * 1.15) {
    return [y1, x1, y2, x2];
  }

  // a) 右界纠偏
  if (x2 > hx2 + 25) {
    x2 = Math.min(1000, hx2 + 10);
  }
  // b) y 包住标题
  y1 = Math.min(y1, hy1);
  y2 = Math.max(y2, hy2);
  // c) 左界保底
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

  x1 = Math.max(0, Math.min(1000, Math.round(x1)));
  x2 = Math.max(0, Math.min(1000, Math.round(x2)));
  if (x1 >= x2) x1 = Math.max(0, x2 - 1);
  if (y1 >= y2) y1 = Math.max(0, y2 - 1);

  return [y1, x1, y2, x2];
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
  let y1 = Math.max(0, Math.min(1000, Math.round(Math.min(nums[0], nums[2]))));
  let x1 = Math.max(0, Math.min(1000, Math.round(Math.min(nums[1], nums[3]))));
  let y2 = Math.max(0, Math.min(1000, Math.round(Math.max(nums[0], nums[2]))));
  let x2 = Math.max(0, Math.min(1000, Math.round(Math.max(nums[1], nums[3]))));
  if (x1 >= x2) x1 = Math.max(0, x2 - 1);
  if (y1 >= y2) y1 = Math.max(0, y2 - 1);
  return [y1, x1, y2, x2];
}

/**
 * 根据自检模型返回的 missing / extra 千分比确定性修正 box_2d
 * @param {number[]} box2d - [y1, x1, y2, x2]
 * @param {{ left?: number, right?: number, top?: number, bottom?: number }} missing
 * @param {{ left?: number, right?: number, top?: number, bottom?: number }} extra
 * @param {{ maxInput?: number, maxStep?: number, minDelta?: number, minSpan?: number, missingScale?: number, extraScale?: number }} options
 */
export function applyClipAdjustments(box2d, missing = {}, extra = {}, options = {}) {
  const [y1, x1, y2, x2] = normalizeBox2d(box2d);
  const maxInput = Number(options.maxInput) || 300;
  const maxStep = Number(options.maxStep) || 120;
  const minDelta = Number(options.minDelta) || 12;
  const minSpan = Number(options.minSpan) || 20;
  // 模型在局部切片上判断「还缺多少」普遍偏保守（实测差约 2 倍），此处做放大；
  // 「混入了多少」相对可靠，保守放大，避免一刀切掉正文。
  const missingScale = Number(options.missingScale) > 0 ? Number(options.missingScale) : 1;
  const extraScale = Number(options.extraScale) > 0 ? Number(options.extraScale) : 1;

  const clampRatio = (val, scale = 1) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(maxInput, Math.round(n * scale)));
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

  const clampStep = (delta) => Math.max(-maxStep, Math.min(maxStep, Math.round(delta)));

  const dTop = clampStep(-clampedMissing.top + clampedExtra.top);
  const dLeft = clampStep(-clampedMissing.left + clampedExtra.left);
  const dBottom = clampStep(clampedMissing.bottom - clampedExtra.bottom);
  const dRight = clampStep(clampedMissing.right - clampedExtra.right);

  let ny1 = Math.max(0, Math.min(1000, y1 + dTop));
  let nx1 = Math.max(0, Math.min(1000, x1 + dLeft));
  let ny2 = Math.max(0, Math.min(1000, y2 + dBottom));
  let nx2 = Math.max(0, Math.min(1000, x2 + dRight));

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
}) {
  if (!Array.isArray(box2d) || box2d.length !== 4) {
    throw new Error('无效的 box_2d 坐标数组');
  }
  const nums = box2d.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) {
    throw new Error('box_2d 包含非数字坐标');
  }

  const rawY1 = Math.max(0, Math.min(1000, Math.min(nums[0], nums[2])));
  const rawX1 = Math.max(0, Math.min(1000, Math.min(nums[1], nums[3])));
  const rawY2 = Math.max(0, Math.min(1000, Math.max(nums[0], nums[2])));
  const rawX2 = Math.max(0, Math.min(1000, Math.max(nums[1], nums[3])));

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

  const enhanced = await ensureEnhancedScan(imagePath);
  const cropSourcePath = enhanced.path;

  const { width: W, height: H } = await getImageDimensions(cropSourcePath);
  const px = Math.max(0, Math.min(W - 40, Math.round((x1 / 1000) * W)));
  const py = Math.max(0, Math.min(H - 40, Math.round((y1 / 1000) * H)));
  const pw = Math.min(W - px, Math.max(40, Math.round(((x2 - x1) / 1000) * W)));
  const ph = Math.min(H - py, Math.max(40, Math.round(((y2 - y1) / 1000) * H)));

  await ensureDir(path.dirname(outPath));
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
