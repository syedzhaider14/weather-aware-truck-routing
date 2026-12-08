import type { FeatureCollection } from 'geojson';
import type { ExpressionSpecification, Map as MlMap } from 'maplibre-gl';

import { LEVELS, UNKNOWN_COLOR } from '../../lib/risk';
import type { Theme } from '../../lib/theme';

/** Free CARTO basemaps (OSM data, no key), muted so weather colours and routes carry the eye. */
export const BASEMAP_STYLE: Record<Theme, string> = {
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
};

/** Outline colours for route casings and markers, chosen per basemap. */
interface MapInk {
  /** Casing under the selected route (frames the risk colours, including pale yellow). */
  casing: string;
  /** Casing under the dashed alternatives (shows through the dash gaps). */
  altCasing: string;
  casingOpacity: number;
  outline: string;
  hover: string;
  stopFill: string;
  stopStroke: string;
}

const INK: Record<Theme, MapInk> = {
  dark: {
    casing: '#05080c',
    altCasing: '#05080c',
    casingOpacity: 0.9,
    outline: '#05080c',
    hover: '#ffffff',
    stopFill: '#0b0f14',
    stopStroke: '#e6edf3',
  },
  light: {
    casing: '#1c2530',
    altCasing: '#ffffff',
    casingOpacity: 0.7,
    outline: '#ffffff',
    hover: '#111827',
    stopFill: '#ffffff',
    stopStroke: '#1c2530',
  },
};

export const SRC = {
  routes: 'routes',
  risk: 'risk-segments',
  checkpoints: 'checkpoints',
  stops: 'stops',
  heat: 'wx-heat',
} as const;

export const LAYER = {
  heat: 'wx-heat',
  halo: 'route-halo',
  casing: 'route-casing',
  alt: 'route-alt',
  risk: 'route-risk',
  stops: 'hos-stops',
  checkpoints: 'checkpoints',
} as const;

export const riskColor: ExpressionSpecification = [
  'match',
  ['get', 'level'],
  0,
  LEVELS[0].color,
  1,
  LEVELS[1].color,
  2,
  LEVELS[2].color,
  3,
  LEVELS[3].color,
  4,
  LEVELS[4].color,
  UNKNOWN_COLOR,
];

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

/** First label layer of the basemap: the heatmap goes beneath it so place names stay legible. */
export function firstSymbolLayer(map: MlMap): string | undefined {
  return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
}

export function addRouteLayers(map: MlMap, theme: Theme): void {
  const ink = INK[theme];
  for (const id of [SRC.routes, SRC.risk, SRC.checkpoints, SRC.stops]) {
    map.addSource(id, { type: 'geojson', data: EMPTY });
  }
  const selected: ExpressionSpecification = ['==', ['get', 'selected'], true];

  map.addLayer({
    id: LAYER.halo,
    type: 'line',
    source: SRC.routes,
    filter: selected,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 12, 10, 20],
      'line-opacity': 0.28,
      'line-blur': 3,
    },
  });
  map.addLayer({
    id: LAYER.casing,
    type: 'line',
    source: SRC.routes,
    layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['case', selected, 1, 0] },
    paint: {
      'line-color': ['case', selected, ink.casing, ink.altCasing],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, ['case', selected, 7, 5.5], 10, ['case', selected, 12, 9]],
      'line-opacity': ink.casingOpacity,
    },
  });
  map.addLayer({
    id: LAYER.alt,
    type: 'line',
    source: SRC.routes,
    filter: ['==', ['get', 'selected'], false],
    layout: { 'line-join': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3, 10, 5],
      'line-dasharray': [2, 1.25],
      'line-opacity': 0.95,
    },
  });
  map.addLayer({
    id: LAYER.risk,
    type: 'line',
    source: SRC.risk,
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-color': riskColor,
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 4.5, 10, 8],
    },
  });
  map.addLayer({
    id: LAYER.checkpoints,
    type: 'circle',
    source: SRC.checkpoints,
    layout: { 'circle-sort-key': ['case', selected, 1, 0] },
    paint: {
      'circle-color': riskColor,
      // A zoom curve must be the outermost expression, so the per-feature choice sits in each stop.
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['zoom'],
        4,
        ['case', ['boolean', ['feature-state', 'hover'], false], 7, selected, 3.5, 2.5],
        10,
        ['case', ['boolean', ['feature-state', 'hover'], false], 9, selected, 6, 4.5],
      ],
      'circle-stroke-color': ['case', ['boolean', ['feature-state', 'hover'], false], ink.hover, ink.outline],
      'circle-stroke-width': ['case', ['boolean', ['feature-state', 'hover'], false], 2, 1.25],
      'circle-opacity': ['case', selected, 1, 0.75],
      'circle-stroke-opacity': ['case', selected, 1, 0.6],
    },
  });
  map.addLayer({
    id: LAYER.stops,
    type: 'circle',
    source: SRC.stops,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 5, 10, 8],
      'circle-color': ink.stopFill,
      'circle-stroke-color': ink.stopStroke,
      'circle-stroke-width': 2,
    },
  });
}
