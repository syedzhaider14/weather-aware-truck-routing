import type { FeatureCollection } from 'geojson';
import { type GeoJSONSource, type Map as MlMap, type MapLayerMouseEvent, Popup } from 'maplibre-gl';
import { useEffect } from 'react';

import type { PlanResponse, RouteResult } from '../../api/types';
import { routeColor } from '../../lib/colors';
import { useStore } from '../../state/store';
import { LAYER, SRC } from './layers';
import { checkpointPopup, stopPopup } from './popup';

const FID_STRIDE = 100_000;
const fid = (routeIdx: number, cpIdx: number) => routeIdx * FID_STRIDE + cpIdx;

function routeData(plan: PlanResponse | null, selectedId: string | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (plan?.routes ?? []).map((r) => ({
      type: 'Feature',
      properties: { id: r.id, color: routeColor(r.id), selected: r.id === selectedId },
      geometry: { type: 'LineString', coordinates: r.geometry },
    })),
  };
}

function riskData(route: RouteResult | undefined): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (route?.risk_segments ?? []).map((s) => ({
      type: 'Feature',
      properties: { level: s.level },
      geometry: { type: 'LineString', coordinates: s.coordinates },
    })),
  };
}

function checkpointData(plan: PlanResponse | null, selectedId: string | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (plan?.routes ?? []).flatMap((r, ri) =>
      r.checkpoints.map((c) => ({
        type: 'Feature' as const,
        id: fid(ri, c.index),
        properties: { route: r.id, index: c.index, level: c.risk?.level ?? -1, selected: r.id === selectedId },
        geometry: { type: 'Point' as const, coordinates: [c.lon, c.lat] },
      })),
    ),
  };
}

function stopData(route: RouteResult | undefined): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (route?.stops ?? []).map((s, i) => ({
      type: 'Feature',
      properties: { i },
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    })),
  };
}

function setData(map: MlMap, id: string, data: FeatureCollection) {
  (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
}

/** Routes, risk-coloured segments, checkpoints and HOS stops, plus their interactions. */
export function useRouteLayers(map: MlMap | null, styleRev: number): void {
  const plan = useStore((s) => s.plan);
  const selectedId = useStore((s) => s.selectedRouteId);
  const showCheckpoints = useStore((s) => s.showCheckpoints);

  // Data
  useEffect(() => {
    if (!map) return;
    const selected = plan?.routes.find((r) => r.id === selectedId);
    setData(map, SRC.routes, routeData(plan, selectedId));
    setData(map, SRC.risk, riskData(selected));
    setData(map, SRC.checkpoints, checkpointData(plan, selectedId));
    setData(map, SRC.stops, stopData(selected));
  }, [map, plan, selectedId, styleRev]);

  useEffect(() => {
    if (map?.getLayer(LAYER.checkpoints)) {
      map.setLayoutProperty(LAYER.checkpoints, 'visibility', showCheckpoints ? 'visible' : 'none');
    }
  }, [map, showCheckpoints, styleRev]);

  // Fit the trip on every new plan.
  useEffect(() => {
    if (!map || !plan) return;
    const [w, s, e, n] = plan.bounds;
    // Leave room for the overlays: on narrow maps the legend and time slider stack at the bottom.
    const narrow = map.getContainer().clientWidth < 900;
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        padding: narrow ? { top: 70, bottom: 250, left: 30, right: 50 } : { top: 90, bottom: 170, left: 60, right: 60 },
        duration: 900,
        maxZoom: 10,
      },
    );
  }, [map, plan]);

  // Pointer interactions
  useEffect(() => {
    if (!map) return;
    const { setHovered, focusCheckpoint, selectRoute } = useStore.getState();
    const stopTip = new Popup({ closeButton: false, closeOnClick: false, offset: 10, maxWidth: '260px' });

    const onCpMove = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      map.getCanvas().style.cursor = 'pointer';
      setHovered({ routeId: f.properties.route as string, index: f.properties.index as number });
    };
    const onCpLeave = () => {
      map.getCanvas().style.cursor = '';
      setHovered(null);
    };
    const onCpClick = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (f) focusCheckpoint({ routeId: f.properties.route as string, index: f.properties.index as number });
    };
    const onRouteClick = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties.id as string | undefined;
      if (id) selectRoute(id);
    };
    const pointer = () => (map.getCanvas().style.cursor = 'pointer');
    const unpointer = () => (map.getCanvas().style.cursor = '');
    const onStopMove = (e: MapLayerMouseEvent) => {
      const s = useStore.getState();
      const route = s.plan?.routes.find((r) => r.id === s.selectedRouteId);
      const stop = route?.stops[e.features?.[0]?.properties.i as number];
      if (!route || !stop) return;
      const tz = [...route.checkpoints].reverse().find((c) => c.mile <= stop.mile)?.timezone;
      pointer();
      stopTip.setLngLat([stop.lon, stop.lat]).setHTML(stopPopup(stop, tz)).addTo(map);
    };
    const onStopLeave = () => {
      unpointer();
      stopTip.remove();
    };

    map.on('mousemove', LAYER.checkpoints, onCpMove);
    map.on('mouseleave', LAYER.checkpoints, onCpLeave);
    map.on('click', LAYER.checkpoints, onCpClick);
    map.on('click', LAYER.alt, onRouteClick);
    map.on('mouseenter', LAYER.alt, pointer);
    map.on('mouseleave', LAYER.alt, unpointer);
    map.on('mousemove', LAYER.stops, onStopMove);
    map.on('mouseleave', LAYER.stops, onStopLeave);
    return () => {
      map.off('mousemove', LAYER.checkpoints, onCpMove);
      map.off('mouseleave', LAYER.checkpoints, onCpLeave);
      map.off('click', LAYER.checkpoints, onCpClick);
      map.off('click', LAYER.alt, onRouteClick);
      map.off('mouseenter', LAYER.alt, pointer);
      map.off('mouseleave', LAYER.alt, unpointer);
      map.off('mousemove', LAYER.stops, onStopMove);
      map.off('mouseleave', LAYER.stops, onStopLeave);
      stopTip.remove();
    };
  }, [map]);

  // Linked highlight: whichever view hovers a checkpoint (map, chart, table), the map shows it.
  useEffect(() => {
    if (!map) return;
    const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12, maxWidth: '280px' });
    let lit: number | null = null;

    const sync = () => {
      const { plan: p, hovered, focused } = useStore.getState();
      const ref = hovered ?? focused;
      const ri = p?.routes.findIndex((r) => r.id === ref?.routeId) ?? -1;
      const route = ri >= 0 ? p!.routes[ri] : undefined;
      const cp = route?.checkpoints[ref!.index];
      const next = cp ? fid(ri, cp.index) : null;
      if (map.getSource(SRC.checkpoints)) {
        if (lit !== null && lit !== next) map.setFeatureState({ source: SRC.checkpoints, id: lit }, { hover: false });
        if (next !== null) map.setFeatureState({ source: SRC.checkpoints, id: next }, { hover: true });
      }
      lit = next;
      if (route && cp) popup.setLngLat([cp.lon, cp.lat]).setHTML(checkpointPopup(route, cp)).addTo(map);
      else popup.remove();
    };

    const unsub = useStore.subscribe((s, prev) => {
      if (s.hovered !== prev.hovered || s.focused !== prev.focused || s.plan !== prev.plan) sync();
      if (s.focused && s.focused !== prev.focused) {
        const route = s.plan?.routes.find((r) => r.id === s.focused!.routeId);
        const cp = route?.checkpoints[s.focused.index];
        if (cp) map.easeTo({ center: [cp.lon, cp.lat], zoom: Math.max(map.getZoom(), 7), duration: 700 });
      }
    });
    return () => {
      unsub();
      popup.remove();
    };
  }, [map]);
}
