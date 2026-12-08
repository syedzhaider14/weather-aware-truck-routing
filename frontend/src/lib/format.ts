const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 0 });

export function miles(mi: number): string {
  return `${mi >= 100 ? nf0.format(mi) : nf1.format(mi)} mi`;
}

export function lbs(value: number): string {
  return `${nf0.format(value)} lb`;
}

export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m.toString().padStart(2, '0')} m`;
}

export function compactDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string | undefined, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone ?? 'local'}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { ...opts, timeZone });
    } catch {
      f = new Intl.DateTimeFormat('en-US', opts); // unknown zone → browser local
    }
    fmtCache.set(key, f);
  }
  return f;
}

/** "Thu 3:40 PM CST" in the given IANA zone (checkpoint-local time). */
export function dateTime(iso: string | number | Date, timeZone?: string): string {
  return formatter(timeZone, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

export function timeOnly(iso: string | number | Date, timeZone?: string, withZone = false): string {
  return formatter(timeZone, { hour: 'numeric', minute: '2-digit', ...(withZone ? { timeZoneName: 'short' } : {}) }).format(
    new Date(iso),
  );
}

/** ["Sat 2:48 PM", "MST"]: a local time and its zone, for layouts that set the zone smaller. */
export function zonedParts(iso: string | number | Date, timeZone?: string): [string, string] {
  const parts = formatter(timeZone, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).formatToParts(
    new Date(iso),
  );
  const zone = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  const main = parts
    .filter((p) => p.type !== 'timeZoneName')
    .map((p) => p.value)
    .join('')
    .replace(',', '')
    .trim();
  return [main, zone];
}

export function dayHour(iso: string | number | Date, timeZone?: string): string {
  return formatter(timeZone, { weekday: 'short', hour: 'numeric' }).format(new Date(iso));
}

export function fullDate(iso: string | number | Date, timeZone?: string): string {
  return formatter(timeZone, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

export function rate(inPerHr: number | null): string {
  if (inPerHr == null) return '–';
  if (inPerHr === 0) return '0';
  return inPerHr < 0.01 ? '<0.01' : inPerHr.toFixed(2);
}

/** Whole mph, or a dash when the forecast has no value. */
export function mph(v: number | null): string {
  return v == null ? '–' : v.toFixed(0);
}

/** Value for an <input type="datetime-local"> in the browser's zone. */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Next quarter hour from now, for the default departure. */
export function nextQuarterHour(from = new Date()): Date {
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15);
  return d;
}
