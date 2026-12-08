import type { RouteResult } from '../api/types';

export type LngLat = [number, number];

/** Index of the last element ≤ x in an ascending array (−1 if none). */
export function upperIndex(arr: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Where the truck is `elapsedS` seconds after departure. The track already contains
 * co-located vertex pairs for HOS stops, so the truck naturally pauses there.
 */
export function positionAt(route: Pick<RouteResult, 'geometry' | 'track'>, elapsedS: number): LngLat {
  const { geometry, track } = route;
  const times = track.elapsed_s;
  if (elapsedS <= times[0]) return geometry[0];
  const last = times.length - 1;
  if (elapsedS >= times[last]) return geometry[last];
  const i = Math.max(0, upperIndex(times, elapsedS));
  const t0 = times[i];
  const t1 = times[i + 1];
  const f = t1 > t0 ? (elapsedS - t0) / (t1 - t0) : 0;
  const a = geometry[i];
  const b = geometry[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/** Evenly thin a polyline to at most `max` points, always keeping both ends. */
export function decimate<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, k) => points[Math.round(k * step)]);
}

function approxMiles(a: LngLat, b: LngLat): number {
  const kx = 69.17 * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  const dx = (a[0] - b[0]) * kx;
  const dy = (a[1] - b[1]) * 69.06;
  return Math.hypot(dx, dy);
}

/**
 * Pick a label anchor on each route where it is farthest from every other route, so the
 * map's route summaries sit where the options visibly diverge instead of piling up.
 */
export function labelAnchors(routes: Pick<RouteResult, 'id' | 'geometry'>[]): Record<string, LngLat> {
  const samples = routes.map((r) => decimate(r.geometry, 120));
  const out: Record<string, LngLat> = {};
  routes.forEach((r, idx) => {
    const own = samples[idx];
    const others = samples.filter((_, j) => j !== idx).flat();
    let best = own[Math.floor(own.length / 2)];
    let bestScore = -1;
    for (let k = Math.floor(own.length * 0.2); k <= Math.floor(own.length * 0.8); k += 1) {
      const p = own[k];
      let nearest = Infinity;
      for (const q of others) nearest = Math.min(nearest, approxMiles(p, q));
      const centrality = 1 - Math.abs(k / own.length - 0.5); // mild preference for mid-route
      const score = (others.length ? nearest : 0) + centrality * 5;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    out[r.id] = best;
  });
  return out;
}

export function mercatorY(lat: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
}
