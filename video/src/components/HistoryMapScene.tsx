import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { SceneItem } from '../types';
import { SubtitleBar } from './SubtitleBar';

interface HistoryMapSceneProps {
  scene: SceneItem;
}

/**
 * Projection strictly mapped into the Douyin/WeChat/XHS central safe zone:
 * x: 80..850 (leaves 176px right margin clear of like/comment buttons)
 * y: 470..1180 (leaves top 330px header & bottom 650px legend/subtitle/UI clear)
 */
function project(lon: number, lat: number): [number, number] {
  const minLon = 107.0;
  const maxLon = 125.5;
  const minLat = 30.0;
  const maxLat = 43.2;
  const x = ((lon - minLon) / (maxLon - minLon)) * 740 + 95;
  const y = ((maxLat - lat) / (maxLat - minLat)) * 680 + 490;
  return [x, y];
}

const COASTLINE_POINTS: [number, number][] = [
  [124.4, 40.0], [122.1, 39.0], [121.2, 38.8], [121.8, 40.2], [120.8, 40.8],
  [119.5, 39.9], [117.8, 39.0], [118.9, 37.8], [120.7, 37.6], [122.6, 37.4],
  [121.8, 36.7], [120.3, 36.0], [119.4, 34.8], [120.6, 33.4], [121.9, 31.3],
  [121.5, 30.3],
];

const YELLOW_RIVER: [number, number][] = [
  [107.5, 39.8], [111.2, 40.2], [110.6, 37.5],
  [110.25, 34.54], [112.4, 34.8], [114.6, 35.0], [116.8, 36.6], [119.1, 37.8],
];

const YANGTZE_RIVER: [number, number][] = [
  [108.5, 30.4], [111.3, 30.7], [114.3, 30.58], [116.0, 29.7],
  [118.78, 32.06], [121.47, 31.23],
];

function toPath(pts: [number, number][]): string {
  return pts
    .map(([lon, lat], i) => {
      const [x, y] = project(lon, lat);
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
}

export const HistoryMapScene: React.FC<HistoryMapSceneProps> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const routes = scene.mapConfig?.routes || [];
  const hotspots = scene.mapConfig?.hotspots || [];

  const midFrame = Math.round(durationInFrames * 0.48);
  // Subtle camera push staying well inside safe zone so no label ever clips
  const camScale = interpolate(frame, [0, midFrame, durationInFrames], [1.0, 1.06, 1.12], {
    extrapolateRight: 'clamp',
  });
  const camX = interpolate(frame, [0, midFrame, durationInFrames], [-16, 0, 32], {
    extrapolateRight: 'clamp',
  });
  const camY = interpolate(frame, [0, midFrame, durationInFrames], [18, 0, -24], {
    extrapolateRight: 'clamp',
  });

  const r1Prog = interpolate(frame, [Math.round(fps * 0.35), Math.round(fps * 2.2)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const r2Prog = interpolate(frame, [midFrame - Math.round(fps * 0.3), midFrame + Math.round(fps * 1.6)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const pulseScale = 1 + 0.65 * Math.sin((frame / fps) * 5.2);
  const pulseOpacity = 0.6 - 0.35 * Math.sin((frame / fps) * 5.2);

  return (
    <AbsoluteFill style={{ backgroundColor: '#17130E' }}>
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(circle at 45% 44%, #2C231A 0%, #1B1610 62%, #0F0C09 100%)',
          overflow: 'hidden',
        }}
      >
        <svg
          width={1080}
          height={1920}
          style={{
            transform: `translate(${camX}px, ${camY}px) scale(${camScale})`,
            transformOrigin: '460px 830px',
          }}
        >
          {/* Grid lines */}
          {[110, 114, 118, 122].map((lon) => {
            const [x] = project(lon, 35);
            return (
              <line
                key={`lon-${lon}`}
                x1={x}
                y1={420}
                x2={x}
                y2={1280}
                stroke="rgba(224, 185, 115, 0.09)"
                strokeWidth={1}
                strokeDasharray="6 8"
              />
            );
          })}
          {[32, 35, 38, 41].map((lat) => {
            const [, y] = project(115, lat);
            return (
              <line
                key={`lat-${lat}`}
                x1={40}
                y1={y}
                x2={910}
                y2={y}
                stroke="rgba(224, 185, 115, 0.09)"
                strokeWidth={1}
                strokeDasharray="6 8"
              />
            );
          })}

          <path d={toPath(COASTLINE_POINTS)} fill="none" stroke="rgba(224, 185, 115, 0.42)" strokeWidth={3} />
          <path d={toPath(YELLOW_RIVER)} fill="none" stroke="rgba(180, 156, 112, 0.38)" strokeWidth={3.5} />
          <path d={toPath(YANGTZE_RIVER)} fill="none" stroke="rgba(116, 152, 174, 0.42)" strokeWidth={4} />

          {/* Routes */}
          {routes.map((route, idx) => {
            const [x1, y1] = project(route.from.lon, route.from.lat);
            const [x2, y2] = project(route.to.lon, route.to.lat);
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - 42;
            const prog = idx === 0 ? r1Prog : r2Prog;
            const d = `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`;
            return (
              <g key={route.label} opacity={prog > 0.02 ? 1 : 0}>
                <path
                  d={d}
                  fill="none"
                  stroke={route.color}
                  strokeWidth={6}
                  strokeLinecap="round"
                  strokeDasharray="14 9"
                  pathLength={100}
                  strokeDashoffset={100 - prog * 100}
                  style={{ filter: `drop-shadow(0 0 10px ${route.color})` }}
                />
                {prog > 0.35 && (
                  <text
                    x={mx}
                    y={my - 12}
                    textAnchor="middle"
                    fill="#FAF3E3"
                    fontSize={22}
                    fontFamily='"Songti SC", "Noto Serif SC", serif'
                    fontWeight={700}
                  >
                    {route.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Hotspots with smart left/right label placement */}
          {hotspots.map((pt) => {
            const [x, y] = project(pt.lon, pt.lat);
            const color = pt.color || '#E0B973';
            const isLeft = pt.labelSide === 'left';
            const textX = isLeft ? x - 18 : x + 18;
            const anchor = isLeft ? 'end' : 'start';
            return (
              <g key={pt.name}>
                {pt.pulse && (
                  <circle
                    cx={x}
                    cy={y}
                    r={22 * pulseScale}
                    fill="none"
                    stroke={color}
                    strokeWidth={3}
                    opacity={pulseOpacity}
                  />
                )}
                <circle cx={x} cy={y} r={9} fill={color} stroke="#FAF3E3" strokeWidth={2.5} />
                <text
                  x={textX}
                  y={y - 4}
                  textAnchor={anchor}
                  fill="#FAF3E3"
                  fontSize={26}
                  fontFamily='"Songti SC", "Noto Serif SC", serif'
                  fontWeight={700}
                >
                  {pt.name}
                </text>
                {pt.faction && (
                  <text
                    x={textX}
                    y={y + 22}
                    textAnchor={anchor}
                    fill={color}
                    fontSize={19}
                    fontFamily='"PingFang SC", sans-serif'
                    fontWeight={600}
                  >
                    {pt.faction}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              backgroundColor: '#C84B31',
              color: '#FAF3E3',
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 22,
              fontWeight: 700,
              letterSpacing: 3,
              padding: '5px 14px',
              borderRadius: 3,
            }}
          >
            战局舆图
          </span>
          <span
            style={{
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 24,
              color: '#E0B973',
              letterSpacing: 2,
            }}
          >
            {scene.tag}
          </span>
        </div>
        <div
          style={{
            fontFamily: '"Songti SC", "Noto Serif SC", serif',
            fontSize: 40,
            color: '#FAF3E3',
            fontWeight: 700,
            letterSpacing: 1.5,
            textShadow: '0 4px 18px rgba(0,0,0,0.9)',
          }}
        >
          {scene.headline}
        </div>
      </div>

      {/* Faction Legend safely above SubtitleBar (bottom 620px) */}
      <div
        style={{
          position: 'absolute',
          left: 48,
          right: 176,
          bottom: 625,
          display: 'flex',
          justifyContent: 'center',
          gap: 20,
          background: 'rgba(14, 11, 8, 0.78)',
          border: '1px solid rgba(224, 185, 115, 0.28)',
          padding: '8px 16px',
          borderRadius: 6,
        }}
      >
        {[
          { name: '奉系(张作霖)', color: '#D4A359' },
          { name: '西北军(冯玉祥)', color: '#C84B31' },
          { name: '新直系(孙传芳)', color: '#4A7C9B' },
        ].map((f) => (
          <div key={f.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 11,
                height: 11,
                borderRadius: '50%',
                backgroundColor: f.color,
                display: 'inline-block',
              }}
            />
            <span
              style={{
                fontFamily: '"PingFang SC", sans-serif',
                fontSize: 19,
                color: '#EFE5D1',
              }}
            >
              {f.name}
            </span>
          </div>
        ))}
      </div>

      <SubtitleBar
        text={scene.narration}
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.15}
      />
    </AbsoluteFill>
  );
};
