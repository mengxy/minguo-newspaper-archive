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

// Simple equirectangular projection tuned for North/Central/East China (103..128E, 26..45N)
function project(lon: number, lat: number): [number, number] {
  const minLon = 104.0;
  const maxLon = 127.0;
  const minLat = 27.5;
  const maxLat = 44.5;
  const x = ((lon - minLon) / (maxLon - minLon)) * 1080;
  const y = ((maxLat - lat) / (maxLat - minLat)) * 1120 + 260;
  return [x, y];
}

// Stylized historical coastline + Yellow River / Yangtze River curves for authentic military map backdrop
const COASTLINE_POINTS: [number, number][] = [
  [124.4, 40.0], [122.1, 39.0], [121.2, 38.8], [121.8, 40.2], [120.8, 40.8],
  [119.5, 39.9], [117.8, 39.0], [118.9, 37.8], [120.7, 37.6], [122.6, 37.4],
  [121.8, 36.7], [120.3, 36.0], [119.4, 34.8], [120.6, 33.4], [121.9, 31.3],
  [121.5, 30.3], [122.2, 29.8], [121.4, 28.4], [120.4, 27.2],
];

const YELLOW_RIVER: [number, number][] = [
  [106.2, 38.4], [108.8, 40.6], [111.2, 40.2], [110.6, 37.5],
  [110.25, 34.54], [112.4, 34.8], [114.6, 35.0], [116.8, 36.6], [119.1, 37.8],
];

const YANGTZE_RIVER: [number, number][] = [
  [106.5, 29.5], [111.3, 30.7], [114.3, 30.58], [116.0, 29.7],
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

  // Camera smoothly glides from Northeast/Tianjin (first half) to Tongguan/Lingbao (second half)
  const midFrame = Math.round(durationInFrames * 0.48);
  const camScale = interpolate(frame, [0, midFrame, durationInFrames], [1.18, 1.32, 1.48], {
    extrapolateRight: 'clamp',
  });
  const camX = interpolate(frame, [0, midFrame, durationInFrames], [-140, -70, 165], {
    extrapolateRight: 'clamp',
  });
  const camY = interpolate(frame, [0, midFrame, durationInFrames], [110, 45, -75], {
    extrapolateRight: 'clamp',
  });

  // Route 1 draw progress (Fengtian -> Tianjin)
  const r1Prog = interpolate(frame, [Math.round(fps * 0.8), Math.round(fps * 3.8)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  // Route 2 draw progress (Tongguan -> Lingbao)
  const r2Prog = interpolate(frame, [midFrame - Math.round(fps * 0.5), midFrame + Math.round(fps * 2.4)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const pulseScale = 1 + 0.65 * Math.sin((frame / fps) * 4.5);
  const pulseOpacity = 0.55 - 0.35 * Math.sin((frame / fps) * 4.5);

  return (
    <AbsoluteFill style={{ backgroundColor: '#17130E' }}>
      {/* Warm archival tactical map canvas */}
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(circle at 50% 45%, #2B231A 0%, #1B1610 62%, #0F0C09 100%)',
          overflow: 'hidden',
        }}
      >
        <svg
          width={1080}
          height={1920}
          style={{
            transform: `translate(${camX}px, ${camY}px) scale(${camScale})`,
            transformOrigin: '540px 820px',
          }}
        >
          {/* Lat/Lon tactical grid */}
          {[108, 112, 116, 120, 124].map((lon) => {
            const [x] = project(lon, 35);
            return (
              <line
                key={`lon-${lon}`}
                x1={x}
                y1={120}
                x2={x}
                y2={1550}
                stroke="rgba(224, 185, 115, 0.09)"
                strokeWidth={1}
                strokeDasharray="6 8"
              />
            );
          })}
          {[30, 34, 38, 42].map((lat) => {
            const [, y] = project(115, lat);
            return (
              <line
                key={`lat-${lat}`}
                x1={0}
                y1={y}
                x2={1080}
                y2={y}
                stroke="rgba(224, 185, 115, 0.09)"
                strokeWidth={1}
                strokeDasharray="6 8"
              />
            );
          })}

          {/* Coastline */}
          <path
            d={toPath(COASTLINE_POINTS)}
            fill="none"
            stroke="rgba(224, 185, 115, 0.38)"
            strokeWidth={3}
          />
          {/* Yellow River & Yangtze River */}
          <path
            d={toPath(YELLOW_RIVER)}
            fill="none"
            stroke="rgba(166, 146, 108, 0.32)"
            strokeWidth={3.5}
          />
          <path
            d={toPath(YANGTZE_RIVER)}
            fill="none"
            stroke="rgba(116, 152, 174, 0.36)"
            strokeWidth={4}
          />

          {/* Dynamic animated routes */}
          {routes.map((route, idx) => {
            const [x1, y1] = project(route.from.lon, route.from.lat);
            const [x2, y2] = project(route.to.lon, route.to.lat);
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - 48;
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
                  strokeDasharray="16 10"
                  pathLength={100}
                  strokeDashoffset={100 - prog * 100}
                  style={{ filter: `drop-shadow(0 0 10px ${route.color})` }}
                />
                {prog > 0.45 && (
                  <text
                    x={mx}
                    y={my - 14}
                    textAnchor="middle"
                    fill="#FAF3E3"
                    fontSize={22}
                    fontFamily='"Songti SC", "Noto Serif SC", serif'
                    fontWeight={700}
                    style={{ textShadow: '0 2px 8px #000' }}
                  >
                    {route.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* City & Battleground Hotspots */}
          {hotspots.map((pt) => {
            const [x, y] = project(pt.lon, pt.lat);
            const color = pt.color || '#E0B973';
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
                <circle
                  cx={x}
                  cy={y}
                  r={10}
                  fill={color}
                  stroke="#FAF3E3"
                  strokeWidth={2.5}
                />
                <text
                  x={x + 18}
                  y={y - 6}
                  fill="#FAF3E3"
                  fontSize={26}
                  fontFamily='"Songti SC", "Noto Serif SC", serif'
                  fontWeight={700}
                >
                  {pt.name}
                </text>
                {pt.faction && (
                  <text
                    x={x + 18}
                    y={y + 22}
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

      {/* Top Header */}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span
            style={{
              backgroundColor: '#C84B31',
              color: '#FAF3E3',
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 24,
              fontWeight: 700,
              letterSpacing: 3,
              padding: '6px 16px',
              borderRadius: 3,
            }}
          >
            战局舆图
          </span>
          <span
            style={{
              fontFamily: '"Songti SC", "Noto Serif SC", serif',
              fontSize: 26,
              color: '#E0B973',
              letterSpacing: 3,
            }}
          >
            {scene.tag}
          </span>
        </div>
        <div
          style={{
            fontFamily: '"Songti SC", "Noto Serif SC", serif',
            fontSize: 44,
            color: '#FAF3E3',
            fontWeight: 700,
            letterSpacing: 2,
            textShadow: '0 4px 18px rgba(0,0,0,0.9)',
          }}
        >
          {scene.headline}
        </div>
      </div>

      {/* Faction Legend (bottom-left above subtitle) */}
      <div
        style={{
          position: 'absolute',
          left: 56,
          bottom: 390,
          display: 'flex',
          gap: 24,
          background: 'rgba(14, 11, 8, 0.72)',
          border: '1px solid rgba(224, 185, 115, 0.28)',
          padding: '10px 20px',
          borderRadius: 6,
        }}
      >
        {[
          { name: '奉系(张作霖)', color: '#D4A359' },
          { name: '西北军(冯玉祥)', color: '#C84B31' },
          { name: '新直系(孙传芳)', color: '#4A7C9B' },
        ].map((f) => (
          <div key={f.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: '50%',
                backgroundColor: f.color,
                display: 'inline-block',
              }}
            />
            <span
              style={{
                fontFamily: '"PingFang SC", sans-serif',
                fontSize: 20,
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
        audioDurationSec={scene.audioDurationSec || scene.durationSec - 0.6}
      />
    </AbsoluteFill>
  );
};
