"""Pure geometry helpers.

Coordinates are ``(lat, lon)`` tuples in decimal degrees throughout the backend.
Distances are statute miles. Nothing in this module performs I/O.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Iterable, Sequence

LatLon = tuple[float, float]

EARTH_RADIUS_MI = 3958.7613
MILES_PER_DEG_LAT = 69.055


def haversine_mi(a: LatLon, b: LatLon) -> float:
    """Great-circle distance between two points, in miles."""
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


def cumulative_miles(coords: Sequence[LatLon]) -> list[float]:
    """Running distance at every vertex (first vertex = 0)."""
    out = [0.0]
    for i in range(1, len(coords)):
        out.append(out[-1] + haversine_mi(coords[i - 1], coords[i]))
    return out


def decode_polyline(encoded: str, precision: int = 5) -> list[LatLon]:
    """Decode a Google encoded polyline (precision 5 for OSRM default, 6 for Valhalla)."""
    coords: list[LatLon] = []
    index = lat = lon = 0
    factor = 10**precision
    length = len(encoded)
    while index < length:
        deltas = []
        for _ in range(2):
            result = shift = 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        coords.append((lat / factor, lon / factor))
    return coords


def locate(cum: Sequence[float], d: float) -> tuple[int, float]:
    """Find segment ``i`` and fraction ``t`` so that ``d`` lies between vertices i and i+1.

    ``cum`` must be non-decreasing. Values outside the range clamp to the ends.
    """
    n = len(cum)
    if n < 2 or d <= cum[0]:
        return 0, 0.0
    if d >= cum[-1]:
        return n - 2, 1.0
    i = bisect_right(cum, d) - 1
    i = min(max(i, 0), n - 2)
    span = cum[i + 1] - cum[i]
    return i, (d - cum[i]) / span if span > 0 else 0.0


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def point_at(coords: Sequence[LatLon], cum: Sequence[float], d: float) -> LatLon:
    """Point located ``d`` miles along a polyline whose cumulative distances are ``cum``."""
    if len(coords) == 1:
        return coords[0]
    i, t = locate(cum, d)
    a, b = coords[i], coords[i + 1]
    return (lerp(a[0], b[0], t), lerp(a[1], b[1], t))


def value_at(cum: Sequence[float], values: Sequence[float], d: float) -> float:
    """Linearly interpolate a per-vertex quantity (e.g. cumulative drive seconds) at ``d``."""
    if len(values) == 1:
        return values[0]
    i, t = locate(cum, d)
    return lerp(values[i], values[i + 1], t)


def bearing_deg(a: LatLon, b: LatLon) -> float:
    """Initial great-circle bearing from a to b, degrees clockwise from north."""
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    dlon = math.radians(b[1] - a[1])
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def destination(origin: LatLon, bearing: float, distance_mi: float) -> LatLon:
    """Point reached travelling ``distance_mi`` from ``origin`` on initial ``bearing``."""
    lat1, lon1 = math.radians(origin[0]), math.radians(origin[1])
    brg = math.radians(bearing)
    ang = distance_mi / EARTH_RADIUS_MI
    lat2 = math.asin(math.sin(lat1) * math.cos(ang) + math.cos(lat1) * math.sin(ang) * math.cos(brg))
    lon2 = lon1 + math.atan2(
        math.sin(brg) * math.sin(ang) * math.cos(lat1),
        math.cos(ang) - math.sin(lat1) * math.sin(lat2),
    )
    return (math.degrees(lat2), (math.degrees(lon2) + 540) % 360 - 180)


def resample(coords: Sequence[LatLon], cum: Sequence[float], step_mi: float) -> list[LatLon]:
    """Points every ``step_mi`` along the line (always including both ends)."""
    total = cum[-1]
    if total <= 0 or step_mi <= 0:
        return [coords[0]]
    count = max(1, int(total // step_mi))
    pts = [point_at(coords, cum, k * step_mi) for k in range(count + 1)]
    if total - count * step_mi > 1e-6:
        pts.append(coords[-1])
    return pts


def simplify(coords: Sequence[LatLon], tolerance_mi: float, keep: Iterable[int] = ()) -> list[int]:
    """Ramer-Douglas-Peucker simplification; returns the indices of retained vertices.

    Indices in ``keep`` are always retained (used for HOS stop vertices).
    Uses a local equirectangular projection, accurate enough at display tolerances.
    """
    n = len(coords)
    if n <= 2:
        return list(range(n))
    mid_lat = math.radians(sum(c[0] for c in coords[:: max(1, n // 50)]) / len(coords[:: max(1, n // 50)]))
    kx = MILES_PER_DEG_LAT * math.cos(mid_lat)
    xs = [c[1] * kx for c in coords]
    ys = [c[0] * MILES_PER_DEG_LAT for c in coords]

    retained = bytearray(n)
    retained[0] = retained[-1] = 1
    forced = sorted({i for i in keep if 0 < i < n - 1})
    for i in forced:
        retained[i] = 1

    anchors = [0, *forced, n - 1]
    stack = [(anchors[k], anchors[k + 1]) for k in range(len(anchors) - 1)]
    tol2 = tolerance_mi * tolerance_mi
    while stack:
        start, end = stack.pop()
        if end - start < 2:
            continue
        ax, ay, bx, by = xs[start], ys[start], xs[end], ys[end]
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        best_i, best_d2 = -1, tol2
        for i in range(start + 1, end):
            px, py = xs[i] - ax, ys[i] - ay
            if seg2 > 0:
                t = max(0.0, min(1.0, (px * dx + py * dy) / seg2))
                ex, ey = px - t * dx, py - t * dy
            else:
                ex, ey = px, py
            d2 = ex * ex + ey * ey
            if d2 > best_d2:
                best_i, best_d2 = i, d2
        if best_i >= 0:
            retained[best_i] = 1
            stack.append((start, best_i))
            stack.append((best_i, end))
    return [i for i in range(n) if retained[i]]


def bounds(points: Iterable[LatLon]) -> tuple[float, float, float, float]:
    """``(west, south, east, north)`` of a point set."""
    lats, lons = zip(*points, strict=True)
    return (min(lons), min(lats), max(lons), max(lats))


def mercator_y(lat: float) -> float:
    """Web-Mercator Y expressed in 'degree' units so that it shares scale with longitude."""
    lat = max(min(lat, 85.0), -85.0)
    return math.degrees(math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def inverse_mercator_y(y: float) -> float:
    return math.degrees(2 * math.atan(math.exp(math.radians(y))) - math.pi / 2)
