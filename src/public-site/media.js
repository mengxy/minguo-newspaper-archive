import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureEnhancedScan } from '../image-enhance.js';
import { ensureDir, fileExists } from '../utils.js';

const execFileAsync = promisify(execFile);

let cwebpPromise = null;
let sipsPromise = null;

async function hasCwebp() {
  if (!cwebpPromise) {
    cwebpPromise = execFileAsync('cwebp', ['-version'])
      .then(() => true)
      .catch(() => false);
  }
  return cwebpPromise;
}

async function hasSips() {
  if (!sipsPromise) {
    sipsPromise = execFileAsync('sips', ['--help'])
      .then(() => true)
      .catch(() => false);
  }
  return sipsPromise;
}

/**
 * 纯 JS 解析 WebP / JPEG / PNG 二进制头获取精确像素宽高（用于防止页面 CLS 布局抖动）
 */
export function readImageDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    return null;
  }

  // PNG: IHDR chunk at offset 16
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunkType = buffer.subarray(12, 16).toString('ascii');
    if (chunkType === 'VP8X' && buffer.length >= 30) {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
      return { width, height };
    }
    if (chunkType === 'VP8 ' && buffer.length >= 30) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      return { width, height };
    }
    if (chunkType === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  // JPEG: 扫描 SOF 帧头获取精确尺寸
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (offset + 4 > buffer.length) break;
      const segLen = buffer.readUInt16BE(offset + 2);
      if (segLen < 2) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 9 <= buffer.length) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + segLen;
    }
  }

  return null;
}

async function generateVariant({
  sourcePath,
  sourceMtimeMs,
  destStemPath,
  targetWidth,
  quality,
  noUpscale = false,
}) {
  let effectiveWidth = targetWidth;
  if (noUpscale && targetWidth) {
    try {
      const srcBuf = await fs.readFile(sourcePath);
      const srcDims = readImageDimensions(srcBuf);
      if (srcDims && srcDims.width > 0 && srcDims.width <= targetWidth) {
        effectiveWidth = null;
      }
    } catch {
      // ignore dimension probe failure
    }
  }

  const useWebp = await hasCwebp();
  if (useWebp) {
    const webpPath = `${destStemPath}.webp`;
    let needsBuild = true;
    if (await fileExists(webpPath)) {
      const st = await fs.stat(webpPath);
      if (st.size > 0 && st.mtimeMs >= sourceMtimeMs) {
        needsBuild = false;
      }
    }
    if (needsBuild) {
      await ensureDir(path.dirname(webpPath));
      try {
        const cwebpArgs = effectiveWidth
          ? ['-resize', String(effectiveWidth), '0']
          : [];
        cwebpArgs.push('-q', String(quality), '-mt', '-quiet', sourcePath, '-o', webpPath);
        await execFileAsync('cwebp', cwebpArgs);
      } catch {
        // 如果 cwebp 因特定输入格式失败则自动回退到 sips 或复制
        await fs.rm(webpPath, { force: true }).catch(() => {});
      }
    }
    if (await fileExists(webpPath)) {
      const buf = await fs.readFile(webpPath);
      const dims = readImageDimensions(buf);
      return { filePath: webpPath, bytes: buf.length, dims };
    }
  }

  const useSips = await hasSips();
  if (useSips) {
    const jpgPath = `${destStemPath}.jpg`;
    let needsBuild = true;
    if (await fileExists(jpgPath)) {
      const st = await fs.stat(jpgPath);
      if (st.size > 0 && st.mtimeMs >= sourceMtimeMs) {
        needsBuild = false;
      }
    }
    if (needsBuild) {
      await ensureDir(path.dirname(jpgPath));
      const sipsArgs = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality)];
      if (effectiveWidth) {
        sipsArgs.push('--resampleWidth', String(effectiveWidth));
      }
      sipsArgs.push(sourcePath, '--out', jpgPath);
      await execFileAsync('sips', sipsArgs);
    }
    if (await fileExists(jpgPath)) {
      const buf = await fs.readFile(jpgPath);
      const dims = readImageDimensions(buf);
      return { filePath: jpgPath, bytes: buf.length, dims };
    }
  }

  const origExt = path.extname(sourcePath) || '.jpg';
  const fallbackPath = `${destStemPath}${origExt}`;
  await ensureDir(path.dirname(fallbackPath));
  if (!(await fileExists(fallbackPath))) {
    await fs.copyFile(sourcePath, fallbackPath);
  }
  const buf = await fs.readFile(fallbackPath);
  return { filePath: fallbackPath, bytes: buf.length, dims: readImageDimensions(buf) };
}

/**
 * 为单张高清扫描原图按需增量生成轻量 WebP 缩略图 (480px) 与高速阅览图 (1280px)
 */
export async function ensureOptimizedMedia(
  sourcePath,
  outputBasename,
  cacheDir,
  mediaUrlPrefix = '/media'
) {
  const enhanced = await ensureEnhancedScan(sourcePath);
  const effectiveSource = enhanced.path;
  const effectiveMtimeMs = enhanced.mtimeMs;
  const stem = path.basename(outputBasename, path.extname(outputBasename));
  const thumbDir = path.join(cacheDir, 'thumb');
  const viewDir = path.join(cacheDir, 'view');

  const [thumb, view] = await Promise.all([
    generateVariant({
      sourcePath: effectiveSource,
      sourceMtimeMs: effectiveMtimeMs,
      destStemPath: path.join(thumbDir, stem),
      targetWidth: 480,
      quality: 76,
    }),
    generateVariant({
      sourcePath: effectiveSource,
      sourceMtimeMs: effectiveMtimeMs,
      destStemPath: path.join(viewDir, stem),
      targetWidth: 1280,
      quality: 82,
    }),
  ]);

  const thumbFilename = path.basename(thumb.filePath);
  const viewFilename = path.basename(view.filePath);
  const prefix = mediaUrlPrefix.replace(/\/+$/, '');

  return {
    thumbPath: thumb.filePath,
    thumbFilename,
    thumbUrl: `${prefix}/thumb/${encodeURIComponent(thumbFilename)}`,
    thumbWidth: thumb.dims?.width || 480,
    thumbHeight: thumb.dims?.height || 680,
    thumbBytes: thumb.bytes,
    viewPath: view.filePath,
    viewFilename,
    viewUrl: `${prefix}/view/${encodeURIComponent(viewFilename)}`,
    viewWidth: view.dims?.width || 1280,
    viewHeight: view.dims?.height || 1820,
    viewBytes: view.bytes,
  };
}

/**
 * 将当日小红书 3:4 封面图 (PNG) 增量转为轻量 WebP（存入 cacheDir/cover/）
 */
export async function ensureOptimizedCover(
  sourcePath,
  date,
  cacheDir,
  mediaUrlPrefix = '/media'
) {
  const sourceStat = await fs.stat(sourcePath);
  const coverDir = path.join(cacheDir, 'cover');
  const stem = `${date}_xhs_cover`;
  const variant = await generateVariant({
    sourcePath,
    sourceMtimeMs: sourceStat.mtimeMs,
    destStemPath: path.join(coverDir, stem),
    targetWidth: 1200,
    quality: 88,
  });
  const coverFilename = path.basename(variant.filePath);
  const prefix = mediaUrlPrefix.replace(/\/+$/, '');
  return {
    coverPath: variant.filePath,
    coverFilename,
    coverUrl: `${prefix}/cover/${encodeURIComponent(coverFilename)}`,
    width: variant.dims?.width || 1200,
    height: variant.dims?.height || 1600,
    bytes: variant.bytes,
  };
}

/**
 * 将单条新闻块裁剪原图增量转为 WebP（不放大已有小图，存入 cacheDir/clips/<date>/）
 */
export async function ensureOptimizedClip(
  sourcePath,
  date,
  clipFilename,
  cacheDir,
  mediaUrlPrefix = '/media'
) {
  const enhanced = await ensureEnhancedScan(sourcePath);
  const stem = path.basename(clipFilename, path.extname(clipFilename));
  const clipDir = path.join(cacheDir, 'clips', date);
  const variant = await generateVariant({
    sourcePath: enhanced.path,
    sourceMtimeMs: enhanced.mtimeMs,
    destStemPath: path.join(clipDir, stem),
    targetWidth: 960,
    quality: 84,
    noUpscale: true,
  });
  const outFilename = path.basename(variant.filePath);
  const prefix = mediaUrlPrefix.replace(/\/+$/, '');
  return {
    clipPath: variant.filePath,
    clipFilename: outFilename,
    clipUrl: `${prefix}/clips/${encodeURIComponent(date)}/${encodeURIComponent(outFilename)}`,
    width: variant.dims?.width || 600,
    height: variant.dims?.height || 600,
    bytes: variant.bytes,
  };
}

/**
 * 将小红书 3:4 切片图文卡 (PNG) 增量转为 WebP（存入 cacheDir/xhs-cards/<date>/）
 */
export async function ensureOptimizedXhsCard(
  sourcePath,
  date,
  cardFilename,
  cacheDir,
  mediaUrlPrefix = '/media'
) {
  const sourceStat = await fs.stat(sourcePath);
  const stem = path.basename(cardFilename, path.extname(cardFilename));
  const cardDir = path.join(cacheDir, 'xhs-cards', date);
  const variant = await generateVariant({
    sourcePath,
    sourceMtimeMs: sourceStat.mtimeMs,
    destStemPath: path.join(cardDir, stem),
    targetWidth: 1200,
    quality: 86,
    noUpscale: true,
  });
  const outFilename = path.basename(variant.filePath);
  const prefix = mediaUrlPrefix.replace(/\/+$/, '');
  return {
    cardPath: variant.filePath,
    cardFilename: outFilename,
    cardUrl: `${prefix}/xhs-cards/${encodeURIComponent(date)}/${encodeURIComponent(outFilename)}`,
    width: variant.dims?.width || 1200,
    height: variant.dims?.height || 1600,
    bytes: variant.bytes,
  };
}
