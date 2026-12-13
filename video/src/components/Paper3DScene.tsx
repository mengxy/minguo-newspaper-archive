import React from 'react';
import {
  AbsoluteFill,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { SceneItem } from '../types';
import { SubtitleBar } from './SubtitleBar';

interface Paper3DSceneProps {
  scene: SceneItem;
}

export const Paper3DScene: React.FC<Paper3DSceneProps> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const isOutro = scene.type === 'paper_outro';

  // Fast, punchy 3D macro glide
  const tiltRotateX = interpolate(frame, [0, durationInFrames], [12, 3], {
    extrapolateRight: 'clamp',
  });
  const tiltRotateY = interpolate(frame, [0, durationInFrames], [-7, 4], {
    extrapolateRight: 'clamp',
  });
  const bgScale = interpolate(frame, [0, durationInFrames], [1.14, 1.26], {
    extrapolateRight: 'clamp',
  });

  const [ymin, xmin, ymax, xmax] = scene.box2d || [150, 200, 650, 800];
  const centerX = (xmin + xmax) / 20;
  const centerY = (ymin + ymax) / 20;
  const panX = interpolate(frame, [0, Math.min(35, durationInFrames)], [0, (46 - centerX) * 2.8], {
    extrapolateRight: 'clamp',
  });
  const panY = interpolate(frame, [0, Math.min(35, durationInFrames)], [0, (44 - centerY) * 3.2], {
    extrapolateRight: 'clamp',
  });

  // Fast highlighter wipe (0.25s -> 0.85s) & immediate clip pop-out (0.65s)
  const hlProgress = interpolate(frame, [Math.round(fps * 0.25), Math.round(fps * 0.85)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const clipEnter = spring({
    frame: Math.max(0, frame - Math.round(fps * 0.65)),
    fps,
    config: { damping: 18, stiffness: 150 },
  });

  const outroSealOpacity = isOutro
    ? interpolate(frame, [durationInFrames - Math.round(fps * 2.0), durationInFrames - Math.round(fps * 1.2)], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const sceneOpacity = interpolate(frame, [0, 4], [0.25, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill style={{ backgroundColor: '#14100C', opacity: sceneOpacity }}>
      {/* 3D Archival Newspaper Background */}
      <AbsoluteFill
        style={{
          perspective: 1400,
          justifyContent: 'center',
          alignItems: 'center',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: 960,
            height: 1400,
            transform: `translate(${panX}px, ${panY}px) scale(${bgScale}) rotateX(${tiltRotateX}deg) rotateY(${tiltRotateY}deg)`,
            transformStyle: 'preserve-3d',
            boxShadow: '0 40px 90px rgba(0,0,0,0.85)',
            filter: `sepia(0.28) contrast(1.08) brightness(${interpolate(clipEnter, [0, 1], [0.74, 0.34])})`,
          }}
        >
          {scene.fullPage && (
            <Img
              src={staticFile(scene.fullPage)}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          )}

          {/* Highlighter + Crimson Box */}
          <div
            style={{
              position: 'absolute',
              top: `${ymin / 10}%`,
              left: `${xmin / 10}%`,
              width: `${(xmax - xmin) / 10}%`,
              height: `${(ymax - ymin) / 10}%`,
              border: '4px solid rgba(200, 75, 49, 0.95)',
              boxShadow: '0 0 24px rgba(200, 75, 49, 0.55)',
              opacity: hlProgress,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${hlProgress * 100}%`,
                height: '100%',
                backgroundColor: 'rgba(245, 200, 92, 0.35)',
              }}
            />
          </div>
        </div>
      </AbsoluteFill>

      {/* Safe-Zone Header: top 330px, left 48px, right 176px */}
      <div
        style={{
          position: 'absolute',
          top: 330,
          left: 48,
          right: 176,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              backgroundColor: '#A92C22',
              color: '#FAF3E3',
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 22,
              fontWeight: 700,
              letterSpacing: 3,
              padding: '5px 14px',
              borderRadius: 3,
            }}
          >
            原报实证
          </span>
          <span
            style={{
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 25,
              color: '#E0B973',
              letterSpacing: 2,
              textShadow: '0 2px 10px rgba(0,0,0,0.9)',
            }}
          >
            {scene.tag}
          </span>
        </div>
        <div
          style={{
            fontFamily: '"Songti SC", "Noto Serif SC", serif',
            fontSize: 42,
            color: '#FAF3E3',
            fontWeight: 700,
            letterSpacing: 1.5,
            lineHeight: 1.25,
            textShadow: '0 4px 18px rgba(0,0,0,0.9)',
          }}
        >
          {scene.headline}
        </div>
      </div>

      {/* Safe-Zone Floating Clip Card: top 480px, bottom 640px (above SubtitleBar!), left 48px, right 176px */}
      {scene.clipImage && (
        <div
          style={{
            position: 'absolute',
            top: 485,
            left: 48,
            right: 176,
            bottom: 635,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 16,
            opacity: clipEnter * (1 - outroSealOpacity * 0.9),
            transform: `translateY(${interpolate(clipEnter, [0, 1], [44, 0])}px) scale(${interpolate(
              clipEnter,
              [0, 1],
              [0.92, 1]
            )})`,
          }}
        >
          <div
            style={{
              position: 'relative',
              maxWidth: '100%',
              maxHeight: '86%',
              padding: 14,
              backgroundColor: '#EBDDC2',
              border: '2px solid rgba(196, 154, 92, 0.88)',
              borderRadius: 6,
              boxShadow:
                '0 24px 60px rgba(0,0,0,0.85), inset 0 0 24px rgba(120, 86, 42, 0.25)',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              overflow: 'hidden',
            }}
          >
            <Img
              src={staticFile(scene.clipImage)}
              style={{
                maxWidth: '100%',
                maxHeight: 620,
                objectFit: 'contain',
                filter: 'contrast(1.12) sepia(0.14)',
                transform: `scale(${interpolate(frame, [Math.round(fps * 0.65), durationInFrames], [1.0, 1.06], {
                  extrapolateLeft: 'clamp',
                  extrapolateRight: 'clamp',
                })})`,
              }}
            />
          </div>

          {scene.dataCallout && (
            <div
              style={{
                background: 'rgba(169, 44, 34, 0.94)',
                border: '1px solid #E5B97A',
                padding: '8px 22px',
                borderRadius: 4,
                boxShadow: '0 8px 24px rgba(0,0,0,0.65)',
              }}
            >
              <span
                style={{
                  fontFamily: '"PingFang SC", "Songti SC", sans-serif',
                  fontSize: 26,
                  color: '#FFF7E8',
                  letterSpacing: 2,
                  fontWeight: 700,
                }}
              >
                {scene.dataCallout}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Outro Closing Seal centered in safe zone */}
      {isOutro && outroSealOpacity > 0.01 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(10, 8, 6, ${outroSealOpacity * 0.92})`,
            opacity: outroSealOpacity,
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 470,
              left: 48,
              right: 176,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 22,
            }}
          >
            <div
              style={{
                width: 92,
                height: 92,
                border: '3px solid #C84B31',
                backgroundColor: 'rgba(169, 44, 34, 0.94)',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                borderRadius: 6,
                boxShadow: '0 10px 30px rgba(0,0,0,0.8)',
              }}
            >
              <span
                style={{
                  fontFamily: '"Songti SC", "Noto Serif SC", serif',
                  fontSize: 38,
                  color: '#FAF3E3',
                  fontWeight: 700,
                  lineHeight: 1.05,
                  textAlign: 'center',
                }}
              >
                百年
                <br />
                旧报
              </span>
            </div>
            <div
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 52,
                letterSpacing: 10,
                color: '#FAF3E3',
                fontWeight: 700,
              }}
            >
              百年前的今天
            </div>
            <div
              style={{
                width: 110,
                height: 2,
                background: 'linear-gradient(90deg, transparent, #E0B973, transparent)',
              }}
            />
            <div
              style={{
                fontFamily: '"Songti SC", "Georgia", serif',
                fontSize: 30,
                letterSpacing: 5,
                color: '#E0B973',
              }}
            >
              {scene.subline || '1926 · 12 · 14  民国十五年'}
            </div>
          </div>
        </AbsoluteFill>
      )}

      <SubtitleBar
        text={scene.narration}
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.15}
      />
    </AbsoluteFill>
  );
};
