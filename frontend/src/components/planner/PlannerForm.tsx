import clsx from 'clsx';
import { ArrowDownUp, ChevronDown, Clock, Pencil, Route, Settings2 } from 'lucide-react';
import { useState } from 'react';

import type { Interval, PlaceValue } from '../../api/types';
import { fullDate, lbs, nextQuarterHour, toLocalInput } from '../../lib/format';
import { useStore } from '../../state/store';
import { Button, SegmentedControl, Spinner, Toggle } from '../ui/primitives';
import { LoadWeightField } from './LoadWeightField';
import { PlaceInput } from './PlaceInput';

const EXAMPLES: { name: string; origin: PlaceValue; destination: PlaceValue }[] = [
  {
    name: 'Denver → Salt Lake City',
    origin: { label: 'Denver, CO', lat: 39.7392, lon: -104.9903 },
    destination: { label: 'Salt Lake City, UT', lat: 40.7608, lon: -111.891 },
  },
  {
    name: 'Chicago → Denver',
    origin: { label: 'Chicago, IL', lat: 41.8781, lon: -87.6298 },
    destination: { label: 'Denver, CO', lat: 39.7392, lon: -104.9903 },
  },
  {
    name: 'Dallas → Atlanta',
    origin: { label: 'Dallas, TX', lat: 32.7767, lon: -96.797 },
    destination: { label: 'Atlanta, GA', lat: 33.749, lon: -84.388 },
  },
  {
    name: 'Seattle → Boise',
    origin: { label: 'Seattle, WA', lat: 47.6062, lon: -122.3321 },
    destination: { label: 'Boise, ID', lat: 43.615, lon: -116.2023 },
  },
];

export function PlannerForm() {
  const form = useStore((s) => s.form);
  const config = useStore((s) => s.config);
  const setForm = useStore((s) => s.setForm);
  const submit = useStore((s) => s.submitPlan);
  const loading = useStore((s) => s.planStatus === 'loading');
  const collapsed = useStore((s) => s.formCollapsed && s.plan != null);
  const setCollapsed = useStore((s) => s.setFormCollapsed);
  const [advanced, setAdvanced] = useState(false);

  const maxDays = config?.max_departure_days_ahead ?? 7;
  const now = new Date();
  const minDeparture = toLocalInput(new Date(now.getTime() - 60 * 60 * 1000));
  const maxDeparture = toLocalInput(new Date(now.getTime() + maxDays * 24 * 3600 * 1000));

  if (collapsed) {
    return (
      <div className="border-b border-line px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-ink">
              {form.origin.label} <span className="text-ink-3">→</span> {form.destination.label}
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-3">
              <span className="tabular">{fullDate(new Date(form.departureLocal))}</span>
              <span className="tabular">{lbs(form.loadLbs)}</span>
              <span>every {form.interval} mi</span>
              {!form.hos && <span>no HOS stops</span>}
              {form.windBasis === 'gust' && <span>gust-based</span>}
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setCollapsed(false)} aria-label="Edit trip">
            <Pencil className="h-3.5 w-3.5" /> Edit
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="space-y-4 border-b border-line px-5 py-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="relative space-y-3">
        <PlaceInput
          label="Origin"
          icon="origin"
          placeholder="City, address or place"
          value={form.origin}
          onChange={(origin) => setForm({ origin })}
        />
        <PlaceInput
          label="Destination"
          icon="destination"
          placeholder="City, address or place"
          value={form.destination}
          onChange={(destination) => setForm({ destination })}
        />
        <button
          type="button"
          onClick={() => setForm({ origin: form.destination, destination: form.origin })}
          className="absolute top-[52px] right-2 z-10 rounded-md border border-line bg-panel p-1.5 text-ink-3 hover:text-ink"
          aria-label="Swap origin and destination"
          title="Swap"
        >
          <ArrowDownUp className="h-3.5 w-3.5" />
        </button>
      </div>

      <div>
        <label htmlFor="departure" className="label">
          Departure
        </label>
        <div className="flex gap-2">
          <input
            id="departure"
            type="datetime-local"
            className="field tabular"
            value={form.departureLocal}
            min={minDeparture}
            max={maxDeparture}
            onChange={(e) => setForm({ departureLocal: e.target.value })}
          />
          <Button
            variant="secondary"
            className="shrink-0"
            onClick={() => setForm({ departureLocal: toLocalInput(nextQuarterHour()) })}
            title="Depart at the next quarter hour"
          >
            <Clock className="h-4 w-4" /> Now
          </Button>
        </div>
      </div>

      <LoadWeightField
        value={form.loadLbs}
        onChange={(loadLbs) => setForm({ loadLbs })}
        rules={config?.risk.load_rules ?? []}
      />

      <div>
        <span className="label">Weather checkpoint every</span>
        <SegmentedControl<Interval>
          ariaLabel="Checkpoint interval"
          value={form.interval}
          onChange={(interval) => setForm({ interval })}
          options={(config?.checkpoint_intervals_miles ?? [10, 25, 50]).map((v) => ({ value: v, label: `${v} mi` }))}
        />
      </div>

      <div className="rounded-lg border border-line">
        <button
          type="button"
          onClick={() => setAdvanced((a) => !a)}
          className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-ink-2 hover:text-ink"
          aria-expanded={advanced}
        >
          <span className="flex items-center gap-2">
            <Settings2 className="h-3.5 w-3.5" /> Truck & risk options
          </span>
          <ChevronDown className={clsx('h-4 w-4 transition-transform', advanced && 'rotate-180')} />
        </button>
        {advanced && (
          <div className="space-y-4 border-t border-line px-3 py-3">
            <Toggle
              checked={form.hos}
              onChange={(hos) => setForm({ hos })}
              label="Hours-of-service stops"
              description="30-min break after 8 h of driving and a 10-h rest after 11 h. Shifts every downstream ETA — and so which forecast hour applies."
            />
            <div>
              <span className="mb-1.5 block text-sm text-ink">Wind measure for risk</span>
              <SegmentedControl
                ariaLabel="Wind measure"
                size="sm"
                value={form.windBasis}
                onChange={(windBasis) => setForm({ windBasis })}
                options={[
                  { value: 'sustained', label: 'Sustained', title: 'Mean wind speed (per the thresholds)' },
                  { value: 'gust', label: 'Gusts', title: 'Peak gusts — more conservative for high-profile loads' },
                ]}
              />
            </div>
            {config && (
              <p className="text-xs leading-relaxed text-ink-3">
                ETAs cap truck speed at {config.truck.max_speed_mph} mph; routing assumes a{' '}
                {lbs(config.truck.tare_weight_lbs)} tractor-trailer plus your load.
              </p>
            )}
          </div>
        )}
      </div>

      <Button type="submit" variant="primary" className="w-full" disabled={loading}>
        {loading ? <Spinner /> : <Route className="h-4 w-4" />}
        {loading ? 'Planning routes…' : 'Plan routes'}
      </Button>

      <div>
        <div className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Try an example</div>
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.name}
              type="button"
              disabled={loading}
              onClick={() => {
                setForm({ origin: ex.origin, destination: ex.destination });
                void submit();
              }}
              className="rounded-full border border-line px-2.5 py-1 text-xs text-ink-2 transition-colors hover:border-line-strong hover:bg-hover hover:text-ink disabled:opacity-50"
            >
              {ex.name}
            </button>
          ))}
        </div>
      </div>
    </form>
  );
}
