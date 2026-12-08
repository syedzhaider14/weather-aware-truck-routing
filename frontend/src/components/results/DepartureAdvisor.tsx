import { CalendarClock, Sparkles } from 'lucide-react';
import { useState } from 'react';

import type { DepartureSlot, PlanResponse } from '../../api/types';
import { useElementWidth } from '../../hooks/useElementWidth';
import { routeColor } from '../../lib/colors';
import { compactDuration, dateTime, dayHour, miles } from '../../lib/format';
import { levelColor, levelMeta } from '../../lib/risk';
import { useStore } from '../../state/store';
import { Button, RiskIcon, RouteBadge } from '../ui/primitives';

const CHART_H = 96;
const AXIS_H = 18;

function exposure(s: DepartureSlot): string {
  const parts = [
    s.no_travel_mi > 0 && `${miles(s.no_travel_mi)} No Travel`,
    s.severe_mi > 0 && `${miles(s.severe_mi)} Severe`,
    s.high_mi > 0 && `${miles(s.high_mi)} High`,
    s.moderate_mi > 0 && `${miles(s.moderate_mi)} Moderate`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Low risk the whole way';
}

/** Best departure in the next 24 h, re-scored from the forecasts already fetched. */
export function DepartureAdvisor({ plan }: { plan: PlanResponse }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const apply = useStore((s) => s.applyDepartureOffset);
  const loading = useStore((s) => s.planStatus === 'loading');
  const { slots, best_offset_h: bestOffset, improves_on_now: improves } = plan.departure_advisor;
  const tz = plan.routes[0]?.checkpoints[0]?.timezone;
  const best = slots.find((s) => s.offset_h === bestOffset)!;

  const maxAvg = Math.max(0.25, ...slots.map((s) => s.avg_risk));
  const gap = 2;
  const barW = width > 0 ? (width - gap * (slots.length - 1)) / slots.length : 0;
  const shown = hover != null ? slots[hover] : null;

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2.5 rounded-lg border border-line bg-raised/60 p-3">
        {improves ? (
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-risk-moderate" />
        ) : (
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-ink-2" />
        )}
        <div className="min-w-0 text-xs leading-relaxed">
          {improves ? (
            <>
              <p className="font-medium text-ink">
                Leaving {bestOffset} h later ({dateTime(best.departure_time, tz)}) is safer.
              </p>
              <p className="mt-0.5 text-ink-2">
                Best option then: Route {best.route_id} — {exposure(best)}, vs {exposure(slots[0])} now.
              </p>
            </>
          ) : (
            <p className="text-ink-2">
              <span className="font-medium text-ink">Departing as planned is already the best choice</span> in the
              next 24 hours.
            </p>
          )}
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-ink-3">
          <span>Average risk of the best route, by departure time</span>
          <span>bar colour = worst level</span>
        </div>
        <div ref={ref} className="relative" onMouseLeave={() => setHover(null)}>
          {width > 0 && (
            <svg width={width} height={CHART_H + AXIS_H} role="img" aria-label="Risk by departure time">
              <line x1={0} x2={width} y1={CHART_H} y2={CHART_H} stroke="var(--chart-axis)" />
              {slots.map((s, i) => {
                const h = Math.max(3, (s.avg_risk / maxAvg) * (CHART_H - 14));
                const x = i * (barW + gap);
                const isBest = s.offset_h === bestOffset;
                return (
                  <g key={s.offset_h}>
                    <rect
                      x={x}
                      y={CHART_H - h}
                      width={barW}
                      height={h}
                      rx={Math.min(3, barW / 2)}
                      fill={levelColor(s.max_level)}
                      opacity={hover == null || hover === i ? 1 : 0.45}
                    />
                    {isBest && <circle cx={x + barW / 2} cy={CHART_H - h - 7} r={3} fill="var(--ink)" />}
                    {/* Hit target taller and wider than the bar */}
                    <rect
                      x={x - gap / 2}
                      y={0}
                      width={barW + gap}
                      height={CHART_H}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHover(i)}
                      onClick={() => !loading && s.offset_h > 0 && apply(s.offset_h)}
                    />
                    {i % 6 === 0 && (
                      <text
                        x={i === 0 ? x : i === slots.length - 1 ? x + barW : x + barW / 2}
                        y={CHART_H + 13}
                        fill="var(--ink-3)"
                        fontSize={9}
                        textAnchor={i === 0 ? 'start' : i === slots.length - 1 ? 'end' : 'middle'}
                      >
                        {i === 0 ? 'Planned' : dayHour(s.departure_time, tz)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
          {shown && (
            <div
              className="glass pointer-events-none absolute -top-2 z-10 w-56 -translate-y-full rounded-lg px-3 py-2 text-xs"
              style={{ left: Math.min(Math.max(0, (hover ?? 0) * (barW + gap) - 100), width - 224) }}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">
                  {shown.offset_h === 0 ? 'Depart as planned' : `Depart +${shown.offset_h} h`}
                </span>
                <span className="flex items-center gap-1 text-ink-2">
                  <RiskIcon level={shown.max_level} className="h-3 w-3" />
                  {levelMeta(shown.max_level)?.label}
                </span>
              </div>
              <div className="mt-0.5 text-ink-3">{dateTime(shown.departure_time, tz)}</div>
              <div className="mt-1.5 flex items-center gap-1.5 text-ink-2">
                Best: <RouteBadge id={shown.route_id} color={routeColor(shown.route_id)} size="sm" />
                <span className="tabular">{compactDuration(shown.trip_time_s)}</span>
              </div>
              <div className="mt-1 text-ink-2">{exposure(shown)}</div>
              {shown.offset_h > 0 && <div className="mt-1.5 text-[11px] text-ink-3">Click to re-plan with this departure</div>}
            </div>
          )}
        </div>
      </div>

      {improves && (
        <Button variant="secondary" size="sm" className="w-full" disabled={loading} onClick={() => apply(bestOffset)}>
          Re-plan departing {dateTime(best.departure_time, tz)}
        </Button>
      )}
    </div>
  );
}
