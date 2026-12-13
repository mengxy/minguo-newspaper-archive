import React from 'react';
import { Composition } from 'remotion';
import storyboardRaw from './data/storyboard-1926-12-14.json';
import type { StoryboardData } from './types';
import { BainianVertical, getTotalFrames } from './BainianVertical';

const storyboard = storyboardRaw as unknown as StoryboardData;

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="BainianVertical"
      component={BainianVertical}
      durationInFrames={getTotalFrames()}
      fps={storyboard.fps}
      width={storyboard.width}
      height={storyboard.height}
    />
  );
};
