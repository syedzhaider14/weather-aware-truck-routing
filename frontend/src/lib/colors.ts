/**
 * Colour roles. Routes are *identity* → categorical slots 1–3 in fixed order (validated
 * all-pairs for colour-vision deficiency on the dark surface). Unselected routes are also
 * dashed and carry direct A/B/C labels, so identity never depends on hue alone.
 */
export const ROUTE_COLORS = ['#338ced', '#e76624', '#00a888'] as const;

export function routeColor(routeId: string): string {
  const idx = routeId.charCodeAt(0) - 65;
  return ROUTE_COLORS[idx] ?? ROUTE_COLORS[0];
}

/** Sequential blue ramp, dark-mode orientation: near-zero recedes into the dark map. */
export const SEQUENTIAL_DARK = ['#0e3d7e', '#1b64be', '#338ced', '#84b9f3', '#cce3fd'] as const;

/** The same blue steps for the light map: near-zero is pale, high values are deep blue. */
export const SEQUENTIAL_LIGHT = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'] as const;

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Piecewise-linear interpolation through evenly spaced colour stops, t ∈ [0, 1]. */
export function rampColor(stops: readonly string[], t: number): Rgb {
  const rgb = stops.map(hexToRgb);
  const x = Math.min(1, Math.max(0, t)) * (rgb.length - 1);
  const i = Math.min(rgb.length - 2, Math.floor(x));
  const f = x - i;
  const a = rgb[i];
  const b = rgb[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
