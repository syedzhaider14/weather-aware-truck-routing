import type { BandScale, RiskKey, RiskLevelValue, RouteStatus } from '../api/types';

/**
 * Risk levels use the fixed status palette (good → warning → serious → critical) plus a
 * violet "No Travel" step. Colour never carries the level alone: every use is paired with
 * the label and/or the level icon.
 */
export interface LevelMeta {
  value: RiskLevelValue;
  key: RiskKey;
  label: string;
  short: string;
  /** Fill colour for marks (map lines, bars, heatmap): the fixed status palette, same in both modes. */
  color: string;
  /** Text colour to use on top of `color`. */
  ink: string;
  /** Colour for status text and icons on the page surface: a CSS variable that follows the mode. */
  text: string;
}

export const LEVELS: readonly LevelMeta[] = [
  { value: 0, key: 'low', label: 'Low', short: 'Low', color: '#0aac23', ink: '#ffffff', text: 'var(--risk-low)' },
  { value: 1, key: 'moderate', label: 'Moderate', short: 'Mod', color: '#fbb315', ink: '#0b0b0b', text: 'var(--risk-moderate)' },
  { value: 2, key: 'high', label: 'High', short: 'High', color: '#f18a59', ink: '#0b0b0b', text: 'var(--risk-high)' },
  { value: 3, key: 'severe', label: 'Severe', short: 'Sev', color: '#dc3c3d', ink: '#ffffff', text: 'var(--risk-severe)' },
  { value: 4, key: 'no_travel', label: 'No Travel', short: 'No-go', color: '#b44ee0', ink: '#ffffff', text: 'var(--risk-no-travel)' },
];

export const UNKNOWN_COLOR = '#5c6670';

export function levelMeta(level: number | null | undefined): LevelMeta | null {
  return level == null || level < 0 ? null : (LEVELS[level] ?? null);
}

export function levelColor(level: number | null | undefined): string {
  return levelMeta(level)?.color ?? UNKNOWN_COLOR;
}

export const STATUS_META: Record<RouteStatus, { label: string; level: RiskLevelValue }> = {
  clear: { label: 'Clear', level: 0 },
  caution: { label: 'Caution', level: 1 },
  danger: { label: 'Severe weather', level: 3 },
  no_travel: { label: 'No travel', level: 4 },
};

/**
 * Position of a value on its threshold scale, 0–5: band index (Low=0 … No Travel=4) plus the
 * fraction through that band. Colour ramps use this so legend ticks land on the official
 * thresholds no matter how unevenly they are spaced (0.10, 0.25, 0.50, 1.00 in/hr …).
 */
export function bandPosition(value: number, scale: BandScale): number {
  if (!(value > 0)) return 0;
  const [b0, b1, b2, b3] = scale.bounds;
  const edges = [0, b0, b1, b2, b3];
  for (let i = 0; i < 4; i += 1) {
    const lo = edges[i];
    const hi = edges[i + 1];
    if (value < hi) return i + (value - lo) / (hi - lo);
    // Rain/snow Severe includes its upper bound (1.00 in/hr rain is Severe, not No Travel).
    if (scale.severe_upper_inclusive && i === 3 && value === hi) return 4 - 1e-6;
  }
  const width = b3 - b2;
  return 4 + Math.min(1, (value - b3) / width);
}

/** Classify a value exactly as the backend does (``BandScale.level`` in risk.py). */
export function bandLevel(value: number, scale: BandScale): RiskLevelValue {
  const b = scale.bounds;
  for (let i = 0; i < 4; i += 1) {
    if (value < b[i] || (scale.severe_upper_inclusive && i === 3 && value === b[i])) return i as RiskLevelValue;
  }
  return 4;
}
