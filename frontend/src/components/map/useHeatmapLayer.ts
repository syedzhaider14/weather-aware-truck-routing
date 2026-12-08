import type { CanvasSource, Map as MlMap } from 'maplibre-gl';
import { useEffect } from 'react';

import { HeatmapRenderer } from '../../lib/heatmap';
import { useStore } from '../../state/store';
import { LAYER, SRC, firstSymbolLayer } from './layers';

/**
 * Canvas-backed raster layer. Redraws are coalesced to one per animation frame, and the
 * source is "played" for exactly one frame per redraw (``play()`` + ``pause()`` uploads the
 * canvas once) so MapLibre never runs a continuous render loop while idle.
 */
export function useHeatmapLayer(map: MlMap | null, styleRev: number): void {
  const grid = useStore((s) => s.heatmap);
  const scales = useStore((s) => s.config?.risk.scales);

  useEffect(() => {
    if (!map || !grid || !scales) return;
    const renderer = new HeatmapRenderer(grid, scales);
    let frame = 0;

    const draw = () => {
      frame = 0;
      const s = useStore.getState();
      const visible = s.heatmapEnabled;
      if (map.getLayer(LAYER.heat)) map.setLayoutProperty(LAYER.heat, 'visibility', visible ? 'visible' : 'none');
      if (!visible) return;
      const source = s.metric === 'wind' && s.plan?.request.wind_basis === 'gust' ? 'gust' : s.metric;
      renderer.render(s.metric, s.hour, source, s.theme);
      const src = map.getSource(SRC.heat) as CanvasSource | undefined;
      if (src) {
        src.play();
        src.pause();
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    const s0 = useStore.getState();
    renderer.render(s0.metric, s0.hour, s0.metric, s0.theme);
    map.addSource(SRC.heat, { type: 'canvas', canvas: renderer.canvas, coordinates: renderer.coordinates, animate: false });
    map.addLayer(
      {
        id: LAYER.heat,
        type: 'raster',
        source: SRC.heat,
        paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
      },
      firstSymbolLayer(map),
    );
    draw();

    const unsub = useStore.subscribe((s, prev) => {
      if (s.hour !== prev.hour || s.metric !== prev.metric || s.heatmapEnabled !== prev.heatmapEnabled || s.theme !== prev.theme) {
        schedule();
      }
    });
    return () => {
      unsub();
      if (frame) cancelAnimationFrame(frame);
      if (map.getLayer(LAYER.heat)) map.removeLayer(LAYER.heat);
      if (map.getSource(SRC.heat)) map.removeSource(SRC.heat);
    };
  }, [map, grid, scales, styleRev]);
}
