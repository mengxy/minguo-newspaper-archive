import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';

interface FilmOverlayProps {
  chapter: string;
  progress: number;
  dateLabel: string;
}

/**
 * Global archival film grain + vignette + Douyin/WeChat/XHS safe-zone top HUD.
 * Safe zone rules (1080x1920):
 * - Top: >= 245px (clears status bar + top nav tabs)
 * - Right: >= 175px (clears avatar/like/comment/share buttons)
 * - Bottom: >= 460px (clears caption, hashtags, comment input, progress bar)
 */
export const FilmOverlay: React.FC<FilmOverlayProps> = ({
  chapter,
  progress,
  dateLabel,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  const grainSeed = (frame * 17) % 100;
  const grainX = ((frame * 37) % 90) - 45;
  const grainY = ((frame * 53) % 90) - 45;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {/* Cinematic warm archival vignette */}
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(ellipse at 45% 44%, rgba(0,0,0,0) 44%, rgba(8,6,4,0.48) 80%, rgba(5,4,3,0.84) 100%)',
        }}
      />

      {/* Subtle 35mm film grain */}
      <svg
        width={width}
        height={height}
        style={{
          position: 'absolute',
          inset: 0,
          opacity: 0.06,
          mixBlendMode: 'overlay',
          transform: `translate(${grainX}px, ${grainY}px) scale(1.12)`,
        }}
      >
        <filter id={`grain-${grainSeed}`}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.82"
            numOctaves="2"
            seed={grainSeed}
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#grain-${grainSeed})`} />
      </svg>

      {/* Safe-Zone Top HUD: top 245px, left 48px, right 176px */}
      <div
        style={{
          position: 'absolute',
          top: 245,
          left: 48,
          right: 176,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              background: 'rgba(16, 13, 10, 0.72)',
              border: '1px solid rgba(214, 180, 120, 0.38)',
              padding: '6px 16px',
              borderRadius: 4,
            }}
          >
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: '#C84B31',
                boxShadow: '0 0 8px #C84B31',
              }}
            />
            <span
              style={{
                fontFamily: '"Songti SC", "Noto Serif SC", serif',
                fontSize: 24,
                letterSpacing: 3,
                color: '#EFE5D1',
                fontWeight: 700,
              }}
            >
              {chapter}
            </span>
          </div>

          <div
            style={{
              fontFamily: '"Songti SC", "Georgia", serif',
              fontSize: 22,
              letterSpacing: 2,
              color: 'rgba(239, 229, 209, 0.92)',
              background: 'rgba(16, 13, 10, 0.62)',
              border: '1px solid rgba(214, 180, 120, 0.28)',
              padding: '6px 14px',
              borderRadius: 4,
            }}
          >
            {dateLabel}
          </div>
        </div>

        {/* Hairline timeline bar */}
        <div
          style={{
            width: '100%',
            height: 3,
            backgroundColor: 'rgba(239, 229, 209, 0.18)',
            borderRadius: 2,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${Math.min(100, Math.max(0, progress * 100))}%`,
              height: '100%',
              background: 'linear-gradient(90deg, #C84B31, #E0B973)',
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
};
