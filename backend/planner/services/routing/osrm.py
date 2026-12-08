"""OSRM routing (car profile). Used as a fallback when the truck router is unavailable."""

from __future__ import annotations

import math
from collections import defaultdict

import requests

from ...domain.geo import LatLon, cumulative_miles, decode_polyline
from ...domain.routes import CandidateKind, RouteCandidate, normalise_road_name, validate_candidate
from ...exceptions import NoRouteFound, UpstreamError, UpstreamRateLimited
from ..http import HttpClient, provider_text
from .base import VehicleProfile

METERS_PER_MILE = 1609.344


class OsrmProvider:
    name = "osrm"
    truck_aware = False

    def __init__(self, session: HttpClient, base_url: str, timeout: float = 30):
        self.session = session
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def accepts(self, points: list[LatLon]) -> bool:
        return True

    def routes(
        self,
        origin: LatLon,
        destination: LatLon,
        vehicle: VehicleProfile,
        *,
        alternatives: int = 0,
        via: LatLon | None = None,
    ) -> list[RouteCandidate]:
        points = [origin, *([via] if via else []), destination]
        coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)
        params = {
            "alternatives": str(alternatives) if alternatives and not via else "false",
            # Geometry is rebuilt from the steps: requesting the overview as well would send
            # every coordinate twice (and per-node annotations a third time).
            "overview": "false",
            "geometries": "polyline6",
            "steps": "true",
            "continue_straight": "true",
        }
        try:
            resp = self.session.get(
                f"{self.base_url}/route/v1/driving/{coord_str}", params=params, timeout=self.timeout
            )
        except requests.RequestException as exc:
            raise UpstreamError("osrm", "The routing service is unreachable.") from exc
        if resp.status_code == 429:
            raise UpstreamRateLimited("osrm", "Routing rate limit reached — please retry shortly.")
        try:
            data = resp.json()
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        code = data.get("code")
        if code in {"NoRoute", "NoSegment"}:
            raise NoRouteFound("No road route connects these locations.", details={"provider": self.name})
        if resp.status_code >= 400 or code != "Ok":
            raise UpstreamError(
                "osrm", provider_text(data.get("message"), f"The routing service returned HTTP {resp.status_code}.")
            )

        routes = data.get("routes")
        out = []
        for i, route in enumerate(routes if isinstance(routes, list) else []):
            kind: CandidateKind = "detour" if via else ("primary" if i == 0 else "alternate")
            out.append(self._parse(route, kind, via))
        if not out:
            raise NoRouteFound("No road route connects these locations.", details={"provider": self.name})
        return out

    def _parse(self, route: dict, kind: CandidateKind, via: LatLon | None) -> RouteCandidate:
        try:
            candidate = _parse_route(route, kind, via)
            validate_candidate(candidate)
        except (KeyError, TypeError, ValueError, IndexError) as exc:
            raise UpstreamError("osrm", "The routing service returned an invalid route.") from exc
        return candidate


def _parse_route(route: dict, kind: CandidateKind, via: LatLon | None) -> RouteCandidate:
    coords: list[LatLon] = []
    seg_seconds: list[float] = []
    road_miles: dict[str, float] = defaultdict(float)
    for leg in route["legs"]:
        for step in leg.get("steps") or []:
            shape = decode_polyline(step["geometry"], precision=6)
            if len(shape) < 2:
                continue
            cum = cumulative_miles(shape)
            seconds, span = _number(step.get("duration", 0)), cum[-1]
            n = len(shape) - 1
            # Spread the step's time over its segments in proportion to their length.
            step_seconds = [seconds * ((cum[i + 1] - cum[i]) / span if span > 0 else 1 / n) for i in range(n)]
            if coords and coords[-1] == shape[0]:
                shape = shape[1:]
            elif coords:
                # Bridge a gap between steps; the truck's speed cap gives it a drive time later.
                step_seconds.insert(0, 0.0)
            coords.extend(shape)
            seg_seconds.extend(step_seconds)
            name = step.get("ref") or step.get("name")
            if isinstance(name, str) and name:
                road_miles[normalise_road_name(name)] += _number(step.get("distance", 0)) / METERS_PER_MILE
    if len(coords) < 2:
        raise ValueError("empty route geometry")
    return RouteCandidate(coords, seg_seconds, OsrmProvider.name, kind, dict(road_miles), via)


def _number(value: object) -> float:
    """A finite, non-negative number from the provider (duration, distance)."""
    x = float(value)  # type: ignore[arg-type]
    if not math.isfinite(x) or x < 0:
        raise ValueError(f"invalid number {value!r}")
    return x
