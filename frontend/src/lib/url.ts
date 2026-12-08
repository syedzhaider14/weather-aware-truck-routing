import type { Interval, PlaceValue, WindBasis } from '../api/types';

export interface TripForm {
  origin: PlaceValue;
  destination: PlaceValue;
  /** `YYYY-MM-DDTHH:mm` in the browser's time zone (datetime-local input value). */
  departureLocal: string;
  loadLbs: number;
  interval: Interval;
  hos: boolean;
  windBasis: WindBasis;
}

function placeParams(prefix: string, p: PlaceValue, q: URLSearchParams) {
  if (!p.label) return;
  q.set(prefix, p.label);
  if (p.lat != null && p.lon != null) q.set(`${prefix}ll`, `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`);
}

function readPlace(prefix: string, q: URLSearchParams): PlaceValue | null {
  const label = q.get(prefix);
  if (!label) return null;
  const ll = q.get(`${prefix}ll`)?.split(',').map(Number);
  return ll && ll.length === 2 && ll.every(Number.isFinite) ? { label, lat: ll[0], lon: ll[1] } : { label };
}

/** Shareable link: everything needed to re-run the same plan. */
export function formToQuery(form: TripForm): string {
  const q = new URLSearchParams();
  placeParams('from', form.origin, q);
  placeParams('to', form.destination, q);
  q.set('depart', new Date(form.departureLocal).toISOString());
  q.set('load', String(form.loadLbs));
  q.set('every', String(form.interval));
  if (!form.hos) q.set('hos', '0');
  if (form.windBasis === 'gust') q.set('wind', 'gust');
  return q.toString();
}

export function queryToForm(search: string): Partial<TripForm> | null {
  const q = new URLSearchParams(search);
  const origin = readPlace('from', q);
  const destination = readPlace('to', q);
  if (!origin || !destination) return null;
  const out: Partial<TripForm> = { origin, destination };
  const depart = q.get('depart');
  if (depart && !Number.isNaN(Date.parse(depart))) {
    const d = new Date(depart);
    const pad = (n: number) => n.toString().padStart(2, '0');
    out.departureLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const load = Number(q.get('load'));
  if (Number.isFinite(load) && load >= 0) out.loadLbs = load;
  const every = Number(q.get('every'));
  if (every === 10 || every === 25 || every === 50) out.interval = every;
  if (q.get('hos') === '0') out.hos = false;
  if (q.get('wind') === 'gust') out.windBasis = 'gust';
  return out;
}
