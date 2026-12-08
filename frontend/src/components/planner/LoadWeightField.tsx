import { Info } from 'lucide-react';
import { useId } from 'react';

import type { LoadRule } from '../../api/types';
import { levelMeta } from '../../lib/risk';

const MAX = 80_000;

/** Load weight with live feedback on which of the brief's wind/load rules apply. */
export function LoadWeightField({
  value,
  onChange,
  rules,
}: {
  value: number;
  onChange: (v: number) => void;
  rules: LoadRule[];
}) {
  const id = useId();
  const thresholds = [...new Set(rules.map((r) => r.load_over_lbs).filter((v): v is number => v != null))];
  const active = rules.filter((r) => r.load_over_lbs != null && value > r.load_over_lbs);
  const pct = Math.min(100, (value / MAX) * 100);

  return (
    <div>
      <div className="flex items-end justify-between">
        <label htmlFor={id} className="label">
          Load weight
        </label>
      </div>
      <div className="relative">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={0}
          max={120_000}
          step={500}
          className="field tabular pr-10"
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(Math.max(0, Number(e.target.value)))}
        />
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-ink-3">lb</span>
      </div>
      <div className="relative mt-2">
        <input
          type="range"
          aria-label="Load weight slider"
          className="slider w-full"
          min={0}
          max={MAX}
          step={500}
          value={Math.min(value, MAX)}
          style={{ ['--slider-track' as string]: `linear-gradient(90deg, var(--track-fill) ${pct}%, var(--track) ${pct}%)` }}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {thresholds.map((t) => (
          <span
            key={t}
            className="pointer-events-none absolute -bottom-3.5 -translate-x-1/2 text-[10px] text-ink-3 tabular"
            style={{ left: `${(t / MAX) * 100}%` }}
          >
            {t / 1000}k
          </span>
        ))}
      </div>
      <div className="mt-5 flex gap-2 rounded-lg border border-line bg-raised/60 px-3 py-2 text-xs leading-relaxed text-ink-2">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3" />
        {active.length === 0 ? (
          <span>Standard wind thresholds apply. Load rules start above {Math.min(...thresholds).toLocaleString()} lb.</span>
        ) : (
          <span>
            Heavy-load rules active:{' '}
            {active.map((r, i) => (
              <span key={r.id}>
                {i > 0 && '; '}
                wind {r.wind_min_mph}–{(r.wind_max_mph ?? 0) - 1} mph →{' '}
                <span className="font-medium" style={{ color: levelMeta(r.level)?.text }}>
                  {levelMeta(r.level)?.label}
                </span>
              </span>
            ))}
            .
          </span>
        )}
      </div>
    </div>
  );
}
