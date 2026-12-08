import type { PlanResponse, RouteResult } from '../api/types';
import { upperIndex } from './geo';

const HOUR_MS = 3_600_000;

/** The time slider's hour 0: departure rounded down to the hour (matches the heatmap grid). */
export function sliderStartMs(plan: PlanResponse): number {
  const dep = Date.parse(plan.request.departure_time);
  return Math.floor(dep / HOUR_MS) * HOUR_MS;
}

/** Slider position of the departure itself (departure minutes past the hour, in hours). */
export function departureHour(plan: PlanResponse): number {
  return (Date.parse(plan.request.departure_time) - sliderStartMs(plan)) / HOUR_MS;
}

/** Seconds after departure at slider hour ``hour``. */
export function elapsedAtHour(plan: PlanResponse, hour: number): number {
  return (sliderStartMs(plan) + hour * HOUR_MS - Date.parse(plan.request.departure_time)) / 1000;
}

export type TruckState = 'waiting' | 'driving' | 'break' | 'rest' | 'arrived';

export function progressAt(route: RouteResult, elapsedS: number): { mile: number; state: TruckState } {
  const { mile, elapsed_s: t } = route.track;
  if (elapsedS < 0) return { mile: 0, state: 'waiting' };
  if (elapsedS >= t[t.length - 1]) return { mile: mile[mile.length - 1], state: 'arrived' };
  const i = Math.max(0, upperIndex(t, elapsedS));
  const span = t[i + 1] - t[i];
  const f = span > 0 ? (elapsedS - t[i]) / span : 0;
  const m = mile[i] + (mile[i + 1] - mile[i]) * f;
  if (mile[i + 1] === mile[i] && span > 0) {
    const stop = route.stops.find((s) => Math.abs(s.mile - m) < 0.6);
    if (stop) return { mile: m, state: stop.kind };
  }
  return { mile: m, state: 'driving' };
}
