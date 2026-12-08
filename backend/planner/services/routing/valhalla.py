"""Valhalla routing with **truck costing** (weight, height, width and length aware)."""

from __future__ import annotations

import logging
import math
from collections import defaultdict
from itertools import pairwise

import requests

from ...domain.geo import LatLon, cumulative_miles, decode_polyline, haversine_mi
from ...domain.routes import CandidateKind, RouteCandidate, normalise_road_name, validate_candidate
from ...exceptions import NoRouteFound, ProviderLimitExceeded, UpstreamError, UpstreamRateLimited
from ..http import HttpClient, json_body, provider_text
from .base import VehicleProfile

logger = logging.getLogger(__name__)

# Valhalla error codes that mean "these places can't be connected" rather than a service fault.
_NO_ROUTE_CODES = {170, 171, 442, 443}
# Service limits (154 = path distance over the instance's max_distance for the costing).
_LIMIT_CODES = {150, 154, 155, 156, 157, 158}


class ValhallaProvider:
    name = "valhalla"
    truck_aware = True

    def __init__(self, session: HttpClient, base_url: str, timeout: float = 45, max_path_mi: float | None = 930.0):
        """``max_path_mi``: the instance's straight-line path cap (the public FOSSGIS server
        rejects truck routes whose locations span more than 1,500 km). ``None`` = unlimited."""
        self.session = session
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.max_path_mi = max_path_mi

    def accepts(self, points: list[LatLon]) -> bool:
        if self.max_path_mi is None:
            return True
        return sum(haversine_mi(a, b) for a, b in pairwise(points)) <= self.max_path_mi

    def routes(
        self,
        origin: LatLon,
        destination: LatLon,
        vehicle: VehicleProfile,
        *,
        alternatives: int = 0,
        via: LatLon | None = None,
    ) -> list[RouteCandidate]:
        if not self.accepts([origin, *([via] if via else []), destination]):
            raise ProviderLimitExceeded("valhalla", "Trip exceeds the truck router's distance limit.")
        locations = [{"lat": origin[0], "lon": origin[1], "type": "break"}]
        if via:
            # "through" forbids a U-turn at the via point, which avoids out-and-back spurs.
            locations.append({"lat": via[0], "lon": via[1], "type": "through", "radius": 2000})
        locations.append({"lat": destination[0], "lon": destination[1], "type": "break"})
        body = {
            "locations": locations,
            "costing": "truck",
            "costing_options": {
                "truck": {
                    "weight": round(vehicle.gross_tonnes, 2),
                    "height": vehicle.height_m,
                    "width": vehicle.width_m,
                    "length": vehicle.length_m,
                }
            },
            "units": "miles",
            "directions_type": "maneuvers",
            "alternates": 0 if via else max(0, alternatives),
        }
        try:
            resp = self.session.post(f"{self.base_url}/route", json=body, timeout=self.timeout)
        except requests.RequestException as exc:
            raise UpstreamError("valhalla", "The truck routing service is unreachable.") from exc

        if resp.status_code == 429:
            raise UpstreamRateLimited("valhalla", "Routing rate limit reached — please retry shortly.")
        if resp.status_code == 400:
            payload = _json(resp)
            reason = provider_text(payload.get("error"), "bad request")
            if payload.get("error_code") in _LIMIT_CODES:
                raise ProviderLimitExceeded("valhalla", f"Routing limit exceeded: {reason}")
            if payload.get("error_code") in _NO_ROUTE_CODES:
                raise NoRouteFound(
                    "No truck-legal road route connects these locations.",
                    details={"provider": self.name, "reason": reason},
                )
            raise UpstreamError("valhalla", f"Routing request rejected: {reason}")
        if resp.status_code >= 400:
            raise UpstreamError("valhalla", f"The routing service returned HTTP {resp.status_code}.")

        data = json_body(resp, "valhalla")
        if not isinstance(data.get("trip"), dict):
            raise UpstreamError("valhalla", "The routing service returned no trip.")
        kind: CandidateKind = "detour" if via else "primary"
        out = [self._parse(data["trip"], kind, via)]
        alternates = data.get("alternates")
        for alt in alternates if isinstance(alternates, list) else []:
            # A malformed alternative is dropped; a malformed main route fails the request.
            try:
                out.append(self._parse(alt["trip"], "alternate", None))
            except (UpstreamError, KeyError, TypeError) as exc:
                logger.warning("Ignoring an invalid Valhalla alternative: %s", exc)
        return out

    def _parse(self, trip: dict, kind: CandidateKind, via: LatLon | None) -> RouteCandidate:
        try:
            candidate = _parse_trip(trip, kind, via)
            validate_candidate(candidate)
        except (KeyError, TypeError, ValueError, IndexError) as exc:
            raise UpstreamError("valhalla", "The routing service returned an invalid route.") from exc
        return candidate


def _parse_trip(trip: dict, kind: CandidateKind, via: LatLon | None) -> RouteCandidate:
    """Geometry plus per-segment drive time. Each maneuver's time is spread over its shape
    points by distance, so the maneuvers must tile the shape: no gaps, no overlaps."""
    coords: list[LatLon] = []
    seg_seconds: list[float] = []
    road_miles: dict[str, float] = defaultdict(float)
    for leg in trip["legs"]:
        shape = decode_polyline(leg["shape"], precision=6)
        if not shape:
            raise ValueError("empty leg shape")
        cum = cumulative_miles(shape)
        leg_seconds = [0.0] * (len(shape) - 1)
        covered = 0  # shape index up to which time has been assigned
        for m in leg.get("maneuvers") or []:
            begin, end = m["begin_shape_index"], m["end_shape_index"]
            if not (isinstance(begin, int) and isinstance(end, int) and 0 <= begin <= end < len(shape)):
                raise ValueError("maneuver shape index out of range")
            if end == begin:
                continue  # e.g. the arrival maneuver
            if begin != covered:
                raise ValueError("maneuvers leave a gap or overlap")
            seconds = _number(m.get("time", 0))
            span = cum[end] - cum[begin]
            for i in range(begin, end):
                share = (cum[i + 1] - cum[i]) / span if span > 0 else 1 / (end - begin)
                leg_seconds[i] = seconds * share
            covered = end
            names = m.get("street_names") or []
            if isinstance(names, list) and names and isinstance(names[0], str):
                road_miles[normalise_road_name(names[0])] += _number(m.get("length", 0))
        if covered != len(shape) - 1:
            raise ValueError("maneuvers do not cover the leg")
        if coords:
            shape = shape[1:]  # the first vertex of a leg repeats the previous leg's last
        coords.extend(shape)
        seg_seconds.extend(leg_seconds)
    return RouteCandidate(coords, seg_seconds, ValhallaProvider.name, kind, dict(road_miles), via)


def _number(value: object) -> float:
    """A finite, non-negative number from the provider (time, length)."""
    x = float(value)  # type: ignore[arg-type]
    if not math.isfinite(x) or x < 0:
        raise ValueError(f"invalid number {value!r}")
    return x


def _json(resp: requests.Response) -> dict:
    try:
        data = resp.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}
