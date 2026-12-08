"""Routing-provider contract and the truck description passed to it."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from ...domain.geo import LatLon
from ...domain.routes import RouteCandidate

LBS_PER_METRIC_TON = 2204.62


@dataclass(frozen=True)
class VehicleProfile:
    """A typical 53-ft tractor-trailer; only the cargo weight comes from the user."""

    load_lbs: float
    tare_lbs: float = 35_000
    height_m: float = 4.11
    width_m: float = 2.6
    length_m: float = 21.64

    @property
    def gross_lbs(self) -> float:
        return self.tare_lbs + self.load_lbs

    @property
    def gross_tonnes(self) -> float:
        return self.gross_lbs / LBS_PER_METRIC_TON

    def cache_key(self) -> str:
        # Weight restrictions are coarse, so bucket to the nearest 2,000 lb for cache reuse.
        return f"{round(self.gross_lbs / 2000) * 2000}:{self.height_m}:{self.width_m}:{self.length_m}"


class RoutingProvider(Protocol):
    name: str
    truck_aware: bool

    def accepts(self, points: list[LatLon]) -> bool:
        """Whether a route through ``points`` is within this provider's limits."""
        ...

    def routes(
        self,
        origin: LatLon,
        destination: LatLon,
        vehicle: VehicleProfile,
        *,
        alternatives: int = 0,
        via: LatLon | None = None,
    ) -> list[RouteCandidate]:
        """Return the provider's best route first, then up to ``alternatives`` others.

        Raises :class:`~planner.exceptions.NoRouteFound` when the points are not connected
        by road and :class:`~planner.exceptions.UpstreamError` for service failures.
        """
        ...
