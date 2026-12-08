import clsx from 'clsx';
import { ChevronUp, CloudOff, Layers, LoaderCircle, Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { BandScale } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { dateTime, dayHour, miles } from '../../lib/format';
import { type HeatmapMetric, legendGradient } from '../../lib/heatmap';
import { LEVELS } from '../../lib/risk';
import { departureHour, elapsedAtHour, progressAt, sliderStartMs } from '../../lib/timeline';
import { useStore } from '../../state/store';
import { RiskIcon, SegmentedControl, Toggle } from '../ui/primitives';

const HOURS = 48;
const PLAY_SPEED_H_PER_S = 4;

const METRICS: { value: HeatmapMetric; label: string }[] = [
  { value: 'risk', label: 'Risk' },
  { value: 'wind', label: 'Wind' },
  { value: 'rain', label: 'Rain' },
  { value: 'snow', label: 'Snow' },
];

export function LayerPanel() {
  const enabled = useStore((s) => s.heatmapEnabled);
  const setEnabled = useStore((s) => s.setHeatmapEnabled);
  const metric = useStore((s) => s.metric);
  const setMetric = useStore((s) => s.setMetric);
  const showCheckpoints = useStore((s) => s.showCheckpoints);
  const setShowCheckpoints = useStore((s) => s.setShowCheckpoints);
  const status = useStore((s) => s.heatmapStatus);
  const error = useStore((s) => s.heatmapError);
  const grid = useStore((s) => s.heatmap);
  const hasPlan = useStore((s) => s.plan != null);
  // Open by default where there is room; on phones it starts as a button so the map stays visible.
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1024);
  if (!hasPlan) return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="glass pointer-events-auto flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-ink"
        aria-expanded={false}
      >
        <Layers className="h-3.5 w-3.5 text-ink-2" /> Map layers
      </button>
    );
  }

  return (
    <div className="glass pointer-events-auto w-64 space-y-3 rounded-xl p-3">
      <div className="flex items-center gap-2 text-xs font-semibold text-ink">
        <Layers className="h-3.5 w-3.5 text-ink-2" /> Map layers
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="ml-auto rounded p-0.5 text-ink-3 hover:bg-hover hover:text-ink"
          aria-label="Collapse map layers"
          aria-expanded
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
      </div>
      <Toggle checked={enabled} onChange={setEnabled} label="Corridor weather (48 h)" />
      <div className={clsx(!enabled && 'pointer-events-none opacity-40')}>
        <SegmentedControl<HeatmapMetric> ariaLabel="Heatmap variable" size="sm" value={metric} onChange={setMetric} options={METRICS} />
      </div>
      <Toggle checked={showCheckpoints} onChange={setShowCheckpoints} label="Checkpoints" />
      {status === 'loading' && (
        <div className="flex items-center gap-2 text-[11px] text-ink-3">
          <LoaderCircle className="h-3 w-3 animate-spin" /> Loading corridor forecast grid…
        </div>
      )}
      {status === 'error' && (
        <div className="flex items-start gap-2 text-[11px] text-risk-high">
          <CloudOff className="mt-px h-3 w-3 shrink-0" /> {error}
        </div>
      )}
      {status === 'success' && grid && (
        <div className="text-[11px] text-ink-3 tabular">
          {grid.n} forecast cells · ≈{Math.round(grid.cellMi)} mi grid
        </div>
      )}
    </div>
  );
}

function bandTicks(scale: BandScale): string[] {
  const fmt = (v: number) => (scale.unit === 'mph' ? String(v) : v.toFixed(v < 1 ? 2 : 1).replace(/^0\./, '.'));
  return ['0', ...scale.bounds.map(fmt)];
}

export function Legend() {
  const metric = useStore((s) => s.metric);
  const enabled = useStore((s) => s.heatmapEnabled);
  const config = useStore((s) => s.config);
  const hasGrid = useStore((s) => s.heatmap != null);
  const gust = useStore((s) => s.plan?.request.wind_basis === 'gust');
  const theme = useStore((s) => s.theme);
  if (!enabled || !hasGrid || !config) return null;

  if (metric === 'risk') {
    return (
      <div className="glass pointer-events-auto rounded-xl px-3 py-2.5 lg:shrink-0">
        <div className="mb-1.5 text-[11px] font-medium text-ink-2">Weather risk for this load</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 lg:flex-nowrap">
          {LEVELS.map((l) => (
            <span key={l.key} className="flex items-center gap-1 text-[11px] whitespace-nowrap text-ink-2">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: l.color }} />
              <RiskIcon level={l.value} className="h-3 w-3" />
              {l.label}
            </span>
          ))}
        </div>
      </div>
    );
  }
  const scale = config.risk.scales[metric];
  const title = { wind: gust ? 'Wind gusts (mph)' : 'Sustained wind (mph)', rain: 'Rain rate (in/hr)', snow: 'Snowfall rate (in/hr)' }[
    metric
  ];
  const ticks = bandTicks(scale);
  return (
    <div className="glass pointer-events-auto w-72 rounded-xl px-3 py-2.5 lg:shrink-0">
      <div className="mb-1.5 text-[11px] font-medium text-ink-2">{title}</div>
      <div className="h-2.5 rounded-sm" style={{ background: legendGradient(metric, theme) }} />
      <div className="relative mt-1 h-3.5">
        {ticks.map((t, i) => (
          <span
            key={t}
            className="tabular absolute -translate-x-1/2 text-[10px] text-ink-2"
            style={{ left: `${(i / 5) * 100}%` }}
          >
            {i === 4 ? `${t}+` : t}
          </span>
        ))}
      </div>
      <div className="mt-0.5 grid grid-cols-5 text-center text-[10px] text-ink-3">
        {LEVELS.map((l) => (
          <span key={l.key}>{l.short}</span>
        ))}
      </div>
    </div>
  );
}

export function TimeSlider() {
  const plan = useStore((s) => s.plan);
  const hour = useStore((s) => s.hour);
  const playing = useStore((s) => s.playing);
  const setHour = useStore((s) => s.setHour);
  const setPlaying = useStore((s) => s.setPlaying);
  const selectedId = useStore((s) => s.selectedRouteId);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const next = useStore.getState().hour + ((now - last) / 1000) * PLAY_SPEED_H_PER_S;
      last = now;
      if (next >= HOURS) {
        setHour(HOURS);
        setPlaying(false);
        return;
      }
      setHour(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, setHour, setPlaying]);

  if (!plan) return null;
  const start = sliderStartMs(plan);
  const tz = plan.routes[0]?.checkpoints[0]?.timezone;
  const now = start + hour * 3_600_000;
  const elapsed = elapsedAtHour(plan, hour);
  const pct = (hour / HOURS) * 100;

  const depHour = departureHour(plan);
  const togglePlay = () => {
    if (!playing && hour >= HOURS) setHour(depHour);
    setPlaying(!playing);
  };

  return (
    <div className="glass pointer-events-auto w-full max-w-3xl rounded-2xl px-4 py-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-page transition-colors hover:bg-ink/85"
          aria-label={playing ? 'Pause forecast animation' : 'Play forecast animation'}
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="tabular truncate text-sm font-semibold text-ink">{dateTime(now, tz)}</div>
            <div className="tabular shrink-0 text-xs text-ink-3">
              {Math.abs(hour - depHour) < 0.05
                ? 'departure'
                : `departure ${hour > depHour ? '+' : '−'}${Math.abs(hour - depHour).toFixed(Math.abs(hour - depHour) < 10 ? 1 : 0)} h`}
            </div>
          </div>
          <input
            type="range"
            className="slider mt-1 w-full"
            min={0}
            max={HOURS}
            step={0.05}
            value={hour}
            aria-label="Forecast hour"
            aria-valuetext={dateTime(now, tz)}
            style={{ ['--slider-track' as string]: `linear-gradient(90deg, var(--track-fill) ${pct}%, var(--track) ${pct}%)` }}
            onChange={(e) => {
              setPlaying(false);
              setHour(Number(e.target.value));
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                const step = e.key === 'ArrowRight' ? 1 : -1;
                setHour(Math.min(HOURS, Math.max(0, Math.round(hour) + step)));
              } else if (e.key === ' ') {
                e.preventDefault();
                togglePlay();
              }
            }}
          />
          <div className="relative h-3">
            {[0, 12, 24, 36, 48].map((h) => (
              <span
                key={h}
                className={clsx(
                  'tabular absolute text-[10px] whitespace-nowrap text-ink-3',
                  h === 0 ? '' : h === HOURS ? '-translate-x-full' : '-translate-x-1/2',
                  (h === 12 || h === 36) && 'hidden sm:block',
                )}
                style={{ left: `${(h / HOURS) * 100}%` }}
              >
                {h === 0 ? 'Depart' : dayHour(start + h * 3_600_000, tz)}
              </span>
            ))}
          </div>
        </div>
        {Math.abs(hour - depHour) > 0.05 && !playing && (
          <button
            type="button"
            onClick={() => setHour(depHour)}
            className="rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-ink"
            aria-label="Back to departure"
            title="Back to departure"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-2">
        {plan.routes.map((r) => {
          const p = progressAt(r, elapsed);
          const label = {
            waiting: 'not departed',
            driving: `mile ${miles(p.mile).replace(' mi', '')}`,
            break: `break · mi ${p.mile.toFixed(0)}`,
            rest: `10 h rest · mi ${p.mile.toFixed(0)}`,
            arrived: 'arrived',
          }[p.state];
          return (
            <span
              key={r.id}
              className={clsx('flex items-center gap-1.5 text-[11px] tabular', r.id === selectedId ? 'text-ink' : 'text-ink-3')}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: routeColor(r.id) }} />
              {r.id}: {label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
