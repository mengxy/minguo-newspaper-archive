import React from 'react';
import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion';

interface SubtitleBarProps {
  text: string;
  audioDurationSec: number;
}

/**
 * Split Chinese narration into crisp, short-video punchy chunks (8-14 chars max)
 * so viewers scan each beat effortlessly in 1.2-2.2s.
 */
function splitShortPhrases(text: string): string[] {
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

  const chunks: string[] = [];
  for (const part of raw) {
    const clean = part.trim();
    if (!clean) continue;
    if (clean.length > 15) {
      const mid = Math.ceil(clean.length / 2);
      chunks.push(clean.slice(0, mid));
      chunks.push(clean.slice(mid));
    } else if (
      chunks.length > 0 &&
      (chunks[chunks.length - 1].length < 5 || clean.length < 5) &&
      chunks[chunks.length - 1].length + clean.length <= 14
    ) {
      chunks[chunks.length - 1] += clean;
    } else {
      chunks.push(clean);
    }
  }
  return chunks.length > 0 ? chunks : [text];
}

export const SubtitleBar: React.FC<SubtitleBarProps> = ({
  text,
  audioDurationSec,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const phrases = splitShortPhrases(text);
  const totalChars = phrases.reduce((s, p) => s + p.length, 0) || 1;

  let cursor = 0.04;
  const usableDur = Math.max(0.9, audioDurationSec - 0.06);
  let activePhrase = phrases[phrases.length - 1];
  let phraseProgress = 1;

  for (let i = 0; i < phrases.length; i++) {
    const segDur = (phrases[i].length / totalChars) * usableDur;
    if (t <= cursor + segDur || i === phrases.length - 1) {
      activePhrase = phrases[i];
      phraseProgress = Math.max(0, Math.min(1, (t - cursor) / Math.max(0.2, segDur)));
      break;
    }
    cursor += segDur;
  }

  const fadeIn = interpolate(phraseProgress, [0, 0.12], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const scale = interpolate(phraseProgress, [0, 0.14], [0.96, 1.0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const display = activePhrase.replace(/[，。；：、]+$/, '');

  /**
   * Positioned at bottom: 470px (y ≈ 1320-1450px), left: 48px, right: 176px
   * 100% clear of Douyin / WeChat Channels / Xiaohongshu bottom captions & right action buttons.
   */
  return (
    <div
      style={{
        position: 'absolute',
        left: 48,
        right: 176,
        bottom: 470,
        display: 'flex',
        justifyContent: 'center',
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          opacity: fadeIn,
          transform: `scale(${scale})`,
          background: 'rgba(10, 8, 6, 0.8)',
          borderLeft: '4px solid #E0B973',
          borderRight: '4px solid #E0B973',
          padding: '14px 26px',
          borderRadius: 8,
          maxWidth: '100%',
          boxShadow: '0 10px 28px rgba(0,0,0,0.68)',
        }}
      >
        <div
          style={{
            fontFamily: '"PingFang SC", "Noto Sans SC", "Songti SC", sans-serif',
            fontSize: 44,
            lineHeight: 1.32,
            letterSpacing: 1.5,
            color: '#FFF8EB',
            textAlign: 'center',
            fontWeight: 700,
            textShadow: '0 2px 8px rgba(0,0,0,0.95)',
          }}
        >
          {display}
        </div>
      </div>
    </div>
  );
};
