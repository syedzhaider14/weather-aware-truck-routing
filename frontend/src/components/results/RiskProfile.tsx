import { useMemo } from 'react';

import type { Checkpoint, RouteResult } from '../../api/types';
import { useElementWidth } from '../../hooks/useElementWidth';
import { dateTime, miles, mph, rate } from '../../lib/format';
import { upperIndex } from '../../lib/geo';
import { LEVELS, levelColor } from '../../lib/risk';
import { useStore } from '../../state/store';
import { RiskBadge } from '../ui/primitives';

const PAD_L = 36;
const PAD_R = 52;
const STRIP_Y = 18;
const STRIP_H = 12;
const WIND_Y = 54;
const WIND_H = 92;
const PRECIP_Y = WIND_Y + WIND_H + 34;
const PRECIP_H = 64;
const AXIS_Y = PRECIP_Y + PRECIP_H;
const HEIGHT = AXIS_Y + 26;

const DEFAULT_WIND_BOUNDS = [25, 35, 45, 55];
// CSS variables (see index.css), so the chart follows the light/dark mode.
const RAIN_COLOR = 'var(--chart-rain)';
const INK = 'var(--ink)';
const INK2 = 'var(--ink-2)';
const INK3 = 'var(--ink-3)';
const GRID = 'var(--chart-grid)';
const AXIS = 'var(--chart-axis)';
const SURFACE = 'var(--panel)';

function niceStep(total: number, target = 5): number {
  const steps = [5, 10, 25, 50, 100, 200, 250, 500, 1000];
  return steps.find((s) => total / s <= target) ?? 1000;
}

function linePath(points: Checkpoint[], x: (m: number) => number, y: (c: Checkpoint) => number | null): string {
  let d = '';
  let pen = false;
  for (const c of points) {
    const v = y(c);
    if (v == null) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${x(c.mile).toFixed(1)},${v.toFixed(1)}`;
    pen = true;
  }
  return d;
}

/**
 * Weather along the selected route, by mile: the risk band, then wind and precipitation
 * as separate panels (one axis each). Hovering is linked with the map and the table.
 */
export function RiskProfile({ route }: { route: RouteResult }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const hovered = useStore((s) => s.hovered);
  const setHovered = useStore((s) => s.setHovered);
  const focus = useStore((s) => s.focusCheckpoint);
  const windScale = useStore((s) => s.config?.risk.scales.wind.bounds) ?? DEFAULT_WIND_BOUNDS;
  const gustBasis = useStore((s) => s.plan?.request.wind_basis === 'gust');

  const cps = route.checkpoints;
  const total = route.distance_mi || 1;
  const plotW = Math.max(10, width - PAD_L - PAD_R);
  const x = (m: number) => PAD_L + (m / total) * plotW;

  const { windMax, precipMax } = useMemo(() => {
    let w = 30;
    let p = 0.1;
    for (const c of cps) {
      if (!c.weather) continue;
      const { wind_mph, gust_mph, rain_in_hr, snow_in_hr } = c.weather;
      w = Math.max(w, (gust_mph ?? 0) * 1.1, (wind_mph ?? 0) * 1.1);
      p = Math.max(p, (rain_in_hr ?? 0) * 1.15, (snow_in_hr ?? 0) * 1.15);
    }
    return { windMax: Math.ceil(w / 10) * 10, precipMax: p };
  }, [cps]);

  const yWind = (v: number) => WIND_Y + WIND_H - (v / windMax) * WIND_H;
  // Missing values break the line instead of dropping it to zero.
  const yWindOf = (v: number | null | undefined) => (v == null ? null : yWind(v));
  const yPrecip = (v: number) => PRECIP_Y + PRECIP_H - (v / precipMax) * PRECIP_H;
  const yPrecipOf = (v: number | null | undefined) => (v == null ? null : yPrecip(v));

  const active = hovered?.routeId === route.id ? cps[hovered.index] : undefined;
  const step = niceStep(total);
  const ticks = Array.from({ length: Math.floor(total / step) + 1 }, (_, k) => k * step);
  const thresholdLevels = windScale.map((v, i) => ({ v, level: i + 1 })).filter((t) => t.v < windMax);

  const pick = (clientX: number, el: SVGSVGElement) => {
    const rect = el.getBoundingClientRect();
    const mile = ((clientX - rect.left - PAD_L) / plotW) * total;
    const marks = cps.map((c) => c.mile);
    let i = Math.max(0, upperIndex(marks, mile));
    if (i < cps.length - 1 && Math.abs(cps[i + 1].mile - mile) < Math.abs(cps[i].mile - mile)) i += 1;
    return i;
  };

  return (
    <div ref={ref} className="relative select-none">
      {width > 0 && (
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`Weather and risk along Route ${route.id}`}
          onPointerMove={(e) => setHovered({ routeId: route.id, index: pick(e.clientX, e.currentTarget) })}
          onPointerLeave={() => setHovered(null)}
          onClick={(e) => focus({ routeId: route.id, index: pick(e.clientX, e.currentTarget) })}
          className="cursor-crosshair overflow-visible"
        >
          {/* Panel titles */}
          <text x={PAD_L} y={10} fill={INK2} fontSize={11} fontWeight={500}>
            Risk by mile
          </text>
          <text x={PAD_L} y={WIND_Y - 10} fill={INK2} fontSize={11} fontWeight={500}>
            Wind (mph)
            <tspan dx={10} fill={INK3}>
              ━ {gustBasis ? 'sustained' : 'sustained (rated)'}
            </tspan>
            <tspan dx={8} fill={INK3}>
              ┅ {gustBasis ? 'gusts (rated)' : 'gusts'}
            </tspan>
          </text>
          <text x={PAD_L} y={PRECIP_Y - 10} fill={INK2} fontSize={11} fontWeight={500}>
            Precipitation (in/hr)
            <tspan dx={10} fill={RAIN_COLOR}>
              ━ rain
            </tspan>
            <tspan dx={8} fill={INK3}>
              ┅ snow
            </tspan>
          </text>

          {/* Risk strip: merged segments with 2px surface gaps */}
          {route.risk_segments.map((s, i) => {
            const x0 = x(s.from_mi) + (i === 0 ? 0 : 1);
            const x1 = x(s.to_mi) - (i === route.risk_segments.length - 1 ? 0 : 1);
            return (
              <rect
                key={`${s.from_mi}-${s.level}`}
                x={x0}
                y={STRIP_Y}
                width={Math.max(1, x1 - x0)}
                height={STRIP_H}
                rx={i === 0 || i === route.risk_segments.length - 1 ? 3 : 0}
                fill={levelColor(s.level)}
              >
                <title>{`${LEVELS[s.level]?.label ?? 'No data'}: mi ${s.from_mi.toFixed(0)}–${s.to_mi.toFixed(0)}`}</title>
              </rect>
            );
          })}

          {/* HOS stops */}
          {route.stops.map((s) => (
            <g key={`${s.kind}-${s.mile}`}>
              <line x1={x(s.mile)} x2={x(s.mile)} y1={WIND_Y} y2={AXIS_Y} stroke={INK3} strokeDasharray="2 3" strokeWidth={1} />
              <text x={x(s.mile) + 3} y={WIND_Y + 9} fill={INK3} fontSize={9}>
                {s.kind === 'rest' ? 'Rest 10h' : 'Break'}
              </text>
            </g>
          ))}

          {/* Wind panel */}
          <line x1={PAD_L} x2={PAD_L + plotW} y1={WIND_Y + WIND_H} y2={WIND_Y + WIND_H} stroke={AXIS} />
          {thresholdLevels.map(({ v, level }) => (
            <g key={v}>
              <line x1={PAD_L} x2={PAD_L + plotW} y1={yWind(v)} y2={yWind(v)} stroke={GRID} strokeDasharray="3 3" />
              <circle cx={PAD_L + plotW + 6} cy={yWind(v)} r={2.5} fill={levelColor(level)} />
              <text x={PAD_L + plotW + 11} y={yWind(v) + 3} fill={INK3} fontSize={9}>
                {v} {LEVELS[level].short}
              </text>
            </g>
          ))}
          <text x={PAD_L - 6} y={WIND_Y + 4} fill={INK3} fontSize={9} textAnchor="end" className="tabular">
            {windMax}
          </text>
          <text x={PAD_L - 6} y={WIND_Y + WIND_H} fill={INK3} fontSize={9} textAnchor="end">
            0
          </text>
          <path
            d={linePath(cps, x, (c) => yWindOf(c.weather?.gust_mph))}
            fill="none"
            stroke={INK2}
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
          <path
            d={linePath(cps, x, (c) => yWindOf(c.weather?.wind_mph))}
            fill="none"
            stroke={INK}
            strokeWidth={2}
            strokeLinejoin="round"
          />

          {/* Precipitation panel */}
          <line x1={PAD_L} x2={PAD_L + plotW} y1={PRECIP_Y + PRECIP_H} y2={PRECIP_Y + PRECIP_H} stroke={AXIS} />
          <text x={PAD_L - 6} y={PRECIP_Y + 4} fill={INK3} fontSize={9} textAnchor="end" className="tabular">
            {precipMax.toFixed(2)}
          </text>
          <text x={PAD_L - 6} y={PRECIP_Y + PRECIP_H} fill={INK3} fontSize={9} textAnchor="end">
            0
          </text>
          <path
            d={linePath(cps, x, (c) => yPrecipOf(c.weather?.snow_in_hr))}
            fill="none"
            stroke={INK2}
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
          <path
            d={linePath(cps, x, (c) => yPrecipOf(c.weather?.rain_in_hr))}
            fill="none"
            stroke={RAIN_COLOR}
            strokeWidth={2}
            strokeLinejoin="round"
          />

          {/* Mile axis */}
          {ticks.map((t) => (
            <text key={t} x={x(t)} y={AXIS_Y + 14} fill={INK3} fontSize={9} textAnchor="middle" className="tabular">
              {t === 0 ? '0 mi' : t}
            </text>
          ))}

          {/* Crosshair */}
          {active && (
            <g pointerEvents="none">
              <line x1={x(active.mile)} x2={x(active.mile)} y1={STRIP_Y - 4} y2={AXIS_Y} stroke={INK} strokeOpacity={0.5} />
              {active.weather?.wind_mph != null && (
                <circle cx={x(active.mile)} cy={yWind(active.weather.wind_mph)} r={4} fill={INK} stroke={SURFACE} strokeWidth={2} />
              )}
              {active.weather?.rain_in_hr != null && (
                <circle
                  cx={x(active.mile)}
                  cy={yPrecip(active.weather.rain_in_hr)}
                  r={4}
                  fill={RAIN_COLOR}
                  stroke={SURFACE}
                  strokeWidth={2}
                />
              )}
              <rect
                x={x(active.mile) - 5}
                y={STRIP_Y - 3}
                width={10}
                height={STRIP_H + 6}
                rx={3}
                fill="none"
                stroke={INK}
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>
      )}

      {active && width > 0 && <ProfileTooltip cp={active} left={x(active.mile)} width={width} />}
    </div>
  );
}

function ProfileTooltip({ cp, left, width }: { cp: Checkpoint; left: number; width: number }) {
  const w = cp.weather;
  const flip = left > width / 2;
  return (
    <div
      className="glass pointer-events-none absolute top-0 z-10 w-48 rounded-lg px-3 py-2 text-xs"
      style={flip ? { right: width - left + 10 } : { left: left + 10 }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="tabular font-semibold text-ink">Mile {miles(cp.mile).replace(' mi', '')}</span>
        <RiskBadge level={cp.risk?.level ?? -1} size="sm" />
      </div>
      <div className="tabular mt-0.5 text-ink-3">ETA {dateTime(cp.eta, cp.timezone)}</div>
      {w ? (
        <dl className="tabular mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ink-2">
          <dt>Wind</dt>
          <dd className="text-right text-ink">
            {mph(w.wind_mph)} <span className="text-ink-3">/ gust {mph(w.gust_mph)} mph</span>
          </dd>
          <dt>Rain</dt>
          <dd className="text-right text-ink">{rate(w.rain_in_hr)} in/hr</dd>
          <dt>Snow</dt>
          <dd className="text-right text-ink">{rate(w.snow_in_hr)} in/hr</dd>
          {w.temp_f != null && (
            <>
              <dt>Temp</dt>
              <dd className="text-right text-ink">{w.temp_f.toFixed(0)}°F</dd>
            </>
          )}
        </dl>
      ) : (
        <div className="mt-1 text-ink-3">No forecast for this ETA.</div>
      )}
      {cp.risk?.load_rule && <div className="mt-1.5 border-t border-line pt-1.5 text-[11px] text-ink-2">{cp.risk.load_rule}</div>}
    </div>
  );
}
