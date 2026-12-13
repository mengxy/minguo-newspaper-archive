#!/usr/bin/env node
/**
 * Scan video/public/assets/1926-12-14/veo/*.mp4 and write veo-manifest.json
 * so Remotion automatically upgrades still keyframes to Gemini Ultra Veo clips when present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_DIR = path.resolve(__dirname, '..');
const STORYBOARD_PATH = path.join(VIDEO_DIR, 'src', 'data', 'storyboard-1926-12-14.json');
const MANIFEST_PATH = path.join(VIDEO_DIR, 'src', 'data', 'veo-manifest.json');

const storyboard = JSON.parse(fs.readFileSync(STORYBOARD_PATH, 'utf8'));
const manifest = {};
let found = 0;

for (const scene of storyboard.scenes) {
  if (!scene.veoVideo) continue;
  const abs = path.join(VIDEO_DIR, 'public', scene.veoVideo);
  const ok = fs.existsSync(abs) && fs.statSync(abs).size > 50_000;
  manifest[scene.veoVideo] = ok;
  if (ok) found += 1;
}

fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`[scan-veo] detected ${found} Gemini Ultra Veo clips ready for final render.`);
