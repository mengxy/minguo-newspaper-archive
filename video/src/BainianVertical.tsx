import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import storyboardRaw from './data/storyboard-1926-12-14.json';
import veoManifestRaw from './data/veo-manifest.json';
import type { StoryboardData } from './types';
import { AiScene } from './components/AiScene';
import { Paper3DScene } from './components/Paper3DScene';
import { HistoryMapScene } from './components/HistoryMapScene';
import { FilmOverlay } from './components/FilmOverlay';

const storyboard = storyboardRaw as unknown as StoryboardData;
const veoManifest = veoManifestRaw as Record<string, boolean>;

export function getTotalFrames(): number {
  return storyboard.scenes.reduce(
    (sum, s) => sum + Math.round(s.durationSec * storyboard.fps),
    0
  );
}

export const BainianVertical: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  // Precompute frame spans for each scene
  let cursor = 0;
  const timeline = storyboard.scenes.map((scene) => {
    const durFrames = Math.round(scene.durationSec * fps);
    const start = cursor;
    cursor += durFrames;
    return { scene, start, durFrames };
  });

  // Determine active chapter for top HUD
  const activeEntry =
    timeline.find((e) => frame >= e.start && frame < e.start + e.durFrames) ||
    timeline[timeline.length - 1];

  // Documentary BGM ducking: gentle swell at intro & outro, restrained under voiceover
  const bgmVolume = (f: number) => {
    const fadeIn = interpolate(f, [0, fps * 1.2], [0, 1], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const fadeOut = interpolate(f, [durationInFrames - fps * 2.2, durationInFrames], [1, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const base = f < fps * 2 || f > durationInFrames - fps * 3.2 ? 0.28 : 0.16;
    return base * fadeIn * fadeOut;
  };

  return (
    <AbsoluteFill style={{ backgroundColor: '#0D0B09' }}>
      {/* Global Documentary Score (Lyria 3.5) */}
      <Audio src={staticFile(storyboard.bgm)} volume={bgmVolume} loop />

      {/* Visual & Audio Sequences */}
      {timeline.map(({ scene, start, durFrames }) => {
        const hasVeo = Boolean(scene.veoVideo && veoManifest[scene.veoVideo]);
        return (
          <Sequence key={scene.id} from={start} durationInFrames={durFrames}>
            {/* Visual Track */}
            {(scene.type === 'ai_intro' || scene.type === 'ai_broll') && (
              <AiScene scene={scene} hasVeoVideo={hasVeo} />
            )}
            {(scene.type === 'paper_3d' || scene.type === 'paper_outro') && (
              <Paper3DScene scene={scene} />
            )}
            {scene.type === 'history_map' && <HistoryMapScene scene={scene} />}

            {/* Primary Voiceover Audio (crisp 0.05s entry for zero dead air) */}
            <Sequence from={Math.round(fps * 0.05)}>
              <Audio src={staticFile(scene.audio)} volume={1.0} />
            </Sequence>

            {/* Frame-accurate SFX Cues */}
            {(scene.sfxCues || []).map((cue, idx) => {
              const sfxPath = storyboard.sfx[cue.key];
              if (!sfxPath) return null;
              return (
                <Sequence
                  key={`${scene.id}-sfx-${idx}`}
                  from={Math.max(0, Math.round(cue.offsetSec * fps))}
                >
                  <Audio src={staticFile(sfxPath)} volume={cue.volume} />
                </Sequence>
              );
            })}
          </Sequence>
        );
      })}

      {/* Global 35mm Film Grain + Vignette + Archival Top HUD */}
      <FilmOverlay
        chapter={activeEntry.scene.chapter}
        progress={frame / Math.max(1, durationInFrames - 1)}
        dateLabel="1926 · 12 · 14"
      />
    </AbsoluteFill>
  );
};
