import React from 'react';
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { SceneItem } from '../types';
import { SubtitleBar } from './SubtitleBar';

interface AiSceneProps {
  scene: SceneItem;
  hasVeoVideo: boolean;
}

export const AiScene: React.FC<AiSceneProps> = ({ scene, hasVeoVideo }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const kb = scene.kenBurns || {
    fromScale: 1.04,
    toScale: 1.16,
    fromX: -12,
    toX: 12,
  };

  const scale = interpolate(frame, [0, durationInFrames], [kb.fromScale, kb.toScale], {
    extrapolateRight: 'clamp',
  });
  const translateX = interpolate(frame, [0, durationInFrames], [kb.fromX, kb.toX], {
    extrapolateRight: 'clamp',
  });

  // Crisp fast cut-in (4 frames = 0.13s)
  const sceneOpacity = interpolate(frame, [0, 4], [0.25, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const titleSpring = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 180 },
  });

  return (
    <AbsoluteFill style={{ backgroundColor: '#0D0B09', opacity: sceneOpacity }}>
      {/* Visual Track */}
      <AbsoluteFill style={{ overflow: 'hidden' }}>
        {hasVeoVideo && scene.veoVideo ? (
          <OffthreadVideo
            src={staticFile(scene.veoVideo)}
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'contrast(1.08) saturate(0.86) sepia(0.12)',
            }}
          />
        ) : scene.stillImage ? (
          <Img
            src={staticFile(scene.stillImage)}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: `scale(${scale}) translateX(${translateX}px)`,
              filter: 'contrast(1.08) saturate(0.86) sepia(0.12)',
            }}
          />
        ) : null}
      </AbsoluteFill>

      {/* Readability gradient */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(10,8,6,0.62) 0%, rgba(10,8,6,0.12) 28%, rgba(10,8,6,0.16) 58%, rgba(8,6,4,0.88) 100%)',
        }}
      />

      {/* Intro 3-Second Hook Title Card — strictly inside safe zone (left 48, right 176, y 420-1150) */}
      {scene.type === 'ai_intro' ? (
        <div
          style={{
            position: 'absolute',
            top: 420,
            left: 48,
            right: 176,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 20,
            opacity: titleSpring,
            transform: `translateY(${interpolate(titleSpring, [0, 1], [24, 0])}px)`,
          }}
        >
          <div
            style={{
              backgroundColor: '#B52D23',
              border: '2px solid #E8C07D',
              padding: '8px 22px',
              borderRadius: 4,
              boxShadow: '0 8px 24px rgba(0,0,0,0.7)',
            }}
          >
            <span
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 30,
                letterSpacing: 8,
                color: '#FFF6E5',
                fontWeight: 700,
              }}
            >
              {scene.tag}
            </span>
          </div>

          <div
            style={{
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 64,
              letterSpacing: 3,
              color: '#FFF8EB',
              fontWeight: 800,
              lineHeight: 1.22,
              textShadow: '0 6px 26px rgba(0,0,0,0.95)',
            }}
          >
            {scene.headline}
          </div>

          {scene.subline && (
            <div
              style={{
                fontFamily: '"PingFang SC", "Songti SC", sans-serif',
                fontSize: 30,
                letterSpacing: 4,
                color: '#E8C07D',
                backgroundColor: 'rgba(12, 9, 6, 0.68)',
                padding: '8px 18px',
                borderLeft: '4px solid #E8C07D',
                borderRadius: 4,
              }}
            >
              {scene.subline}
            </div>
          )}
        </div>
      ) : (
        /* B-Roll Chapter Headline Ribbon inside safe zone (top 330, left 48, right 176) */
        <div
          style={{
            position: 'absolute',
            top: 330,
            left: 48,
            right: 176,
            opacity: titleSpring,
            transform: `translateY(${interpolate(titleSpring, [0, 1], [14, 0])}px)`,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              flexDirection: 'column',
              gap: 8,
              borderLeft: '5px solid #C84B31',
              paddingLeft: 18,
              background:
                'linear-gradient(90deg, rgba(12,10,8,0.78) 0%, rgba(12,10,8,0.0) 100%)',
              paddingTop: 10,
              paddingBottom: 12,
              paddingRight: 28,
            }}
          >
            <div
              style={{
                fontFamily: '"PingFang SC", sans-serif',
                fontSize: 22,
                letterSpacing: 3,
                color: '#E0B973',
                fontWeight: 600,
              }}
            >
              {scene.tag}
            </div>
            <div
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 44,
                letterSpacing: 2,
                color: '#FAF3E3',
                fontWeight: 700,
                textShadow: '0 4px 16px rgba(0,0,0,0.9)',
              }}
            >
              {scene.headline}
            </div>
          </div>
        </div>
      )}

      <SubtitleBar
        text={scene.narration}
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.15}
      />
    </AbsoluteFill>
  );
};
