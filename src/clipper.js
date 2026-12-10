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
  const maxWidth = Number(options.maxWidth) || 1400;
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
 * 根据归一化坐标 box_2d = [ymin, xmin, ymax, xmax]（0~1000）从干净高清原图裁剪新闻块截图
 */
export async function cropNewsClip({
  imagePath,
  box2d,
  outPath,
  padX = 24,
  padY = 16,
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

  const y1 = Math.max(0, rawY1 - padY);
  const x1 = Math.max(0, rawX1 - padX);
  const y2 = Math.min(1000, rawY2 + padY);
  const x2 = Math.min(1000, rawX2 + padX);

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
