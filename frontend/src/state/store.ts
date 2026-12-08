import { create } from 'zustand';

import { ApiError, api } from '../api/client';
import type { AppConfig, PlanResponse } from '../api/types';
import { nextQuarterHour, toLocalInput } from '../lib/format';
import { decimate } from '../lib/geo';
import { type HeatmapGrid, type HeatmapMetric, decodeHeatmap } from '../lib/heatmap';
import { type Theme, type ThemePref, applyTheme, readThemePref, resolveTheme, saveThemePref } from '../lib/theme';
import { departureHour } from '../lib/timeline';
import { type TripForm, formToQuery } from '../lib/url';

type Status = 'idle' | 'loading' | 'success' | 'error';

export interface CheckpointRef {
  routeId: string;
  index: number;
}

interface State {
  config: AppConfig | null;
  form: TripForm;
  formCollapsed: boolean;

  plan: PlanResponse | null;
  planStatus: Status;
  planError: string | null;
  planStartedAt: number | null;

  selectedRouteId: string | null;
  hovered: CheckpointRef | null;
  focused: CheckpointRef | null;

  heatmap: HeatmapGrid | null;
  heatmapStatus: Status;
  heatmapError: string | null;
  heatmapEnabled: boolean;
  metric: HeatmapMetric;
  showCheckpoints: boolean;

  /** Hours after the departure hour shown by the time slider (fractional). */
  hour: number;
  playing: boolean;

  themePref: ThemePref;
  /** The mode actually shown (``themePref`` resolved against the OS setting). */
  theme: Theme;
}

interface Actions {
  loadConfig: () => Promise<void>;
  setForm: (patch: Partial<TripForm>) => void;
  setFormCollapsed: (collapsed: boolean) => void;
  submitPlan: () => Promise<void>;
  applyDepartureOffset: (hours: number) => void;
  selectRoute: (id: string) => void;
  setHovered: (ref: CheckpointRef | null) => void;
  focusCheckpoint: (ref: CheckpointRef | null) => void;
  setHeatmapEnabled: (enabled: boolean) => void;
  setMetric: (metric: HeatmapMetric) => void;
  setShowCheckpoints: (show: boolean) => void;
  setHour: (hour: number) => void;
  setPlaying: (playing: boolean) => void;
  setThemePref: (pref: ThemePref) => void;
  /** Re-resolve "system" after the OS colour scheme changes. */
  syncSystemTheme: () => void;
}

export const DEFAULT_FORM: TripForm = {
  origin: { label: '' },
  destination: { label: '' },
  departureLocal: toLocalInput(nextQuarterHour()),
  loadLbs: 38_000,
  interval: 25,
  hos: true,
  windBasis: 'sustained',
};

let planAbort: AbortController | null = null;
let heatmapAbort: AbortController | null = null;

function message(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : 'Something went wrong.';
}

export const useStore = create<State & Actions>()((set, get) => ({
  config: null,
  form: DEFAULT_FORM,
  formCollapsed: false,
  plan: null,
  planStatus: 'idle',
  planError: null,
  planStartedAt: null,
  selectedRouteId: null,
  hovered: null,
  focused: null,
  heatmap: null,
  heatmapStatus: 'idle',
  heatmapError: null,
  heatmapEnabled: true,
  metric: 'risk',
  showCheckpoints: true,
  hour: 0,
  playing: false,
  themePref: readThemePref(),
  theme: resolveTheme(readThemePref()),

  loadConfig: async () => {
    try {
      set({ config: await api.config() });
    } catch (err) {
      console.error('Failed to load config', err);
    }
  },

  setForm: (patch) => set((s) => ({ form: { ...s.form, ...patch } })),
  setFormCollapsed: (formCollapsed) => set({ formCollapsed }),

  submitPlan: async () => {
    const { form } = get();
    if (!form.origin.label.trim() || !form.destination.label.trim()) {
      set({ planStatus: 'error', planError: 'Enter both an origin and a destination.' });
      return;
    }
    const departure = new Date(form.departureLocal);
    if (Number.isNaN(departure.getTime())) {
      set({ planStatus: 'error', planError: 'Enter a valid departure date and time.' });
      return;
    }
    planAbort?.abort();
    heatmapAbort?.abort();
    const ctrl = new AbortController();
    planAbort = ctrl;
    set({
      planStatus: 'loading',
      planError: null,
      planStartedAt: Date.now(),
      playing: false,
      heatmapStatus: 'idle',
      heatmapError: null,
    });
    try {
      const plan = await api.plan(
        {
          origin: form.origin,
          destination: form.destination,
          departure_time: departure.toISOString(),
          load_weight_lbs: form.loadLbs,
          checkpoint_interval_miles: form.interval,
          hos_enabled: form.hos,
          wind_basis: form.windBasis,
        },
        ctrl.signal,
      );
      set({
        plan,
        planStatus: 'success',
        selectedRouteId: plan.recommendation.route_id,
        hovered: null,
        focused: null,
        heatmap: null,
        hour: departureHour(plan),
        formCollapsed: true,
        // Keep what the user typed, but adopt resolved coordinates for re-plans and sharing.
        form: {
          ...get().form,
          origin: { ...plan.request.origin },
          destination: { ...plan.request.destination },
        },
      });
      window.history.replaceState(null, '', `?${formToQuery(get().form)}`);
      void loadHeatmap(plan);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      set({ planStatus: 'error', planError: message(err) });
    }
  },

  applyDepartureOffset: (hours) => {
    const plan = get().plan;
    if (!plan) return;
    const dep = new Date(Date.parse(plan.request.departure_time) + hours * 3_600_000);
    get().setForm({ departureLocal: toLocalInput(dep) });
    void get().submitPlan();
  },

  selectRoute: (selectedRouteId) => set({ selectedRouteId, focused: null }),
  setHovered: (hovered) => {
    const cur = get().hovered;
    if (cur?.routeId === hovered?.routeId && cur?.index === hovered?.index) return;
    set({ hovered });
  },
  focusCheckpoint: (focused) => set(focused ? { focused, selectedRouteId: focused.routeId } : { focused }),
  setHeatmapEnabled: (heatmapEnabled) => set({ heatmapEnabled }),
  setMetric: (metric) => set({ metric }),
  setShowCheckpoints: (showCheckpoints) => set({ showCheckpoints }),
  setHour: (hour) => set({ hour }),
  setPlaying: (playing) => set({ playing }),

  setThemePref: (themePref) => {
    saveThemePref(themePref);
    const theme = resolveTheme(themePref);
    applyTheme(theme);
    set({ themePref, theme });
  },
  syncSystemTheme: () => {
    if (get().themePref !== 'system') return;
    const theme = resolveTheme('system');
    applyTheme(theme);
    set({ theme });
  },
}));

async function loadHeatmap(plan: PlanResponse): Promise<void> {
  heatmapAbort?.abort();
  const ctrl = new AbortController();
  heatmapAbort = ctrl;
  useStore.setState({ heatmapStatus: 'loading', heatmapError: null });
  try {
    const res = await api.heatmap(
      {
        paths: plan.routes.map((r) => decimate(r.geometry, 400).map(([lon, lat]) => [lat, lon] as [number, number])),
        start_time: plan.request.departure_time,
        load_weight_lbs: plan.request.load_weight_lbs,
        wind_basis: plan.request.wind_basis,
        hours: 48,
      },
      ctrl.signal,
    );
    if (useStore.getState().plan?.id !== plan.id) return;
    useStore.setState({ heatmap: decodeHeatmap(res), heatmapStatus: 'success' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    useStore.setState({ heatmapStatus: 'error', heatmapError: message(err) });
  }
}

/** Convenience selectors. */
export const selectedRouteOf = (s: State) => s.plan?.routes.find((r) => r.id === s.selectedRouteId) ?? null;
