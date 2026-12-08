/**
 * Corridor heatmap: decoding the API grid and rasterising one forecast hour.
 *
 * Rendering pipeline per frame (≈1–3 ms):
 *   1. colour each active cell for the (fractional) hour via a 256-entry lookup table,
 *      blending the two neighbouring forecast hours for smooth playback;
 *   2. upsample with Catmull-Rom (interpolating — a lone Severe cell keeps its colour at its
 *      centre instead of being blurred away) on premultiplied RGBA, so the transparent area
 *      outside the corridor fades out cleanly;
 *   3. write into a small canvas that MapLibre stretches over the grid's Mercator bounds
 *      with GPU linear filtering.
 */
import type { BandScale, Factor, HeatmapField, HeatmapResponse } from '../api/types';
import { SEQUENTIAL_DARK, SEQUENTIAL_LIGHT, hexToRgb, rampColor } from './colors';
import { mercatorY } from './geo';
import { LEVELS, bandPosition } from './risk';
import type { Theme } from './theme';

export type HeatmapMetric = 'risk' | 'wind' | 'rain' | 'snow';

export interface HeatmapGrid {
  cols: number;
  rows: number;
  west: number;
  east: number;
  north: number;
  south: number;
  cellMi: number;
  /** Row-major grid index of each active cell. */
  active: Int32Array;
  /** Grid index → active index, or −1. */
  lookup: Int32Array;
  n: number;
  hours: number;
  startMs: number;
  stepMs: number;
  /** Hour-major (`hour * n + cell`), real units, NaN where missing. */
  fields: Record<HeatmapField, Float32Array>;
}

export function decodeHeatmap(res: HeatmapResponse): HeatmapGrid {
  const n = res.active.length;
  const fields = {} as Record<HeatmapField, Float32Array>;
  for (const key of Object.keys(res.fields) as HeatmapField[]) {
    const raw = res.fields[key];
    const scale = key === 'risk' ? 1 : res.scale[key];
    const arr = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      const v = raw[i];
      arr[i] = v == null ? Number.NaN : v / scale;
    }
    fields[key] = arr;
  }
  const { cols, rows } = res.grid;
  const lookup = new Int32Array(cols * rows).fill(-1);
  res.active.forEach((g, i) => {
    lookup[g] = i;
  });
  return {
    cols,
    rows,
    west: res.grid.west,
    east: res.grid.east,
    north: res.grid.north,
    south: res.grid.south,
    cellMi: res.grid.cell_mi,
    active: Int32Array.from(res.active),
    lookup,
    n,
    hours: res.hours,
    startMs: Date.parse(res.start_time),
    stepMs: res.step_s * 1000,
    fields,
  };
}

/** Active-cell index under a map coordinate, or −1. */
export function cellAt(grid: HeatmapGrid, lng: number, lat: number): number {
  const col = Math.floor(((lng - grid.west) / (grid.east - grid.west)) * grid.cols);
  const yTop = mercatorY(grid.north);
  const row = Math.floor(((yTop - mercatorY(lat)) / (yTop - mercatorY(grid.south))) * grid.rows);
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return -1;
  return grid.lookup[row * grid.cols + col];
}

/** Field value for an active cell at a fractional hour (linear between hours). */
export function valueAt(grid: HeatmapGrid, field: HeatmapField, cell: number, hour: number): number {
  const h0 = Math.max(0, Math.min(grid.hours, Math.floor(hour)));
  const h1 = Math.min(grid.hours, h0 + 1);
  const f = Math.min(1, Math.max(0, hour - h0));
  const a = grid.fields[field][h0 * grid.n + cell];
  const b = grid.fields[field][h1 * grid.n + cell];
  if (Number.isNaN(b) || f === 0) return a;
  if (Number.isNaN(a)) return b;
  return a + (b - a) * f;
}

// --- colour lookup tables -------------------------------------------------------------

type Lut = Float32Array; // 256 × premultiplied RGBA in 0–1

// Low risk is a faint tint so the corridor stays visible without washing out the routes.
const RISK_ALPHA = [0.05, 0.5, 0.62, 0.72, 0.8];

function riskLut(): Lut {
  const lut = new Float32Array(256 * 4);
  const rgb = LEVELS.map((l) => hexToRgb(l.color));
  for (let i = 0; i < 256; i += 1) {
    const x = (i / 255) * 4;
    const k = Math.min(3, Math.floor(x));
    const f = x - k;
    const a = RISK_ALPHA[k] + (RISK_ALPHA[k + 1] - RISK_ALPHA[k]) * f;
    for (let c = 0; c < 3; c += 1) lut[i * 4 + c] = ((rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f) / 255) * a;
    lut[i * 4 + 3] = a;
  }
  return lut;
}

function sequentialLut(stops: readonly string[]): Lut {
  const lut = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i += 1) {
    const t = i / 255;
    const a = t < 0.012 ? 0 : 0.1 + 0.78 * t ** 0.85;
    const [r, g, b] = rampColor(stops, t);
    lut[i * 4] = (r / 255) * a;
    lut[i * 4 + 1] = (g / 255) * a;
    lut[i * 4 + 2] = (b / 255) * a;
    lut[i * 4 + 3] = a;
  }
  return lut;
}

// Each mode gets its own sequential ramp, so "more" always means more contrast against the
// basemap: dark → light on the dark map, light → dark on the light map.
function lutsFor(stops: readonly string[]): Record<HeatmapMetric, Lut> {
  const seq = sequentialLut(stops);
  return { risk: riskLut(), wind: seq, rain: seq, snow: seq };
}

const LUTS: Record<Theme, Record<HeatmapMetric, Lut>> = {
  dark: lutsFor(SEQUENTIAL_DARK),
  light: lutsFor(SEQUENTIAL_LIGHT),
};

/** CSS gradient matching a metric's lookup table (for the legend). */
export function legendGradient(metric: HeatmapMetric, theme: Theme = 'dark'): string {
  if (metric === 'risk') return '';
  const lut = LUTS[theme][metric];
  const stops = Array.from({ length: 11 }, (_, k) => {
    const i = Math.round((k / 10) * 255) * 4;
    const a = lut[i + 3];
    const ch = (c: number) => (a > 0 ? Math.round((lut[i + c] / a) * 255) : 0);
    return `rgba(${ch(0)},${ch(1)},${ch(2)},${Math.max(a, 0.08).toFixed(2)}) ${k * 10}%`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

// --- renderer -------------------------------------------------------------------------

function catmullRom(f: number): [number, number, number, number] {
  const f2 = f * f;
  const f3 = f2 * f;
  return [(-f3 + 2 * f2 - f) / 2, (3 * f3 - 5 * f2 + 2) / 2, (-3 * f3 + 4 * f2 + f) / 2, (f3 - f2) / 2];
}

/** For each output pixel: the 4 source taps (−1 = outside) and their weights. */
function taps(outSize: number, srcSize: number, k: number) {
  const idx = new Int32Array(outSize * 4);
  const w = new Float32Array(outSize * 4);
  for (let x = 0; x < outSize; x += 1) {
    const u = (x + 0.5) / k - 0.5;
    const i = Math.floor(u);
    const ws = catmullRom(u - i);
    for (let j = 0; j < 4; j += 1) {
      const s = i - 1 + j;
      idx[x * 4 + j] = s >= 0 && s < srcSize ? s : -1;
      w[x * 4 + j] = ws[j];
    }
  }
  return { idx, w };
}

export class HeatmapRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly grid: HeatmapGrid;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly k: number;
  private readonly width: number;
  private readonly height: number;
  private readonly cells: Float32Array;
  private readonly tmp: Float32Array;
  private readonly image: ImageData;
  private readonly hTaps: ReturnType<typeof taps>;
  private readonly vTaps: ReturnType<typeof taps>;
  private readonly scales: Record<Factor, BandScale>;

  constructor(grid: HeatmapGrid, scales: Record<Factor, BandScale>, maxSide = 512) {
    this.grid = grid;
    this.scales = scales;
    this.k = Math.max(2, Math.min(12, Math.floor(maxSide / Math.max(grid.cols, grid.rows))));
    this.width = grid.cols * this.k;
    this.height = grid.rows * this.k;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    this.cells = new Float32Array(grid.cols * grid.rows * 4);
    this.tmp = new Float32Array(grid.rows * this.width * 4);
    this.image = ctx.createImageData(this.width, this.height);
    this.hTaps = taps(this.width, grid.cols, this.k);
    this.vTaps = taps(this.height, grid.rows, this.k);
  }

  /** Lookup-table index (0–255) for a raw value of `metric`, or −1 when missing. */
  private lutIndex(metric: HeatmapMetric, value: number): number {
    if (Number.isNaN(value)) return -1;
    const t = metric === 'risk' ? value / 4 : bandPosition(value, this.scales[metric]) / 5;
    return Math.round(Math.min(1, Math.max(0, t)) * 255);
  }

  /** Draw ``metric`` at a fractional hour. ``source`` lets "wind" read gusts instead. */
  render(metric: HeatmapMetric, hour: number, source: HeatmapField = metric, theme: Theme = 'dark'): void {
    const { grid, cells } = this;
    const lut = LUTS[theme][metric];
    const field = grid.fields[source];
    const h0 = Math.max(0, Math.min(grid.hours, Math.floor(hour)));
    const h1 = Math.min(grid.hours, h0 + 1);
    const f = Math.min(1, Math.max(0, hour - h0));

    cells.fill(0);
    for (let i = 0; i < grid.n; i += 1) {
      const a = this.lutIndex(metric, field[h0 * grid.n + i]);
      const b = f > 0 ? this.lutIndex(metric, field[h1 * grid.n + i]) : a;
      const o = grid.active[i] * 4;
      for (let c = 0; c < 4; c += 1) {
        const va = a < 0 ? 0 : lut[a * 4 + c];
        const vb = b < 0 ? va : lut[b * 4 + c];
        cells[o + c] = va + (vb - va) * f;
      }
    }
    this.upsample();
    this.ctx.putImageData(this.image, 0, 0);
  }

  private upsample(): void {
    const { cols, rows } = this.grid;
    const { width: W, height: H, cells, tmp } = this;
    const { idx: hi, w: hw } = this.hTaps;
    const { idx: vi, w: vw } = this.vTaps;

    for (let r = 0; r < rows; r += 1) {
      const rowBase = r * cols;
      for (let x = 0; x < W; x += 1) {
        let c0 = 0;
        let c1 = 0;
        let c2 = 0;
        let c3 = 0;
        for (let j = 0; j < 4; j += 1) {
          const s = hi[x * 4 + j];
          if (s < 0) continue;
          const wt = hw[x * 4 + j];
          const o = (rowBase + s) * 4;
          c0 += cells[o] * wt;
          c1 += cells[o + 1] * wt;
          c2 += cells[o + 2] * wt;
          c3 += cells[o + 3] * wt;
        }
        const t = (r * W + x) * 4;
        tmp[t] = c0;
        tmp[t + 1] = c1;
        tmp[t + 2] = c2;
        tmp[t + 3] = c3;
      }
    }

    const data = this.image.data;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        let c0 = 0;
        let c1 = 0;
        let c2 = 0;
        let c3 = 0;
        for (let j = 0; j < 4; j += 1) {
          const s = vi[y * 4 + j];
          if (s < 0) continue;
          const wt = vw[y * 4 + j];
          const o = (s * W + x) * 4;
          c0 += tmp[o] * wt;
          c1 += tmp[o + 1] * wt;
          c2 += tmp[o + 2] * wt;
          c3 += tmp[o + 3] * wt;
        }
        // Catmull-Rom can overshoot: clamp, keep premultiplied colour ≤ alpha, then un-premultiply.
        const a = Math.min(1, Math.max(0, c3));
        const p = (y * W + x) * 4;
        if (a < 0.004) {
          data[p + 3] = 0;
          continue;
        }
        data[p] = (Math.min(a, Math.max(0, c0)) / a) * 255;
        data[p + 1] = (Math.min(a, Math.max(0, c1)) / a) * 255;
        data[p + 2] = (Math.min(a, Math.max(0, c2)) / a) * 255;
        data[p + 3] = a * 255;
      }
    }
  }

  /** Corner coordinates for MapLibre's canvas source (TL, TR, BR, BL). */
  get coordinates(): [[number, number], [number, number], [number, number], [number, number]] {
    const { west, east, north, south } = this.grid;
    return [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ];
  }
}
