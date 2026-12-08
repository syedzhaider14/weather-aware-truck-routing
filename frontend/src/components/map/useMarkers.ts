import { type Map as MlMap, Marker } from 'maplibre-gl';
import { useEffect } from 'react';

import { routeColor } from '../../lib/colors';
import { compactDuration, miles } from '../../lib/format';
import { labelAnchors, positionAt } from '../../lib/geo';
import { LEVELS, STATUS_META } from '../../lib/risk';
import { elapsedAtHour } from '../../lib/timeline';
import { useStore } from '../../state/store';

const TRUCK_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>';

/**
 * HTML markers: a truck per route at the slider time (moved imperatively, no React
 * re-render per frame) and a summary label per route placed where routes diverge.
 */
export function useMarkers(map: MlMap | null): void {
  const plan = useStore((s) => s.plan);

  useEffect(() => {
    if (!map || !plan) return;
    const { selectRoute } = useStore.getState();
    const anchors = labelAnchors(plan.routes);

    const trucks = plan.routes.map((r) => {
      const el = document.createElement('div');
      el.className = 'truck-marker';
      el.style.setProperty('--c', routeColor(r.id));
      el.innerHTML = `${TRUCK_SVG}<span>${r.id}</span>`;
      el.title = `Route ${r.id} truck at the selected time`;
      const marker = new Marker({ element: el }).setLngLat(r.geometry[0]).addTo(map);
      return { route: r, marker, el };
    });

    const labels = plan.routes.map((r) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'route-label';
      el.style.setProperty('--c', routeColor(r.id));
      const status = STATUS_META[r.status];
      const meta = LEVELS[r.risk.max_level];
      el.innerHTML = `<span class="route-label__id">${r.id}</span>
        <span class="route-label__body">
          <span class="route-label__main">${compactDuration(r.trip_time_s)} · ${miles(r.distance_mi)}</span>
          <span class="route-label__sub"><i style="background:${meta.color}"></i>${status.label}${r.recommended ? ' · Recommended' : ''}</span>
        </span>`;
      el.setAttribute('aria-label', `Select route ${r.id}`);
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        selectRoute(r.id);
      });
      const marker = new Marker({ element: el, anchor: 'bottom', offset: [0, -10] }).setLngLat(anchors[r.id]).addTo(map);
      return { id: r.id, el, marker };
    });

    const updateTrucks = (hour: number) => {
      const elapsed = elapsedAtHour(plan, hour);
      for (const t of trucks) t.marker.setLngLat(positionAt(t.route, elapsed));
    };
    const updateSelection = (selected: string | null) => {
      for (const l of labels) l.el.classList.toggle('is-selected', l.id === selected);
      for (const t of trucks) {
        t.el.classList.toggle('is-selected', t.route.id === selected);
        t.el.style.zIndex = t.route.id === selected ? '3' : '2';
      }
    };

    const s0 = useStore.getState();
    updateTrucks(s0.hour);
    updateSelection(s0.selectedRouteId);
    const unsub = useStore.subscribe((s, prev) => {
      if (s.hour !== prev.hour) updateTrucks(s.hour);
      if (s.selectedRouteId !== prev.selectedRouteId) updateSelection(s.selectedRouteId);
    });
    return () => {
      unsub();
      trucks.forEach((t) => t.marker.remove());
      labels.forEach((l) => l.marker.remove());
    };
  }, [map, plan]);
}
