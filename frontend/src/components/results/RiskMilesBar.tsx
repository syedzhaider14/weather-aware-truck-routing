import type { RouteResult } from '../../api/types';
import { miles } from '../../lib/format';
import { LEVELS, UNKNOWN_COLOR } from '../../lib/risk';

/** Stacked miles-by-risk-level bar (Low → No Travel), 2 px surface gaps between fills. */
export function RiskMilesBar({ route, height = 8 }: { route: RouteResult; height?: number }) {
  const parts = [
    ...LEVELS.map((l) => ({ key: l.key, label: l.label, color: l.color, mi: route.risk.miles_by_level[l.key] })),
    { key: 'unknown', label: 'No forecast', color: UNKNOWN_COLOR, mi: route.risk.unknown_mi },
  ].filter((p) => p.mi > 0);
  const total = parts.reduce((s, p) => s + p.mi, 0) || 1;

  return (
    <div className="flex w-full gap-[2px]" style={{ height }} role="img" aria-label={describe(route)}>
      {parts.map((p, i) => (
        <div
          key={p.key}
          title={`${p.label}: ${miles(p.mi)} (${Math.round((p.mi / total) * 100)}%)`}
          className="min-w-[3px]"
          style={{
            width: `${(p.mi / total) * 100}%`,
            backgroundColor: p.color,
            borderTopLeftRadius: i === 0 ? 4 : 0,
            borderBottomLeftRadius: i === 0 ? 4 : 0,
            borderTopRightRadius: i === parts.length - 1 ? 4 : 0,
            borderBottomRightRadius: i === parts.length - 1 ? 4 : 0,
          }}
        />
      ))}
    </div>
  );
}

function describe(route: RouteResult): string {
  return LEVELS.map((l) => `${l.label} ${miles(route.risk.miles_by_level[l.key])}`).join(', ');
}

/** Text companion to the bar: the non-Low exposure, worst first. */
export function RiskMilesText({ route }: { route: RouteResult }) {
  const items = [...LEVELS]
    .reverse()
    .filter((l) => l.value > 0 && route.risk.miles_by_level[l.key] > 0)
    .map((l) => ({ ...l, mi: route.risk.miles_by_level[l.key] }));
  if (items.length === 0) return <span className="text-ink-3">All miles Low risk</span>;
  return (
    <span className="flex flex-wrap gap-x-2.5 gap-y-0.5">
      {items.map((l) => (
        <span key={l.key} className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: l.color }} aria-hidden />
          <span className="text-ink-2">{l.label}</span>
          <span className="tabular font-medium text-ink">{miles(l.mi)}</span>
        </span>
      ))}
    </span>
  );
}
