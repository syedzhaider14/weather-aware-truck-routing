import { BedDouble, Coffee } from 'lucide-react';
import { useState } from 'react';

import type { PlanResponse, RouteResult } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { compactDuration, dateTime, duration, miles, rate } from '../../lib/format';
import { RouteBadge, SegmentedControl, Stat } from '../ui/primitives';
import { CheckpointTable } from './CheckpointTable';
import { DepartureAdvisor } from './DepartureAdvisor';
import { RiskProfile } from './RiskProfile';

type Tab = 'profile' | 'checkpoints' | 'departure';

/** Time zone of the checkpoint nearest a mile marker, so stop times read in local time. */
function zoneAt(route: RouteResult, mile: number): string | undefined {
  let best = route.checkpoints[0];
  for (const c of route.checkpoints) if (Math.abs(c.mile - mile) < Math.abs(best.mile - mile)) best = c;
  return best?.timezone;
}

export function RouteDetail({ plan, route }: { plan: PlanResponse; route: RouteResult }) {
  const [tab, setTab] = useState<Tab>('profile');
  const w = route.weather;
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <RouteBadge id={route.id} color={routeColor(route.id)} size="sm" />
        <h2 className="text-sm font-semibold text-ink">Route {route.id} details</h2>
      </div>
      <SegmentedControl<Tab>
        ariaLabel="Route detail view"
        size="sm"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'profile', label: 'Weather profile' },
          { value: 'checkpoints', label: `Checkpoints (${route.checkpoints.length})` },
          { value: 'departure', label: 'Departure window' },
        ]}
      />

      {tab === 'profile' && (
        <div className="space-y-4">
          <RiskProfile route={route} />
          <div className="grid grid-cols-3 gap-3 rounded-lg border border-line p-3">
            <Stat
              label="Peak wind"
              value={w.max_wind_mph != null ? `${w.max_wind_mph.toFixed(0)} mph` : '–'}
              sub={w.max_gust_mph != null ? `gusts ${w.max_gust_mph.toFixed(0)}` : undefined}
            />
            <Stat
              label="Peak rain"
              value={w.max_rain_in_hr != null ? `${rate(w.max_rain_in_hr)} in/hr` : '–'}
              sub={w.max_snow_in_hr ? `snow ${rate(w.max_snow_in_hr)} in/hr` : 'no snow'}
            />
            <Stat
              label="Temperature"
              value={w.min_temp_f != null ? `${w.min_temp_f.toFixed(0)}–${w.max_temp_f?.toFixed(0)}°F` : '–'}
            />
            <Stat label="Driving" value={compactDuration(route.drive_time_s)} />
            <Stat label="Total trip" value={compactDuration(route.trip_time_s)} sub={plan.request.hos_enabled ? 'incl. HOS stops' : 'no stops'} />
            <Stat label="Checkpoints" value={route.checkpoints.length} sub={`every ${plan.request.checkpoint_interval_miles} mi`} />
          </div>
          {route.stops.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Hours-of-service stops</div>
              <ul className="space-y-1.5">
                {route.stops.map((s) => (
                  <li key={`${s.kind}-${s.mile}`} className="flex items-center gap-2 text-xs text-ink-2">
                    {s.kind === 'rest' ? (
                      <BedDouble className="h-3.5 w-3.5 text-ink-3" />
                    ) : (
                      <Coffee className="h-3.5 w-3.5 text-ink-3" />
                    )}
                    <span className="text-ink">{s.kind === 'rest' ? `${duration(s.duration_s)} rest` : '30-min break'}</span>
                    <span className="tabular">at mile {miles(s.mile).replace(' mi', '')}</span>
                    <span className="tabular ml-auto text-ink-3">{dateTime(s.start_time, zoneAt(route, s.mile))}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {tab === 'checkpoints' && <CheckpointTable route={route} />}
      {tab === 'departure' && <DepartureAdvisor plan={plan} />}
    </section>
  );
}
