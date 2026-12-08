import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const execFileAsync = promisify(execFile);

const TARGET_URL = process.env.DEMO_URL || 'http://127.0.0.1:8787/';
const OUT_DIR = path.resolve(process.cwd(), 'output/flow-demo');
const TMP_VIDEO_DIR = path.resolve(process.cwd(), 'tmp/demo-video');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function recordVariant({ withSubtitles, outputFilename }) {
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.mkdir(TMP_VIDEO_DIR, { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
    recordVideo: {
      dir: TMP_VIDEO_DIR,
      size: { width: 1600, height: 900 },
    },
  });

  const page = await context.newPage();
  const contextCreatedAt = Date.now();
  const video = page.video();

  await page.goto(TARGET_URL, { waitUntil: 'networkidle' });
  await page.waitForSelector('.prov-path[data-adcode="440000"]');
  await sleep(300);

  // Align viewport cleanly to the workbench controls + full map canvas + sidebar
  await page.evaluate((showSub) => {
    const ctrl = document.querySelector('.map-controls');
    const cTop = ctrl.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, Math.round(cTop - 12)));

    if (showSub) {
      const sub = document.createElement('div');
      sub.id = 'demoSubBar';
      sub.style.cssText = [
        'position:fixed',
        'left:50%',
        'bottom:22px',
        'transform:translateX(-50%)',
        'z-index:9999',
        'background:rgba(28,25,23,0.88)',
        'color:#FAF7F0',
        'border-left:4px solid #9B2226',
        'border-top:1px solid rgba(250,247,240,0.22)',
        'border-right:1px solid rgba(250,247,240,0.22)',
        'border-bottom:1px solid rgba(250,247,240,0.22)',
        'padding:9px 22px',
        'font-family:"Songti SC","STSong","PingFang SC",serif',
        'font-size:21px',
        'font-weight:700',
        'letter-spacing:0.6px',
        'box-shadow:0 8px 24px rgba(0,0,0,0.32)',
        'white-space:nowrap',
        'opacity:0',
        'transition:opacity 0.28s ease',
        'pointer-events:none',
      ].join(';');
      document.body.appendChild(sub);
    }

    window.__setDemoSub = (text) => {
      const el = document.getElementById('demoSubBar');
      if (!el) return;
      if (!text) {
        el.style.opacity = '0';
      } else {
        el.textContent = text;
        el.style.opacity = '1';
      }
    };

    window.__smoothZoomToBases = (durationMs) =>
      new Promise((resolve) => {
        const startZ = 1.42;
        const startX = -222;
        const startY = -133;
        const endZ = 2.55;
        const endX = -556;
        const endY = -446;
        const svg = document.getElementById('chinaMapSvg');
        const vp = document.getElementById('mapViewport');
        const layerPref = document.getElementById('layerPrefectures');
        const layerDRiv = document.getElementById('layerDetailRivers');
        const layerMtn = document.getElementById('layerMountains');
        const layerTowns = document.getElementById('layerDetailTowns');
        const layerBases = document.getElementById('layerBaseAreas');
        const t0 = performance.now();

        function step(now) {
          const rawT = Math.min(1, (now - t0) / durationMs);
          const ease =
            rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
          const z = startZ + (endZ - startZ) * ease;
          const px = startX + (endX - startX) * ease;
          const py = startY + (endY - startY) * ease;
          const tx = 500 - 500 * z + px;
          const ty = 410 - 410 * z + py;
          vp.setAttribute(
            'transform',
            `translate(${tx.toFixed(1)},${ty.toFixed(1)}) scale(${z.toFixed(3)})`
          );
          const isDetail = z >= 1.85;
          svg.classList.toggle('zoom-detail', isDetail);
          if (isDetail) {
            layerPref.style.display = '';
            layerDRiv.style.display = '';
            layerMtn.style.display = '';
            layerTowns.style.display = '';
          }
          const eScale = isDetail ? 0.65 : 0.92;
          const emblems = layerBases.querySelectorAll('.base-emblem');
          for (let i = 0; i < emblems.length; i++) {
            const em = emblems[i];
            em.setAttribute(
              'transform',
              `translate(${em.getAttribute('data-cx')},${em.getAttribute('data-cy')}) scale(${eScale})`
            );
          }
          if (rawT < 1) {
            requestAnimationFrame(step);
          } else {
            resolve();
          }
        }
        requestAnimationFrame(step);
      });
  }, withSubtitles);

  await sleep(150);
  const tStart = Date.now();
  const trimSec = ((tStart - contextCreatedAt) / 1000).toFixed(2);

  async function at(targetSec, fn) {
    const waitMs = tStart + targetSec * 1000 - Date.now();
    if (waitMs > 0) await sleep(waitMs);
    await fn();
  }

  // 0.0s: Subtitle 1 on 1926-12-07 daily mode
  await at(0.0, () =>
    page.evaluate(() => window.__setDemoSub('百年前的今天，中国正处于怎样的割据战局？'))
  );

  // 1.2s - 2.8s: Hover Zhang Zongchang card to highlight 济南 → 蚌埠 route
  await at(1.2, () =>
    page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#eventsList .ev-card'));
      const target =
        cards.find((c) => c.textContent.includes('张宗昌') || c.textContent.includes('蚌埠')) ||
        cards[0];
      if (target) {
        target.classList.add('highlighted');
        target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      }
    })
  );
  await at(2.8, () =>
    page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#eventsList .ev-card'));
      cards.forEach((c) => {
        c.classList.remove('highlighted');
        c.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      });
    })
  );

  // 3.5s: Subtitle 2 + switch to Northern Expedition timeline mode
  await at(3.5, async () => {
    await page.evaluate(() =>
      window.__setDemoSub('左图右史——一边读百年前原报头版，一边拖动时间轴推演北伐风云。')
    );
    await page.click('#modeEraBtn');
  });

  const stageSchedule = [
    [4.4, 2], // 1926-12-05
    [5.2, 3], // 1927-03-24 攻克沪宁
    [6.0, 4], // 1927-04-18 宁汉分裂
    [6.9, 6], // 1927-11-21 工农武装割据初兴
    [8.1, 9], // 1928-12-29 东北易帜 · 形式统一与南方星火
  ];
  for (const [sec, stageIdx] of stageSchedule) {
    await at(sec, () =>
      page.evaluate((idx) => {
        const slider = document.getElementById('tlSlider');
        slider.value = String(idx);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }, stageIdx)
    );
  }

  // 9.2s: Subtitle 3 + smooth zoom into 根据地详图 (2.55x)
  await at(9.2, async () => {
    await page.evaluate(() =>
      window.__setDemoSub('从群雄并立到东北易帜，再一键放大进入根据地县域详图。')
    );
    await page.evaluate(() => window.__smoothZoomToBases(1350));
    await page.click('#viewBasesBtn');
  });

  // 11.2s: Click ccp legend pill to spotlight all 6 county-level base areas
  await at(11.2, () => page.click('#factionPills .fac-pill[data-fac="ccp"]'));

  // 12.4s: Restore full blue-and-red contrast + Subtitle 4 + hover Jinggangshan chip
  await at(12.4, async () => {
    await page.click('#factionPills .fac-pill[data-fac="ccp"]');
    await page.evaluate(() =>
      window.__setDemoSub('真实县界、山川水系，把历史搬上可操作的舆图 · bainian.today')
    );
  });
  await at(12.7, () =>
    page.evaluate(() => {
      const chip = document.querySelector('#stageChanges .base-chip[data-base-id="jinggangshan"]');
      if (chip) {
        chip.classList.add('active');
        chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      }
    })
  );

  // Hold until 15.3s so trimming gives a full clean 15.0s MP4
  await at(15.35, () => {});

  await context.close();
  const webmPath = await video.path();
  await browser.close();

  const outMp4 = path.join(OUT_DIR, outputFilename);
  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    trimSec,
    '-i',
    webmPath,
    '-t',
    '15.0',
    '-vf',
    'scale=1920:1080:flags=lanczos,fps=30',
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    '17',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    outMp4,
  ]);

  const st = await fs.stat(outMp4);
  console.log(
    `Generated ${outMp4} (trim=${trimSec}s, size=${(st.size / (1024 * 1024)).toFixed(2)} MB)`
  );
  return outMp4;
}

async function main() {
  await recordVariant({ withSubtitles: true, outputFilename: 'bainian_map_demo_15s.mp4' });
  await recordVariant({ withSubtitles: false, outputFilename: 'bainian_map_demo_15s_clean.mp4' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
