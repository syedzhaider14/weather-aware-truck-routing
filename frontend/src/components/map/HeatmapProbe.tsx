import type { Map as MlMap, MapMouseEvent } from 'maplibre-gl';
import { useEffect, useState } from 'react';

import { cellAt, valueAt } from '../../lib/heatmap';
import { rate } from '../../lib/format';
import { levelMeta } from '../../lib/risk';
import { useStore } from '../../state/store';
import { RiskIcon } from '../ui/primitives';
import { LAYER } from './layers';

/** Cursor read-out of the forecast cell under the pointer at the slider's hour. */
export function HeatmapProbe({ map }: { map: MlMap | null }) {
  const [probe, setProbe] = useState<{ x: number; y: number; cell: number } | null>(null);
  const grid = useStore((s) => s.heatmap);
  const hour = useStore((s) => s.hour);
  const enabled = useStore((s) => s.heatmapEnabled);

  useEffect(() => {
    if (!map || !grid) return;
    let raf = 0;
    let pending: MapMouseEvent | null = null;
    const update = () => {
      raf = 0;
      const e = pending;
      if (!e) return;
      const onFeature = map.queryRenderedFeatures(e.point, { layers: [LAYER.checkpoints, LAYER.stops] }).length > 0;
      const cell = onFeature ? -1 : cellAt(grid, e.lngLat.lng, e.lngLat.lat);
      setProbe(cell >= 0 ? { x: e.point.x, y: e.point.y, cell } : null);
    };
    const onMove = (e: MapMouseEvent) => {
      pending = e;
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onOut = () => setProbe(null);
    map.on('mousemove', onMove);
    map.on('mouseout', onOut);
    return () => {
      map.off('mousemove', onMove);
      map.off('mouseout', onOut);
      if (raf) cancelAnimationFrame(raf);
      setProbe(null);
    };
  }, [map, grid]);

  if (!probe || !grid || !enabled) return null;
  const v = (f: 'wind' | 'gust' | 'rain' | 'snow' | 'temp') => valueAt(grid, f, probe.cell, hour);
  // Risk is categorical: read the nearest hour rather than blending levels.
  const level = grid.fields.risk[Math.round(hour) * grid.n + probe.cell];
  const meta = levelMeta(Number.isNaN(level) ? null : level);
  if (Number.isNaN(v('wind'))) return null;
  return (
    <div
      className="glass pointer-events-none absolute z-10 rounded-lg px-2.5 py-1.5 text-[11px] whitespace-nowrap"
      style={{ left: probe.x + 14, top: probe.y + 14 }}
    >
      <div className="flex items-center gap-1.5 font-medium" style={{ color: meta?.text }}>
        <RiskIcon level={meta?.value} className="h-3 w-3" />
        {meta?.label ?? 'No data'}
      </div>
      <div className="tabular mt-0.5 text-ink-2">
        Wind {v('wind').toFixed(0)} · gust {v('gust').toFixed(0)} mph
      </div>
      <div className="tabular text-ink-2">
        Rain {rate(v('rain'))} · Snow {rate(v('snow'))} in/hr
      </div>
      {!Number.isNaN(v('temp')) && <div className="tabular text-ink-3">{v('temp').toFixed(0)}°F</div>}
    </div>
  );
}
