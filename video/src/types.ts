export interface SfxCue {
  key: 'press' | 'paper' | 'pen' | 'morse' | 'whoosh' | 'drum';
  offsetSec: number;
  volume: number;
}

export interface MapPoint {
  name: string;
  lon: number;
  lat: number;
  faction?: string;
  color?: string;
  pulse?: boolean;
  labelSide?: 'left' | 'right';
}

export interface MapRoute {
  from: { name: string; lon: number; lat: number };
  to: { name: string; lon: number; lat: number };
  label: string;
  color: string;
}

export interface SceneItem {
  id: string;
  type: 'ai_intro' | 'ai_broll' | 'paper_3d' | 'history_map' | 'paper_outro';
  chapter: string;
  tag: string;
  headline: string;
  subline?: string;
  dataCallout?: string;
  narration: string;
  ttsStyle?: string;
  audio: string;
  audioDurationSec?: number;
  durationSec: number;
  veoVideo?: string;
  stillImage?: string;
  kenBurns?: {
    fromScale: number;
    toScale: number;
    fromX: number;
    toX: number;
  };
  fullPage?: string;
  clipImage?: string;
  box2d?: [number, number, number, number];
  mapConfig?: {
    routes: MapRoute[];
    hotspots: MapPoint[];
  };
  sfxCues?: SfxCue[];
}

export interface StoryboardData {
  date: string;
  minguoDate: string;
  weekday: string;
  fps: number;
  width: number;
  height: number;
  title: string;
  subtitle: string;
  bgm: string;
  sfx: Record<string, string>;
  scenes: SceneItem[];
}
