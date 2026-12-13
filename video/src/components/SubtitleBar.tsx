import React from 'react';
import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion';

interface SubtitleBarProps {
  text: string;
  audioDurationSec: number;
  tag?: string;
}

/**
 * Split Chinese narration into natural phrase chunks synced proportionally across audio duration.
 */
function splitPhrases(text: string): string[] {
  const raw = text
    .split(/([，。；：、！？])/)
    .reduce<string[]>((acc, cur) => {
      if (!cur) return acc;
      if (/^[，。；：、！？]$/.test(cur) && acc.length > 0) {
        acc[acc.length - 1] += cur;
      } else {
        acc.push(cur);
      }
      return acc;
    }, []);

  // Merge very short fragments (< 7 chars) with neighbor so subtitles feel steady
  const merged: string[] = [];
  for (const part of raw) {
    const clean = part.trim();
    if (!clean) continue;
    if (merged.length > 0 && (merged[merged.length - 1].length < 8 || clean.length < 7) && merged[merged.length - 1].length + clean.length <= 22) {
      merged[merged.length - 1] += clean;
    } else {
      merged.push(clean);
    }
  }
  return merged.length > 0 ? merged : [text];
}

export const SubtitleBar: React.FC<SubtitleBarProps> = ({
  text,
  audioDurationSec,
  tag,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const phrases = splitPhrases(text);
  const totalChars = phrases.reduce((s, p) => s + p.length, 0) || 1;

  // Map current time to active phrase
  let cursor = 0.08;
  const usableDur = Math.max(1.2, audioDurationSec - 0.12);
  let activePhrase = phrases[phrases.length - 1];
  let phraseProgress = 1;

  for (let i = 0; i < phrases.length; i++) {
    const segDur = (phrases[i].length / totalChars) * usableDur;
    if (t <= cursor + segDur || i === phrases.length - 1) {
      activePhrase = phrases[i];
      phraseProgress = Math.max(0, Math.min(1, (t - cursor) / Math.max(0.25, segDur)));
      break;
    }
    cursor += segDur;
  }

  const fadeIn = interpolate(phraseProgress, [0, 0.14], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const translateY = interpolate(phraseProgress, [0, 0.16], [10, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Strip trailing punctuation for cleaner documentary subtitle aesthetic
  const display = activePhrase.replace(/[，。；：、]+$/, '');

  return (
    <div
      style={{
        position: 'absolute',
        left: 56,
        right: 56,
        bottom: 185,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 16,
        pointerEvents: 'none',
      }}
    >
      {tag && (
        <div
          style={{
            fontFamily: '"PingFang SC", "Noto Sans SC", sans-serif',
            fontSize: 24,
            letterSpacing: 3,
            color: '#E0B973',
            textTransform: 'uppercase',
            textShadow: '0 2px 10px rgba(0,0,0,0.9)',
          }}
        >
          {tag}
        </div>
      )}
      <div
        style={{
          opacity: fadeIn,
          transform: `translateY(${translateY}px)`,
          background: 'rgba(10, 8, 6, 0.72)',
          borderTop: '1px solid rgba(224, 185, 115, 0.35)',
          borderBottom: '1px solid rgba(224, 185, 115, 0.2)',
          padding: '18px 30px',
          borderRadius: 8,
          maxWidth: '94%',
          boxShadow: '0 10px 32px rgba(0,0,0,0.55)',
          backdropFilter: 'blur(8px)',
        }}
      >
        <div
          style={{
            fontFamily: '"Songti SC", "Noto Serif SC", "PingFang SC", serif',
            fontSize: 40,
            lineHeight: 1.42,
            letterSpacing: 2,
            color: '#F6EFE0',
            textAlign: 'center',
            fontWeight: 600,
            textShadow: '0 2px 6px rgba(0,0,0,0.85)',
          }}
        >
          {display}
        </div>
      </div>
    </div>
  );
};
