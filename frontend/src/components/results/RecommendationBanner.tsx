import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

import type { PlanResponse } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { STATUS_META, levelMeta } from '../../lib/risk';
import { RiskIcon, RouteBadge } from '../ui/primitives';

export function RecommendationBanner({ plan }: { plan: PlanResponse }) {
  const [open, setOpen] = useState(false);
  const rec = plan.recommendation;
  const status = STATUS_META[rec.status];
  const meta = levelMeta(status.level)!;

  return (
    <section
      className="rounded-xl border p-4"
      style={{ borderColor: `${meta.color}55`, background: `linear-gradient(135deg, ${meta.color}1a, transparent 70%)` }}
      aria-live="polite"
    >
      <div className="flex items-start gap-3">
        <RouteBadge id={rec.route_id} color={routeColor(rec.route_id)} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase" style={{ color: meta.text }}>
            <RiskIcon level={status.level} className="h-3.5 w-3.5" />
            {status.label}
          </div>
          <p className="mt-1 text-sm leading-snug font-medium text-ink">{rec.headline}</p>
        </div>
      </div>
      {rec.reasons.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="flex items-center gap-1 text-xs font-medium text-ink-2 hover:text-ink"
            aria-expanded={open}
          >
            Why Route {rec.route_id}?
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {open && (
            <div className="mt-2 space-y-2">
              <ol className="space-y-1 text-xs leading-relaxed text-ink-2">
                {rec.reasons.map((r) => (
                  <li key={r} className="flex gap-2">
                    <span className="text-ink-3">•</span>
                    {r}
                  </li>
                ))}
              </ol>
              <p className="text-[11px] leading-relaxed text-ink-3">
                Ranking: fewest No-Travel miles, then fewest Severe miles, fewest High miles, lowest distance-weighted
                average risk, and finally shortest travel time (including required rest).
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
