import clsx from 'clsx';
import { Scale } from 'lucide-react';
import { useEffect, useRef } from 'react';

import type { Factor, RouteResult } from '../../api/types';
import { mph, rate, timeOnly } from '../../lib/format';
import { levelColor } from '../../lib/risk';
import { useStore } from '../../state/store';
import { RiskBadge } from '../ui/primitives';

function Cell({ factor, drivers, children }: { factor: Factor; drivers: Factor[]; children: React.ReactNode }) {
  const driving = drivers.includes(factor);
  return <td className={clsx('px-2 py-1.5 text-right', driving ? 'font-semibold text-ink' : 'text-ink-2')}>{children}</td>;
}

export function CheckpointTable({ route }: { route: RouteResult }) {
  const hovered = useStore((s) => s.hovered);
  const focused = useStore((s) => s.focused);
  const setHovered = useStore((s) => s.setHovered);
  const focus = useStore((s) => s.focusCheckpoint);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const gust = useStore((s) => s.plan?.request.wind_basis === 'gust');

  // Keep a checkpoint picked on the map visible in the table.
  useEffect(() => {
    if (focused?.routeId !== route.id) return;
    bodyRef.current?.querySelector(`[data-index="${focused.index}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focused, route.id]);

  return (
    <div className="scroll-thin max-h-[420px] overflow-auto rounded-lg border border-line">
      <table className="tabular w-full text-xs">
        <thead className="sticky top-0 z-10 bg-raised text-[11px] text-ink-3">
          <tr>
            <th className="px-2 py-2 text-left font-medium">Mile</th>
            <th className="px-2 py-2 text-left font-medium">ETA (local)</th>
            <th className="px-2 py-2 text-right font-medium" title={gust ? 'Gust speed is rated' : 'Sustained speed is rated'}>
              Wind / gust
            </th>
            <th className="px-2 py-2 text-right font-medium">Rain</th>
            <th className="px-2 py-2 text-right font-medium">Snow</th>
            <th className="px-2 py-2 text-right font-medium">°F</th>
            <th className="px-2 py-2 text-left font-medium">Risk</th>
          </tr>
        </thead>
        <tbody ref={bodyRef} onMouseLeave={() => setHovered(null)}>
          {route.checkpoints.map((cp) => {
            const w = cp.weather;
            const drivers = cp.risk?.drivers ?? [];
            const isHover = hovered?.routeId === route.id && hovered.index === cp.index;
            const isFocus = focused?.routeId === route.id && focused.index === cp.index;
            return (
              <tr
                key={cp.index}
                data-index={cp.index}
                onMouseEnter={() => setHovered({ routeId: route.id, index: cp.index })}
                onClick={() => focus({ routeId: route.id, index: cp.index })}
                className={clsx(
                  'cursor-pointer border-t border-line transition-colors',
                  isFocus ? 'bg-hover' : isHover ? 'bg-raised' : 'hover:bg-raised',
                )}
                style={{ boxShadow: `inset 2px 0 0 ${levelColor(cp.risk?.level)}` }}
              >
                <td className="px-2 py-1.5 font-medium text-ink">{cp.mile.toFixed(0)}</td>
                <td className="px-2 py-1.5 whitespace-nowrap text-ink-2">
                  {timeOnly(cp.eta, cp.timezone, true)}
                </td>
                {w ? (
                  <>
                    <Cell factor="wind" drivers={drivers}>
                      {mph(w.wind_mph)}
                      <span className="text-ink-3"> / {mph(w.gust_mph)}</span>
                    </Cell>
                    <Cell factor="rain" drivers={drivers}>
                      {rate(w.rain_in_hr)}
                    </Cell>
                    <Cell factor="snow" drivers={drivers}>
                      {rate(w.snow_in_hr)}
                    </Cell>
                    <td className="px-2 py-1.5 text-right text-ink-2">{w.temp_f?.toFixed(0) ?? '–'}</td>
                  </>
                ) : (
                  <td colSpan={4} className="px-2 py-1.5 text-center text-ink-3">
                    no forecast
                  </td>
                )}
                <td className="px-2 py-1.5">
                  <span className="flex items-center gap-1">
                    <RiskBadge level={cp.risk?.level ?? -1} size="sm" />
                    {cp.risk?.load_rule && (
                      <span title={cp.risk.load_rule} aria-label={cp.risk.load_rule}>
                        <Scale className="h-3.5 w-3.5 text-ink-2" />
                      </span>
                    )}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
