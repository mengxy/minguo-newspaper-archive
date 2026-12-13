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

  // Phase 1: 3D tilted full-page macro glide (0 -> 2.4s)
  // Phase 2: Highlighter stroke on box_2d (1.8s -> 2.8s)
  // Phase 3: High-res clip card rises & floats forward (2.4s -> end)
  const tiltRotateX = interpolate(frame, [0, durationInFrames], [14, 4], {
    extrapolateRight: 'clamp',
  });
  const tiltRotateY = interpolate(frame, [0, durationInFrames], [-8, 5], {
    extrapolateRight: 'clamp',
  });
  const bgScale = interpolate(frame, [0, durationInFrames], [1.14, 1.28], {
    extrapolateRight: 'clamp',
  });

  // Focus toward box_2d center if provided ([ymin, xmin, ymax, xmax] in 0..1000)
  const [ymin, xmin, ymax, xmax] = scene.box2d || [150, 200, 650, 800];
  const centerX = (xmin + xmax) / 20; // 0..100%
  const centerY = (ymin + ymax) / 20; // 0..100%
  const panX = interpolate(frame, [0, Math.min(75, durationInFrames)], [0, (50 - centerX) * 3.2], {
    extrapolateRight: 'clamp',
  });
  const panY = interpolate(frame, [0, Math.min(75, durationInFrames)], [0, (46 - centerY) * 3.8], {
    extrapolateRight: 'clamp',
  });

  // Highlighter wipe animation
  const hlProgress = interpolate(frame, [Math.round(fps * 1.1), Math.round(fps * 2.1)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Clip pop-out spring
  const clipEnter = spring({
    frame: Math.max(0, frame - Math.round(fps * 1.7)),
    fps,
    config: { damping: 20, stiffness: 95 },
  });

  // Outro fade-to-dark-seal near the end
  const outroSealOpacity = isOutro
    ? interpolate(frame, [durationInFrames - Math.round(fps * 3.0), durationInFrames - Math.round(fps * 1.8)], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const sceneOpacity = interpolate(frame, [0, 8], [0, 1], {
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
            width: 980,
            height: 1420,
            transform: `translate(${panX}px, ${panY}px) scale(${bgScale}) rotateX(${tiltRotateX}deg) rotateY(${tiltRotateY}deg)`,
            transformStyle: 'preserve-3d',
            boxShadow: '0 40px 90px rgba(0,0,0,0.85)',
            filter: `sepia(0.28) contrast(1.08) brightness(${interpolate(clipEnter, [0, 1], [0.76, 0.34])})`,
          }}
        >
          {scene.fullPage && (
            <Img
              src={staticFile(scene.fullPage)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          )}

          {/* Real-time warm amber highlighter + crimson editorial box on box_2d */}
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
                backgroundColor: 'rgba(245, 200, 92, 0.32)',
              }}
            />
          </div>
        </div>
      </AbsoluteFill>

      {/* Top Editorial Source Header */}
      <div
        style={{
          position: 'absolute',
          top: 185,
          left: 56,
          right: 56,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span
            style={{
              backgroundColor: '#A92C22',
              color: '#FAF3E3',
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 24,
              fontWeight: 700,
              letterSpacing: 3,
              padding: '6px 16px',
              borderRadius: 3,
            }}
          >
            原报实证
          </span>
          <span
            style={{
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 28,
              color: '#E0B973',
              letterSpacing: 3,
              textShadow: '0 2px 10px rgba(0,0,0,0.9)',
            }}
          >
            {scene.tag}
          </span>
        </div>
        <div
          style={{
            fontFamily: '"Songti SC", "Noto Serif SC", serif',
            fontSize: 46,
            color: '#FAF3E3',
            fontWeight: 700,
            letterSpacing: 2,
            textShadow: '0 4px 18px rgba(0,0,0,0.9)',
          }}
        >
          {scene.headline}
        </div>
      </div>

      {/* Floating High-Resolution Archival Clip Card */}
      {scene.clipImage && (
        <div
          style={{
            position: 'absolute',
            top: 350,
            left: 56,
            right: 56,
            bottom: 430,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 20,
            opacity: clipEnter * (1 - outroSealOpacity * 0.85),
            transform: `translateY(${interpolate(clipEnter, [0, 1], [60, 0])}px) scale(${interpolate(
              clipEnter,
              [0, 1],
              [0.9, 1]
            )})`,
          }}
        >
          <div
            style={{
              position: 'relative',
              maxWidth: '94%',
              maxHeight: '86%',
              padding: 18,
              backgroundColor: '#EBDDC2',
              border: '2px solid rgba(196, 154, 92, 0.85)',
              borderRadius: 6,
              boxShadow:
                '0 30px 75px rgba(0,0,0,0.85), inset 0 0 28px rgba(120, 86, 42, 0.25)',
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
                maxHeight: 820,
                objectFit: 'contain',
                filter: 'contrast(1.12) sepia(0.14)',
                transform: `scale(${interpolate(frame, [Math.round(fps * 1.7), durationInFrames], [1.0, 1.05], {
                  extrapolateLeft: 'clamp',
                  extrapolateRight: 'clamp',
                })})`,
              }}
            />
          </div>

          {scene.dataCallout && (
            <div
              style={{
                background: 'rgba(169, 44, 34, 0.9)',
                border: '1px solid #E5B97A',
                padding: '10px 28px',
                borderRadius: 4,
                boxShadow: '0 8px 24px rgba(0,0,0,0.65)',
              }}
            >
              <span
                style={{
                  fontFamily: '"PingFang SC", "Songti SC", sans-serif',
                  fontSize: 28,
                  color: '#FFF7E8',
                  letterSpacing: 3,
                  fontWeight: 600,
                }}
              >
                {scene.dataCallout}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Outro Archival Closing Seal Overlay */}
      {isOutro && outroSealOpacity > 0.01 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(10, 8, 6, ${outroSealOpacity * 0.9})`,
            justifyContent: 'center',
            alignItems: 'center',
            opacity: outroSealOpacity,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 24,
              marginTop: -60,
            }}
          >
            <div
              style={{
                width: 96,
                height: 96,
                border: '3px solid #C84B31',
                backgroundColor: 'rgba(169, 44, 34, 0.92)',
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
                  fontSize: 40,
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
                fontSize: 56,
                letterSpacing: 12,
                color: '#FAF3E3',
                fontWeight: 700,
              }}
            >
              百年前的今天
            </div>
            <div
              style={{
                width: 120,
                height: 2,
                background: 'linear-gradient(90deg, transparent, #E0B973, transparent)',
              }}
            />
            <div
              style={{
                fontFamily: '"Songti SC", "Georgia", serif',
                fontSize: 32,
                letterSpacing: 6,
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
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.6}
      />
    </AbsoluteFill>
  );
};
