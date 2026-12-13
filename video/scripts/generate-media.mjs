#!/usr/bin/env node
/**
 * Generate documentary TTS voiceovers (gemini-3.8-flash-tts),
 * cinematic instrumental BGM (lyria-3.5),
 * and 4 archival 35mm film still keyframes (gemini-nano-banana-2.1)
 * for 1926-12-14 vertical documentary video, then sync exact WAV durations into storyboard JSON.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const VIDEO_DIR = path.resolve(__dirname, '..');
const STORYBOARD_PATH = path.join(VIDEO_DIR, 'src', 'data', 'storyboard-1926-12-14.json');
const ASSETS_DIR = path.join(VIDEO_DIR, 'public', 'assets', '1926-12-14');
const AUDIO_DIR = path.join(ASSETS_DIR, 'audio');
const STILLS_DIR = path.join(ASSETS_DIR, 'stills');

fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(STILLS_DIR, { recursive: true });

// Load root .env explicitly in case cwd is video/
const rootEnv = path.join(ROOT, '.env');
if (fs.existsSync(rootEnv)) {
  const lines = fs.readFileSync(rootEnv, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }
}

const apiKey = process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY_BACKUP;
if (!apiKey) {
  console.error('Missing GEMINI_API_KEY in .env');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });

function getAudioDuration(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ], { encoding: 'utf8' }).trim();
  return parseFloat(out);
}

async function generateTTS(scene) {
  const outPath = path.join(VIDEO_DIR, 'public', scene.audio);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 4000) {
    console.log(`[tts] reuse ${scene.id}`);
    return getAudioDuration(outPath);
  }
  console.log(`[tts] generating ${scene.id}: ${scene.narration.slice(0, 24)}...`);
  const interaction = await ai.interactions.create({
    model: 'gemini-3.8-flash-tts',
    input: [{
      type: 'user_input',
      content: [{
        type: 'text',
        text: scene.narration,
        annotations: [{
          type: 'speech_metadata',
          style: scene.ttsStyle || 'deep, authoritative Chinese historical documentary narrator, measured pace',
        }],
      }],
    }],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        { voice: 'Charon', language: 'zh-CN' },
      ],
    },
  });

  if (!interaction.output_audio?.data) {
    throw new Error(`No audio returned for ${scene.id}`);
  }
  const buf = Buffer.from(interaction.output_audio.data, 'base64');
  const rawPath = outPath.replace(/\.wav$/, '.raw.wav');
  fs.writeFileSync(rawPath, buf);
  // Trim leading/trailing dead air & apply natural 1.18x brisk short-video pacing
  execFileSync('ffmpeg', [
    '-y', '-i', rawPath,
    '-af', 'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold=-42dB,areverse,atempo=1.18',
    '-ar', '48000', '-ac', '2',
    outPath,
  ], { stdio: 'ignore' });
  fs.unlinkSync(rawPath);
  const dur = getAudioDuration(outPath);
  console.log(`[tts] saved ${scene.id} (${dur.toFixed(2)}s, brisk 1.18x trimmed)`);
  return dur;
}

async function generateBGM() {
  const outPath = path.join(AUDIO_DIR, 'bgm.mp3');
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 20000) {
    console.log('[bgm] reuse existing bgm.mp3');
    return;
  }
  console.log('[bgm] generating documentary instrumental score with lyria-3.5...');
  const interaction = await ai.interactions.create({
    model: 'lyria-3.5',
    input: [
      {
        type: 'text',
        text: 'Instrumental only, no vocals, no lyrics. Solemn, cinematic historical documentary film score in the style of BBC historical documentaries. Deep resonant solo cello, subtle muted orchestral strings, understated low piano chords, sparse muffled timpani pulse. Evoking winter 1926 East Asian history, dignified, atmospheric, restrained, never overpowering voiceover. 90 seconds.',
      },
    ],
  });
  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Lyria 3.5 returned no audio data');
  }
  const rawBuf = Buffer.from(audio.data, 'base64');
  const tmpExt = (audio.mime_type || '').includes('wav') ? 'wav' : 'mp3';
  const tmpPath = path.join(AUDIO_DIR, `bgm_raw.${tmpExt}`);
  fs.writeFileSync(tmpPath, rawBuf);
  if (tmpExt !== 'mp3') {
    execFileSync('ffmpeg', ['-y', '-i', tmpPath, '-c:a', 'libmp3lame', '-b:a', '192k', outPath], { stdio: 'ignore' });
    fs.unlinkSync(tmpPath);
  } else {
    fs.renameSync(tmpPath, outPath);
  }
  console.log(`[bgm] saved bgm.mp3 (${getAudioDuration(outPath).toFixed(1)}s)`);
}

const STILL_PROMPTS = [
  {
    file: 'still_01_intro.jpg',
    prompt: 'Vertical 9:16 cinematic 35mm film still, dimly lit 1926 Republican China newspaper printing workshop at freezing winter dawn. Heavy iron rotary printing press rollers with blank cream newsprint rolls, warm amber tungsten hanging lamp casting dramatic beams through drifting dust and cold window mist. Archival BBC documentary cinematography, muted warm sepia and deep slate shadows, shallow depth of field. Strictly NO text, NO Chinese characters, NO letters anywhere.',
  },
  {
    file: 'still_02_hayama.jpg',
    prompt: 'Vertical 9:16 cinematic 35mm film still, overcast rainy winter afternoon in December 1926, coastal pine-lined road near Hayama, Japan. A convoy of vintage 1920s black official sedans with warm headlights driving urgently along wet dark asphalt toward a traditional wooden imperial villa gate shrouded in thick coastal fog. Somber historical documentary photography, desaturated slate grey and pine green palette, natural film grain. Strictly NO text, NO signs.',
  },
  {
    file: 'still_03_shanghai_bank.jpg',
    prompt: 'Vertical 9:16 cinematic 35mm film still, cold overcast December morning in 1926 Shanghai, Jiangxi Road outside a grand neoclassical granite European bank building with tall stone columns. Ordinary citizens in authentic 1920s wool overcoats, padded cotton changshan gowns, and felt fedora hats standing quietly in a long anxious queue along wet stone steps, dry winter leaves on cobblestones. Authentic historical documentary photography, natural muted winter tones, 35mm grain. Strictly NO readable text or signage.',
  },
  {
    file: 'still_04_shanghai_street.jpg',
    prompt: 'Vertical 9:16 cinematic 35mm film still, twilight in December 1926 Shanghai old street. A vintage wooden tram gliding on steel rails through light winter mist, warm golden amber glow spilling from traditional shopfronts and streetlamps onto wet cobblestones, silhouettes of pedestrians in long coats and rickshaws. Poetic historical documentary cinematography, warm amber and deep indigo twilight contrast, 35mm film grain. Strictly NO readable text or modern vehicles.',
  },
];

async function generateStill(item) {
  const outPath = path.join(STILLS_DIR, item.file);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 20000) {
    console.log(`[still] reuse ${item.file}`);
    return;
  }
  console.log(`[still] generating ${item.file} with gemini-nano-banana-2.1...`);
  const interaction = await ai.interactions.create({
    model: 'gemini-nano-banana-2.1',
    input: item.prompt,
    response_format: {
      type: 'image',
      aspect_ratio: '9:16',
      image_size: '2K',
    },
  });
  const img = interaction.output_image;
  if (!img?.data) {
    throw new Error(`No image returned for ${item.file}`);
  }
  const rawBuf = Buffer.from(img.data, 'base64');
  const tmpPath = path.join(STILLS_DIR, `tmp_${item.file}.png`);
  fs.writeFileSync(tmpPath, rawBuf);
  execFileSync('ffmpeg', ['-y', '-i', tmpPath, '-q:v', '2', outPath], { stdio: 'ignore' });
  fs.unlinkSync(tmpPath);
  console.log(`[still] saved ${item.file} (${(fs.statSync(outPath).size / 1024).toFixed(0)}KB)`);
}

async function main() {
  const storyboard = JSON.parse(fs.readFileSync(STORYBOARD_PATH, 'utf8'));

  // 1. TTS voiceovers (sequential for clean logging & rate safety)
  for (const scene of storyboard.scenes) {
    const audioDur = await generateTTS(scene);
    // Tight Douyin/WeChat pacing: minimal dead air (0.22s between cuts, 0.9s tail on outro)
    const pad = scene.type === 'paper_outro' ? 1.1 : 0.24;
    scene.audioDurationSec = Number(audioDur.toFixed(2));
    scene.durationSec = Number((audioDur + pad).toFixed(2));
  }

  fs.writeFileSync(STORYBOARD_PATH, JSON.stringify(storyboard, null, 2) + '\n', 'utf8');
  const totalSec = storyboard.scenes.reduce((a, s) => a + s.durationSec, 0);
  console.log(`[storyboard] synced durations, total = ${totalSec.toFixed(2)}s`);

  // 2. BGM + 4 stills in parallel
  await Promise.all([
    generateBGM(),
    ...STILL_PROMPTS.map((item) => generateStill(item)),
  ]);

  console.log('[done] all media assets generated.');
}

main().catch((err) => {
  console.error('[error]', err?.message || err);
  process.exit(1);
});
