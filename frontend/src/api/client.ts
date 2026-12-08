import type { ApiErrorBody, AppConfig, HeatmapResponse, Place, PlanRequest, PlanResponse, WindBasis } from './types';

const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('Network error — check your connection and try again.', 'network', 0);
  }
  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      /* non-JSON error page */
    }
    const message =
      body?.error?.message ??
      (res.status === 429 ? 'Too many requests — please wait a moment.' : `Request failed (HTTP ${res.status}).`);
    throw new ApiError(message, body?.error?.code ?? 'http_error', res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  config: () => request<AppConfig>('/api/config/'),

  geocode: (q: string, signal?: AbortSignal) =>
    request<{ results: Place[] }>(`/api/geocode/?${new URLSearchParams({ q, limit: '6' })}`, { signal }).then(
      (r) => r.results,
    ),

  plan: (body: PlanRequest, signal?: AbortSignal) =>
    request<PlanResponse>('/api/plan/', { method: 'POST', body: JSON.stringify(body), signal }),

  heatmap: (
    body: { paths: [number, number][][]; start_time: string; load_weight_lbs: number; wind_basis: WindBasis; hours?: number },
    signal?: AbortSignal,
  ) => request<HeatmapResponse>('/api/heatmap/', { method: 'POST', body: JSON.stringify(body), signal }),
};
