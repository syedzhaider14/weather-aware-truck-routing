"""Produce three *meaningfully different* route options.

Public routing engines often return only one or two alternatives on long trips. When that
happens we synthesise more by forcing the route through "via" points offset sideways
from the fastest route (a standard technique for alternative-route generation), then keep
only candidates that

* share at most ``max_overlap`` of their length with an already-accepted route,
* are at most ``max_duration_ratio`` × the fastest route's drive time, and
* do not double back on themselves (an out-and-back spur to reach the via point).
"""

from __future__ import annotations

import hashlib
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

from django.core.cache import BaseCache

from ...domain.geo import LatLon, bearing_deg, destination, haversine_mi, point_at
from ...domain.routes import RouteCandidate, backtrack_fraction, overlap
from ...exceptions import NoRouteFound, UpstreamError
from .base import RoutingProvider, VehicleProfile

logger = logging.getLogger(__name__)

# (fraction along the fastest route, side: +1 right / -1 left, offset multiplier)
_DETOUR_PLAN: tuple[tuple[float, int, float], ...] = (
    (0.50, +1, 1.0),
    (0.50, -1, 1.0),
    (0.30, +1, 0.9),
    (0.70, -1, 0.9),
    (0.30, -1, 0.9),
    (0.70, +1, 0.9),
    (0.50, +1, 1.8),
    (0.50, -1, 1.8),
)


@dataclass
class RouteOptions:
    routes: list[RouteCandidate]
    provider: str
    truck_aware: bool
    warnings: list[str] = field(default_factory=list)


def detour_vias(primary: RouteCandidate, origin: LatLon, dest: LatLon) -> list[LatLon]:
    """Via points either side of the fastest route, scaled to trip length."""
    straight = haversine_mi(origin, dest)
    offset = min(max(0.18 * straight, 6.0), 140.0)
    total = primary.distance_mi
    vias = []
    for fraction, side, scale in _DETOUR_PLAN:
        here = point_at(primary.coords, primary.cum_miles, fraction * total)
        a = point_at(primary.coords, primary.cum_miles, max(0.0, fraction - 0.05) * total)
        b = point_at(primary.coords, primary.cum_miles, min(1.0, fraction + 0.05) * total)
        heading = bearing_deg(a, b)
        vias.append(destination(here, heading + 90 * side, offset * scale))
    return vias


class RouteOptionsBuilder:
    CACHE_TTL_S = 6 * 3600

    def __init__(
        self,
        primary: RoutingProvider,
        fallback: RoutingProvider | None,
        cache: BaseCache,
        *,
        want: int = 3,
        max_overlap: float = 0.75,
        max_duration_ratio: float = 1.6,
        max_backtrack: float = 0.03,
        workers: int = 4,
    ):
        self.primary = primary
        self.fallback = fallback
        self.cache = cache
        self.want = want
        self.max_overlap = max_overlap
        self.max_duration_ratio = max_duration_ratio
        self.max_backtrack = max_backtrack
        self.workers = workers

    def build(self, origin: LatLon, dest: LatLon, vehicle: VehicleProfile) -> RouteOptions:
        """All options come from a single provider so their travel times are comparable.

        The primary (truck-aware) provider is preferred; the fallback is used when the
        primary fails or cannot produce the full set of distinct options (e.g. the public
        Valhalla instance caps multi-point routes at 1,500 km, which blocks detours).
        """
        best: list[RouteCandidate] = []
        best_provider: RoutingProvider | None = None
        failure: UpstreamError | None = None
        for provider in (self.primary, self.fallback):
            if provider is None:
                continue
            started = time.perf_counter()
            try:
                routes = self._options_from(provider, origin, dest, vehicle)
            except UpstreamError as exc:
                logger.warning("Router %s failed: %s", provider.name, exc.message)
                failure = exc
                continue
            logger.info("%s produced %d option(s) in %.1fs", provider.name, len(routes), time.perf_counter() - started)
            if len(routes) > len(best):
                best, best_provider = routes, provider
            if len(best) >= self.want:
                break
        if best_provider is None:
            assert failure is not None
            raise failure

        warnings: list[str] = []
        if best_provider is not self.primary and self.primary.truck_aware:
            warnings.append(
                "The truck-specific router couldn't provide the route options for this trip, so all options "
                "come from a car-profile router with the truck's governed speed applied."
            )
        if len(best) < self.want:
            warnings.append(
                f"Only {len(best)} distinct route option{'s' if len(best) != 1 else ''} exist between "
                "these points; near-duplicate alternatives were discarded."
            )
        return RouteOptions(best, best_provider.name, best_provider.truck_aware, warnings)

    def _options_from(
        self, provider: RoutingProvider, origin: LatLon, dest: LatLon, vehicle: VehicleProfile
    ) -> list[RouteCandidate]:
        base = self._route(provider, origin, dest, vehicle, alternatives=self.want - 1)
        if not base:
            raise UpstreamError(provider.name, "The routing service returned no routes.")
        # The filters keep *alternatives* distinct and spur-free. If they reject every base
        # route (e.g. the start itself needs a turnaround), the fastest one still stands.
        accepted = self._accept(base, []) or [min(base, key=lambda c: c.duration_s)]
        if len(accepted) < self.want:
            accepted = self._add_detours(provider, origin, dest, vehicle, accepted)
        return accepted

    # -- selection ---------------------------------------------------------------------------

    def _accept(self, candidates: list[RouteCandidate], accepted: list[RouteCandidate]) -> list[RouteCandidate]:
        accepted = list(accepted)
        for cand in sorted(candidates, key=lambda c: c.duration_s):
            if len(accepted) >= self.want:
                break
            if accepted:
                fastest = accepted[0].duration_s
                if cand.duration_s > fastest * self.max_duration_ratio:
                    continue
                if any(overlap(cand, ref) > self.max_overlap for ref in accepted):
                    continue
            if backtrack_fraction(cand) > self.max_backtrack:
                continue
            accepted.append(cand)
        return accepted

    def _add_detours(
        self,
        provider: RoutingProvider,
        origin: LatLon,
        dest: LatLon,
        vehicle: VehicleProfile,
        accepted: list[RouteCandidate],
    ) -> list[RouteCandidate]:
        vias = [v for v in detour_vias(accepted[0], origin, dest) if provider.accepts([origin, v, dest])]
        batch = self.workers
        for start in range(0, len(vias), batch):
            group = vias[start : start + batch]
            with ThreadPoolExecutor(max_workers=len(group)) as pool:
                results = list(pool.map(lambda v: self._try_detour(provider, origin, dest, vehicle, v), group))
            accepted = self._accept([r for r in results if r is not None], accepted)
            if len(accepted) >= self.want:
                break
        return accepted

    def _try_detour(
        self, provider: RoutingProvider, origin: LatLon, dest: LatLon, vehicle: VehicleProfile, via: LatLon
    ) -> RouteCandidate | None:
        try:
            routes = self._route(provider, origin, dest, vehicle, via=via)
        except (NoRouteFound, UpstreamError) as exc:
            logger.info("Detour via %.3f,%.3f rejected: %s", via[0], via[1], exc.message)
            return None
        return routes[0] if routes else None

    # -- caching -----------------------------------------------------------------------------

    def _route(
        self,
        provider: RoutingProvider,
        origin: LatLon,
        dest: LatLon,
        vehicle: VehicleProfile,
        *,
        alternatives: int = 0,
        via: LatLon | None = None,
    ) -> list[RouteCandidate]:
        raw = "|".join(
            [
                provider.name,
                f"{origin[0]:.4f},{origin[1]:.4f}",
                f"{dest[0]:.4f},{dest[1]:.4f}",
                f"{via[0]:.3f},{via[1]:.3f}" if via else "-",
                vehicle.cache_key(),
                str(alternatives),
            ]
        )
        key = "route:v1:" + hashlib.sha1(raw.encode()).hexdigest()
        cached = self.cache.get(key)
        if cached is not None:
            return cached
        routes = provider.routes(origin, dest, vehicle, alternatives=alternatives, via=via)
        self.cache.set(key, routes, self.CACHE_TTL_S)
        return routes
