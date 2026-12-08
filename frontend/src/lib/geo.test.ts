import { describe, expect, it } from 'vitest';

import type { RouteResult } from '../api/types';
import { decimate, positionAt, upperIndex } from './geo';
import { progressAt } from './timeline';

describe('upperIndex', () => {
  const arr = [0, 10, 10, 20, 30];
  it('returns the last index whose value is ≤ x', () => {
    expect(upperIndex(arr, -1)).toBe(-1);
    expect(upperIndex(arr, 0)).toBe(0);
    expect(upperIndex(arr, 10)).toBe(2);
    expect(upperIndex(arr, 25)).toBe(3);
    expect(upperIndex(arr, 99)).toBe(4);
  });
});

describe('decimate', () => {
  it('keeps both ends and caps the length', () => {
    const pts = Array.from({ length: 1001 }, (_, i) => i);
    const out = decimate(pts, 11);
    expect(out).toHaveLength(11);
    expect(out[0]).toBe(0);
    expect(out[10]).toBe(1000);
  });
  it('returns short inputs unchanged', () => {
    expect(decimate([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });
});

// A 100-mile trip: drive 1 h to mile 50, a 30-min break (co-located vertex pair), drive 1 h on.
const route = {
  geometry: [
    [0, 0],
    [1, 0],
    [1, 0],
    [2, 0],
  ] as [number, number][],
  track: { mile: [0, 50, 50, 100], elapsed_s: [0, 3600, 5400, 9000] },
  stops: [{ kind: 'break', mile: 50, lat: 0, lon: 1, start_time: '', duration_s: 1800 }],
} as unknown as RouteResult;

describe('positionAt', () => {
  it('interpolates along the track by elapsed time', () => {
    expect(positionAt(route, 1800)).toEqual([0.5, 0]);
    expect(positionAt(route, 7200)).toEqual([1.5, 0]);
  });
  it('holds still during a stop and clamps at both ends', () => {
    expect(positionAt(route, 4000)).toEqual([1, 0]);
    expect(positionAt(route, -60)).toEqual([0, 0]);
    expect(positionAt(route, 1e6)).toEqual([2, 0]);
  });
});

describe('progressAt', () => {
  it('reports the truck state through the trip', () => {
    expect(progressAt(route, -1).state).toBe('waiting');
    expect(progressAt(route, 1800)).toEqual({ mile: 25, state: 'driving' });
    expect(progressAt(route, 4500)).toEqual({ mile: 50, state: 'break' });
    expect(progressAt(route, 9000).state).toBe('arrived');
  });
});
