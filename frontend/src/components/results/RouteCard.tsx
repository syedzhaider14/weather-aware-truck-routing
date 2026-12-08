import clsx from 'clsx';
import { Award } from 'lucide-react';

import type { RouteResult } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { compactDuration, miles, zonedParts } from '../../lib/format';
import { levelMeta } from '../../lib/risk';
import { RiskIcon, RouteBadge } from '../ui/primitives';
import { RiskMilesBar, RiskMilesText } from './RiskMilesBar';

export function RouteCard({
  route,
  selected,
  destinationTz,
  onSelect,
}: {
  route: RouteResult;
  selected: boolean;
  destinationTz?: string;
  onSelect: () => void;
}) {
  const color = routeColor(route.id);
  const worst = levelMeta(route.risk.max_level);
  const arrival = zonedParts(route.arrival_time, destinationTz);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={clsx(
        'group w-full rounded-xl border p-3.5 text-left transition-all',
        selected ? 'border-line-strong bg-raised shadow-lg shadow-black/30' : 'border-line hover:border-line-strong hover:bg-raised/50',
      )}
      style={selected ? { boxShadow: `inset 3px 0 0 ${color}` } : undefined}
    >
      <div className="flex items-start gap-2.5">
        <RouteBadge id={route.id} color={color} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-ink">{route.label}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-3">
            <RiskIcon level={route.risk.max_level} className="h-3 w-3" />
            <span>Worst: {worst?.label ?? 'n/a'}</span>
            <span aria-hidden>·</span>
            <span className="tabular">avg risk {route.risk.avg_risk.toFixed(2)}</span>
          </div>
        </div>
        {route.recommended ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-risk-low/15 px-2 py-0.5 text-[11px] font-semibold text-risk-low ring-1 ring-risk-low/30 ring-inset">
            <Award className="h-3 w-3" /> Recommended
          </span>
        ) : (
          <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-ink-3 ring-1 ring-line ring-inset">
            #{route.rank}
          </span>
        )}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div>
          <div className="text-[11px] text-ink-3">Trip time</div>
          <div className="tabular text-base font-semibold text-ink">{compactDuration(route.trip_time_s)}</div>
        </div>
        <div>
          <div className="text-[11px] text-ink-3">Distance</div>
          <div className="tabular text-base font-semibold text-ink">{miles(route.distance_mi)}</div>
        </div>
        <div className="min-w-0">
          <div className="text-[11px] text-ink-3">Arrive</div>
          <div className="tabular truncate text-sm font-medium text-ink">
            {arrival[0]} <span className="text-[11px] font-normal text-ink-3">{arrival[1]}</span>
          </div>
        </div>
      </div>

      <div className="mt-3">
        <RiskMilesBar route={route} />
        <div className="mt-1.5 text-xs">
          <RiskMilesText route={route} />
        </div>
      </div>

      {route.comparison && <p className="mt-2.5 border-t border-line pt-2 text-xs leading-relaxed text-ink-3">{route.comparison}</p>}
    </button>
  );
}
