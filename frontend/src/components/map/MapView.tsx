import { Map as MlMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useStore } from '../../state/store';
import { HeatmapProbe } from './HeatmapProbe';
import { BASEMAP_STYLE, SRC, addRouteLayers } from './layers';
import { LayerPanel, Legend, TimeSlider } from './MapOverlays';
import { useHeatmapLayer } from './useHeatmapLayer';
import { useMarkers } from './useMarkers';
import { useRouteLayers } from './useRouteLayers';

// MapLibre v6 resolves its module worker relative to its own file, which bundling breaks;
// point it at the worker emitted as a hashed asset instead.
setWorkerUrl(workerUrl);

export function MapView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  // Bumped whenever a basemap style finishes loading, so the layer hooks re-attach their
  // sources and data (a style swap drops every custom source and layer).
  const [styleRev, setStyleRev] = useState(0);
  const [failed, setFailed] = useState(false);
  const planning = useStore((s) => s.planStatus === 'loading');
  const theme = useStore((s) => s.theme);
  const styleTheme = useRef(theme);

  useEffect(() => {
    let loaded = false;
    const m = new MlMap({
      container: containerRef.current!,
      style: BASEMAP_STYLE[styleTheme.current],
      center: [-97, 39],
      zoom: 3.4,
      minZoom: 2,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      fadeDuration: 0,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new ScaleControl({ unit: 'imperial', maxWidth: 110 }), 'top-right');
    m.on('style.load', () => {
      if (!m.getSource(SRC.routes)) addRouteLayers(m, styleTheme.current);
      setStyleRev((r) => r + 1);
    });
    m.on('load', () => {
      loaded = true;
      setMap(m);
    });
    m.on('error', (e) => {
      if (!loaded) setFailed(true);
      console.warn('Map error', e.error);
    });
    return () => {
      setMap(null);
      m.remove();
    };
  }, []);

  // Light/dark switch: swap the basemap; 'style.load' above re-adds the route layers.
  useEffect(() => {
    if (!map || styleTheme.current === theme) return;
    styleTheme.current = theme;
    map.setStyle(BASEMAP_STYLE[theme], { diff: false });
  }, [map, theme]);

  useRouteLayers(map, styleRev);
  useHeatmapLayer(map, styleRev);
  useMarkers(map);

  return (
    <div className="relative h-full w-full overflow-hidden bg-page">
      {/* MapLibre's unlayered CSS sets `position: relative` on the map element, which beats
          Tailwind's layered utilities — so the map fills a positioned wrapper instead. */}
      <div className="absolute inset-0">
        <div ref={containerRef} className="h-full w-full" aria-label="Route map" role="region" />
      </div>
      <HeatmapProbe map={map} />

      <div className="pointer-events-none absolute top-3 left-3 z-10">
        <LayerPanel />
      </div>

      {planning && (
        <div className="glass pointer-events-none absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full px-3.5 py-1.5 text-xs text-ink-2">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> Planning routes & sampling forecasts…
        </div>
      )}
      {failed && (
        <div className="glass absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-xl px-4 py-3 text-sm text-ink-2">
          The basemap couldn’t load. Check your connection — routes still appear once planned.
        </div>
      )}

      <div className="pointer-events-none absolute right-14 bottom-4 left-3 z-10 flex flex-col items-start gap-2 lg:flex-row lg:items-end lg:justify-between">
        <Legend />
        <TimeSlider />
      </div>
    </div>
  );
}
