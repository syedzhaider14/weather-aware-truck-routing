import { describe, expect, it } from 'vitest';

import type { BandScale } from '../api/types';
import { bandLevel, bandPosition } from './risk';

// Mirrors the backend's /api/config scales (planner/domain/risk.py).
const WIND: BandScale = { unit: 'mph', bounds: [25, 35, 45, 55], severe_upper_inclusive: false };
const RAIN: BandScale = { unit: 'in/hr', bounds: [0.1, 0.25, 0.5, 1.0], severe_upper_inclusive: true };
const SNOW: BandScale = { unit: 'in/hr', bounds: [0.5, 1, 2, 3], severe_upper_inclusive: true };

describe('bandLevel', () => {
  it.each([
    [0, 0],
    [24.9, 0],
    [25, 1],
    [34.9, 1],
    [35, 2],
    [44.9, 2],
    [45, 3],
    [54.9, 3],
    [55, 4],
    [80, 4],
  ])('wind %s mph → level %s', (mph, level) => {
    expect(bandLevel(mph, WIND)).toBe(level);
  });

  it.each([
    [0.09, 0],
    [0.1, 1],
    [0.25, 2],
    [0.5, 3],
    [1.0, 3], // "0.50–1.00" is Severe, inclusive of 1.00
    [1.01, 4], // "> 1.00" is No Travel
  ])('rain %s in/hr → level %s', (rate, level) => {
    expect(bandLevel(rate, RAIN)).toBe(level);
  });

  it.each([
    [0.49, 0],
    [0.5, 1],
    [1, 2],
    [2, 3],
    [3, 3],
    [3.2, 4],
  ])('snow %s in/hr → level %s', (rate, level) => {
    expect(bandLevel(rate, SNOW)).toBe(level);
  });
});

describe('bandPosition', () => {
  it('maps each band onto one unit of a 0–5 colour axis', () => {
    expect(bandPosition(0, WIND)).toBe(0);
    expect(bandPosition(12.5, WIND)).toBeCloseTo(0.5);
    expect(bandPosition(25, WIND)).toBeCloseTo(1);
    expect(bandPosition(40, WIND)).toBeCloseTo(2.5);
    expect(bandPosition(55, WIND)).toBeCloseTo(4);
    expect(bandPosition(500, WIND)).toBe(5);
  });

  it('agrees with bandLevel at every boundary', () => {
    for (const scale of [WIND, RAIN, SNOW]) {
      for (const b of [...scale.bounds, scale.bounds[3] * 1.01]) {
        expect(Math.min(4, Math.floor(bandPosition(b, scale)))).toBe(bandLevel(b, scale));
      }
    }
  });

  it('treats missing or negative values as zero', () => {
    expect(bandPosition(Number.NaN, WIND)).toBe(0);
    expect(bandPosition(-3, RAIN)).toBe(0);
  });
});
