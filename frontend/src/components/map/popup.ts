import type { Checkpoint, Factor, RouteResult, Stop } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { dateTime, duration, mph, rate } from '../../lib/format';
import { levelMeta } from '../../lib/risk';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

function row(label: string, value: string, driving: boolean): string {
  return `<div class="pop__row${driving ? ' is-driver' : ''}"><span>${label}${driving ? ' ▲' : ''}</span><span class="tabular">${value}</span></div>`;
}

export function checkpointPopup(route: RouteResult, cp: Checkpoint): string {
  const meta = levelMeta(cp.risk?.level);
  const drivers = new Set<Factor>(cp.risk?.drivers ?? []);
  const w = cp.weather;
  const fill = meta?.color ?? '#5c6670';
  const text = meta?.text ?? 'var(--ink-3)';
  return `<div class="pop">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <span class="pop__title">
        <span style="background:${routeColor(route.id)};color:#fff;border-radius:4px;padding:0 5px;font-size:11px">${route.id}</span>
        Mile ${cp.mile.toFixed(0)}
      </span>
      <span style="color:${text};background:${fill}22;border:1px solid ${fill}55;border-radius:999px;padding:0 7px;font-size:11px;font-weight:600">${esc(meta?.label ?? 'No data')}</span>
    </div>
    <div class="pop__muted" style="margin:2px 0 6px">ETA ${esc(dateTime(cp.eta, cp.timezone))}</div>
    ${
      w
        ? [
            row('Wind', `${mph(w.wind_mph)} mph · gust ${mph(w.gust_mph)}`, drivers.has('wind')),
            row('Rain', `${rate(w.rain_in_hr)} in/hr`, drivers.has('rain')),
            row('Snow', `${rate(w.snow_in_hr)} in/hr`, drivers.has('snow')),
            w.temp_f != null ? row('Temp', `${w.temp_f.toFixed(0)}°F`, false) : '',
          ].join('')
        : '<div class="pop__muted">No forecast available for this ETA.</div>'
    }
    ${cp.risk?.load_rule ? `<div class="pop__rule">⚖ ${esc(cp.risk.load_rule)}</div>` : ''}
  </div>`;
}

export function stopPopup(stop: Stop, timezone?: string): string {
  return `<div class="pop pop--compact">
    <div class="pop__title">${stop.kind === 'rest' ? `${duration(stop.duration_s)} rest (HOS)` : '30-min break (HOS)'}</div>
    <div>Mile ${stop.mile.toFixed(0)} · from ${esc(dateTime(stop.start_time, timezone))}</div>
  </div>`;
}
