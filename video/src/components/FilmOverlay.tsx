import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';

interface FilmOverlayProps {
  chapter: string;
  progress: number; // 0..1 overall video progress
  dateLabel: string;
}

export const FilmOverlay: React.FC<FilmOverlayProps> = ({
  chapter,
  progress,
  dateLabel,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  // Subtle animated 35mm film grain shift
  const grainSeed = (frame * 17) % 100;
  const grainX = ((frame * 37) % 90) - 45;
  const grainY = ((frame * 53) % 90) - 45;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {/* Cinematic warm archival vignette */}
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 46%, rgba(8,6,4,0.48) 82%, rgba(5,4,3,0.82) 100%)',
        }}
      />

      {/* Subtle 35mm film grain SVG overlay */}
      <svg
        width={width}
        height={height}
        style={{
          position: 'absolute',
          inset: 0,
          opacity: 0.065,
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

      {/* Top safe-area documentary HUD (no URLs or QR codes) */}
      <div
        style={{
          position: 'absolute',
          top: 64,
          left: 56,
          right: 56,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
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
              gap: 12,
              background: 'rgba(16, 13, 10, 0.62)',
              border: '1px solid rgba(214, 180, 120, 0.35)',
              padding: '8px 18px',
              borderRadius: 4,
              backdropFilter: 'blur(6px)',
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
                fontSize: 26,
                letterSpacing: 4,
                color: '#EFE5D1',
                fontWeight: 600,
              }}
            >
              {chapter}
            </span>
          </div>

          <div
            style={{
              fontFamily: '"Songti SC", "Georgia", serif',
              fontSize: 24,
              letterSpacing: 3,
              color: 'rgba(239, 229, 209, 0.88)',
              background: 'rgba(16, 13, 10, 0.52)',
              border: '1px solid rgba(214, 180, 120, 0.25)',
              padding: '8px 16px',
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
            backgroundColor: 'rgba(239, 229, 209, 0.16)',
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
