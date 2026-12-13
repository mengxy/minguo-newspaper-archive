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
    toScale: 1.14,
    fromX: -10,
    toX: 10,
  };

  const scale = interpolate(frame, [0, durationInFrames], [kb.fromScale, kb.toScale], {
    extrapolateRight: 'clamp',
  });
  const translateX = interpolate(frame, [0, durationInFrames], [kb.fromX, kb.toX], {
    extrapolateRight: 'clamp',
  });

  // Smooth fade in/out for scene continuity
  const sceneOpacity = interpolate(
    frame,
    [0, 10, durationInFrames - 8, durationInFrames],
    [0, 1, 1, 0.2],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  const titleSpring = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { damping: 24, stiffness: 110 },
  });

  return (
    <AbsoluteFill style={{ backgroundColor: '#0D0B09', opacity: sceneOpacity }}>
      {/* Visual Track: auto-switch to Gemini Ultra Veo MP4 when present, otherwise 2K 35mm film still with Ken Burns */}
      <AbsoluteFill style={{ overflow: 'hidden' }}>
        {hasVeoVideo && scene.veoVideo ? (
          <OffthreadVideo
            src={staticFile(scene.veoVideo)}
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'contrast(1.06) saturate(0.84) sepia(0.14)',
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
              filter: 'contrast(1.06) saturate(0.86) sepia(0.14)',
            }}
          />
        ) : null}
      </AbsoluteFill>

      {/* Subtle bottom gradient for crisp typography */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(10,8,6,0.52) 0%, rgba(10,8,6,0.06) 35%, rgba(10,8,6,0.18) 60%, rgba(8,6,4,0.88) 100%)',
        }}
      />

      {/* Intro Grand Title Card */}
      {scene.type === 'ai_intro' ? (
        <AbsoluteFill
          style={{
            justifyContent: 'center',
            alignItems: 'center',
            padding: '0 72px',
            marginTop: -80,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 24,
              opacity: titleSpring,
              transform: `translateY(${interpolate(titleSpring, [0, 1], [28, 0])}px)`,
            }}
          >
            {/* Traditional crimson seal badge */}
            <div
              style={{
                backgroundColor: '#A92C22',
                border: '2px solid #E5B97A',
                padding: '10px 26px',
                borderRadius: 4,
                boxShadow: '0 8px 28px rgba(0,0,0,0.65)',
              }}
            >
              <span
                style={{
                  fontFamily: '"Songti SC", "Noto Serif SC", serif',
                  fontSize: 32,
                  letterSpacing: 10,
                  color: '#FAF2E1',
                  fontWeight: 700,
                }}
              >
                {scene.tag}
              </span>
            </div>

            <div
              style={{
                width: 140,
                height: 2,
                background: 'linear-gradient(90deg, transparent, #E0B973, transparent)',
              }}
            />

            <div
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 66,
                letterSpacing: 8,
                color: '#FAF3E3',
                fontWeight: 700,
                textAlign: 'center',
                lineHeight: 1.25,
                textShadow: '0 6px 28px rgba(0,0,0,0.9)',
              }}
            >
              {scene.headline}
            </div>

            {scene.subline && (
              <div
                style={{
                  fontFamily: '"Songti SC", "Noto Serif SC", serif',
                  fontSize: 34,
                  letterSpacing: 8,
                  color: '#E0B973',
                  textShadow: '0 4px 16px rgba(0,0,0,0.85)',
                }}
              >
                {scene.subline}
              </div>
            )}
          </div>
        </AbsoluteFill>
      ) : (
        /* B-Roll Chapter Headline Ribbon (top-left documentary lower-third above center) */
        <div
          style={{
            position: 'absolute',
            top: 200,
            left: 56,
            right: 56,
            opacity: titleSpring,
            transform: `translateY(${interpolate(titleSpring, [0, 1], [18, 0])}px)`,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              flexDirection: 'column',
              gap: 10,
              borderLeft: '5px solid #C84B31',
              paddingLeft: 22,
              background:
                'linear-gradient(90deg, rgba(12,10,8,0.68) 0%, rgba(12,10,8,0.0) 100%)',
              paddingTop: 12,
              paddingBottom: 14,
              paddingRight: 36,
            }}
          >
            <div
              style={{
                fontFamily: '"PingFang SC", sans-serif',
                fontSize: 24,
                letterSpacing: 4,
                color: '#E0B973',
                fontWeight: 600,
              }}
            >
              {scene.tag}
            </div>
            <div
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 48,
                letterSpacing: 3,
                color: '#FAF3E3',
                fontWeight: 700,
                textShadow: '0 4px 18px rgba(0,0,0,0.85)',
              }}
            >
              {scene.headline}
            </div>
          </div>
        </div>
      )}

      <SubtitleBar
        text={scene.narration}
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.6}
      />
    </AbsoluteFill>
  );
};
