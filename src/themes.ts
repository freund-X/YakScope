import type { StackLayer } from './core/context';
import type { LegendRole } from './types';

export type MapTheme = 'midnight' | 'alpine' | 'transit';

export interface MapThemeMeta {
  id: MapTheme;
  label: string;
  shortDesc: string;
  polarity: 'dark' | 'light';
  is2D: boolean;
}

export const MAP_THEMES: MapThemeMeta[] = [
  {
    id: 'midnight',
    label: 'Midnight',
    shortDesc: 'Dark 3D architectural',
    polarity: 'dark',
    is2D: false,
  },
  {
    id: 'alpine',
    label: 'Alpine Topo',
    shortDesc: 'Daylight 3D topo map',
    polarity: 'light',
    is2D: false,
  },
  {
    id: 'transit',
    label: 'Pocket Transit',
    shortDesc: 'Flat 2D metro diagram',
    polarity: 'light',
    is2D: true,
  },
];

export const THEME_ROLE_COLORS: Record<MapTheme, Record<LegendRole, string>> = {
  midnight: {
    pillar: '#f6c56e',
    feature: '#63dff5',
    spike: '#b295ff',
    decision: '#55dfb4',
    bugfix: '#ff847b',
    ghost: '#8895ad',
  },
  alpine: {
    pillar: '#b86b00',
    feature: '#0077a8',
    spike: '#662BDF',
    decision: '#0d7a5f',
    bugfix: '#c83e3b',
    ghost: '#767d92',
  },
  transit: {
    pillar: '#d97706',
    feature: '#0284c7',
    spike: '#662BDF',
    decision: '#059669',
    bugfix: '#dc2626',
    ghost: '#787570',
  },
};

export const THEME_LAYER_COLORS: Record<'dark' | 'light', Record<StackLayer, string>> = {
  dark: {
    frontend: '#63dff5',
    backend: '#bba2ff',
    database: '#fb923c',
    '3d': '#f6c56e',
    infra: '#9aa7c0',
    docs: '#acd7ff',
    tests: '#55dfb4',
  },
  light: {
    frontend: '#0077a8',
    backend: '#662BDF',
    database: '#c2410c',
    '3d': '#b86b00',
    infra: '#64708a',
    docs: '#2f6ea8',
    tests: '#0d7a5f',
  },
};

export const THEME_ATTENTION_COLORS: Record<
  'dark' | 'light',
  { branch: string; collisions: string; 'split-chat': string; stalled: string }
> = {
  dark: {
    branch: '#f6c56e',
    collisions: '#55dfb4',
    'split-chat': '#bba2ff',
    stalled: '#9aa7c0',
  },
  light: {
    branch: '#b86b00',
    collisions: '#0d7a5f',
    'split-chat': '#662BDF',
    stalled: '#64708a',
  },
};

export function isLightTheme(theme: MapTheme): boolean {
  return theme !== 'midnight';
}

export function is2DTheme(theme: MapTheme): boolean {
  return theme === 'transit';
}

export function getThemeMeta(theme: MapTheme): MapThemeMeta {
  return MAP_THEMES.find((m) => m.id === theme) ?? MAP_THEMES[0];
}

export function getRoleColors(theme: MapTheme): Record<LegendRole, string> {
  return THEME_ROLE_COLORS[theme];
}

export function getLayerColors(theme: MapTheme): Record<StackLayer, string> {
  return THEME_LAYER_COLORS[isLightTheme(theme) ? 'light' : 'dark'];
}

export function getAttentionColors(theme: MapTheme): {
  branch: string;
  collisions: string;
  'split-chat': string;
  stalled: string;
} {
  return THEME_ATTENTION_COLORS[isLightTheme(theme) ? 'light' : 'dark'];
}

export const THEME_STORAGE_KEY = 'yakscope.mapTheme';
export const THEME_HINT_SEEN_KEY = 'yakscope.themeHintSeen';

export function isMapTheme(v: unknown): v is MapTheme {
  return v === 'midnight' || v === 'alpine' || v === 'transit';
}

export function readStoredTheme(): MapTheme | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isMapTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredTheme(theme: MapTheme): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors inside sandboxed iframes
  }
}

export function detectInitialTheme(hostTheme?: 'light' | 'dark'): MapTheme {
  const stored = readStoredTheme();
  if (stored) return stored;
  if (hostTheme === 'light') return 'alpine';
  if (hostTheme === 'dark') return 'midnight';
  try {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: light)').matches
    ) {
      return 'alpine';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return 'midnight';
}

export function hasSeenThemeHint(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    return window.localStorage.getItem(THEME_HINT_SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

export function markThemeHintSeen(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(THEME_HINT_SEEN_KEY, '1');
  } catch {
    // Ignore storage errors inside sandboxed iframes
  }
}
