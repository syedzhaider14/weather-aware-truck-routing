import { describe, expect, it } from 'vitest';

import type { HeatmapResponse } from '../api/types';
import { cellAt, decodeHeatmap, valueAt } from './heatmap';

// 2 × 2 grid with three active cells (grid index 3 is outside the corridor), two hours.
const response: HeatmapResponse = {
  start_time: '2026-01-01T00:00:00Z',
  step_s: 3600,
  hours: 1,
  grid: { cols: 2, rows: 2, west: -100, east: -98, north: 41, south: 39, cell_mi: 60, buffer_mi: 30 },
  active: [0, 1, 2],
  scale: { wind: 10, gust: 10, temp: 10, rain: 1000, snow: 1000 },
  fields: {
    // hour-major: [h0c0, h0c1, h0c2, h1c0, h1c1, h1c2]
    wind: [100, 200, 300, 300, 200, null],
    gust: [150, 250, 350, 350, 250, 450],
    temp: [320, 330, 340, 350, 360, 370],
    rain: [0, 100, 250, 1000, 100, 0],
    snow: [0, 0, 0, 0, 0, 0],
    risk: [0, 1, 2, 3, 1, 0],
  },
};

describe('decodeHeatmap', () => {
  const grid = decodeHeatmap(response);

  it('unpacks fixed-point integers into real units', () => {
    expect(grid.n).toBe(3);
    expect(grid.fields.wind[1]).toBeCloseTo(20);
    expect(grid.fields.rain[2]).toBeCloseTo(0.25);
    expect(grid.fields.risk[3]).toBe(3);
    expect(Number.isNaN(grid.fields.wind[5])).toBe(true);
  });

  it('finds the active cell under a coordinate (Web-Mercator rows)', () => {
    expect(cellAt(grid, -99.5, 40.5)).toBe(0); // top-left
    expect(cellAt(grid, -98.5, 40.5)).toBe(1); // top-right
    expect(cellAt(grid, -99.5, 39.5)).toBe(2); // bottom-left
    expect(cellAt(grid, -98.5, 39.5)).toBe(-1); // inactive
    expect(cellAt(grid, -101, 40)).toBe(-1); // outside the grid
  });

  it('interpolates between hours and tolerates a missing endpoint', () => {
    expect(valueAt(grid, 'wind', 0, 0)).toBeCloseTo(10);
    expect(valueAt(grid, 'wind', 0, 0.5)).toBeCloseTo(20);
    expect(valueAt(grid, 'wind', 0, 1)).toBeCloseTo(30);
    expect(valueAt(grid, 'wind', 2, 0.5)).toBeCloseTo(30); // hour-1 value missing → hold hour 0
  });
});
