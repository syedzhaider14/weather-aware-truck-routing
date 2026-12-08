import { AlertTriangle, CloudSun, Gauge, Route as RouteIcon, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';

import { lbs } from '../../lib/format';
import { LEVELS } from '../../lib/risk';
import { selectedRouteOf, useStore } from '../../state/store';
import { RiskIcon } from '../ui/primitives';
import { RecommendationBanner } from './RecommendationBanner';
import { RouteCard } from './RouteCard';
import { RouteDetail } from './RouteDetail';

const STEPS = [
  { at: 0, label: 'Resolving places' },
  { at: 1.5, label: 'Requesting truck routes & alternatives' },
  { at: 7, label: 'Placing checkpoints & computing ETAs' },
  { at: 9, label: 'Fetching forecasts at each ETA' },
  { at: 14, label: 'Scoring risk & ranking routes' },
];

function LoadingState() {
  const startedAt = useStore((s) => s.planStartedAt);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const t0 = startedAt ?? Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - t0) / 1000), 250);
    return () => window.clearInterval(id);
  }, [startedAt]);
  const current = STEPS.filter((s) => elapsed >= s.at).length - 1;
  return (
    <div className="space-y-4 p-5" aria-busy="true">
      <ol className="space-y-2">
        {STEPS.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2.5 text-xs">
            <span
              className={
                i < current
                  ? 'h-1.5 w-1.5 rounded-full bg-ink-2'
                  : i === current
                    ? 'h-1.5 w-1.5 animate-pulse rounded-full bg-accent'
                    : 'h-1.5 w-1.5 rounded-full bg-line-strong'
              }
            />
            <span className={i <= current ? 'text-ink-2' : 'text-ink-3'}>{s.label}</span>
          </li>
        ))}
      </ol>
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-2 rounded-xl border border-line p-3.5">
          <div className="skeleton h-4 w-2/3" />
          <div className="skeleton h-6 w-full" />
          <div className="skeleton h-2 w-full" />
        </div>
      ))}
    </div>
  );
}

function EmptyState() {
  const config = useStore((s) => s.config);
  const wind = config?.risk.scales.wind.bounds ?? [25, 35, 45, 55];
  return (
    <div className="space-y-5 p-5 text-sm">
      <div className="grid gap-3">
        {[
          { icon: RouteIcon, title: 'Three route options', body: 'Truck-aware routing (weight, height, length) with distinct alternatives.' },
          { icon: Timer, title: 'Forecast at the truck’s ETA', body: 'Weather is sampled where the truck will be, when it will be there — including rest stops.' },
          { icon: Gauge, title: 'Risk & load rules', body: 'Wind, rain and snow thresholds, escalated for heavy loads in high wind.' },
          { icon: CloudSun, title: '48-hour corridor heatmap', body: 'Scrub through the forecast and watch each truck move along its route.' },
        ].map(({ icon: Icon, title, body }) => (
          <div key={title} className="flex gap-3">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
            <div>
              <div className="text-sm font-medium text-ink">{title}</div>
              <div className="text-xs leading-relaxed text-ink-3">{body}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="rounded-lg border border-line p-3">
        <div className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Wind risk scale</div>
        <div className="flex gap-[2px]">
          {LEVELS.map((l, i) => (
            <div key={l.key} className="flex-1">
              <div className="h-1.5 rounded-sm" style={{ backgroundColor: l.color }} />
              <div className="mt-1 flex items-center gap-1 text-[10px] text-ink-2">
                <RiskIcon level={l.value} className="h-2.5 w-2.5" />
                {l.short}
              </div>
              <div className="tabular text-[10px] text-ink-3">
                {i === 0 ? `<${wind[0]}` : i === 4 ? `≥${wind[3]}` : `${wind[i - 1]}–${wind[i] - 1}`}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ResultsPanel() {
  const plan = useStore((s) => s.plan);
  const status = useStore((s) => s.planStatus);
  const error = useStore((s) => s.planError);
  const selected = useStore(selectedRouteOf);
  const selectRoute = useStore((s) => s.selectRoute);

  if (status === 'loading') return <LoadingState />;

  return (
    <div className="space-y-4 p-5">
      {status === 'error' && error && (
        <div role="alert" className="flex gap-2.5 rounded-lg border border-risk-severe/40 bg-risk-severe/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-risk-severe" />
          <span className="text-ink">{error}</span>
        </div>
      )}
      {!plan && status !== 'error' && <EmptyState />}
      {plan && (
        <>
          <RecommendationBanner plan={plan} />
          {plan.warnings.map((w) => (
            <div key={w} className="flex gap-2 rounded-lg border border-line bg-raised/60 p-2.5 text-xs leading-relaxed text-ink-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-risk-moderate" />
              {w}
            </div>
          ))}
          <section className="space-y-2" aria-label="Route options">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-ink">Route options</h2>
              <span className="text-[11px] text-ink-3">
                {plan.provider.truck_aware ? 'Truck routing' : 'Car routing + truck speeds'} · gross{' '}
                {lbs(plan.assumptions.gross_weight_lbs)}
              </span>
            </div>
            {plan.routes.map((r) => (
              <RouteCard
                key={r.id}
                route={r}
                selected={r.id === selected?.id}
                destinationTz={r.checkpoints[r.checkpoints.length - 1]?.timezone}
                onSelect={() => selectRoute(r.id)}
              />
            ))}
          </section>
          {selected && <RouteDetail plan={plan} route={selected} />}
        </>
      )}
    </div>
  );
}
