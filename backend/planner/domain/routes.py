"""Route candidates and the similarity measures used to keep alternatives genuinely distinct."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from functools import cached_property
from typing import Literal

from .geo import LatLon, cumulative_miles, resample
from .timeline import MAX_DRIVE_S

CandidateKind = Literal["primary", "alternate", "detour"]

# ~0.7 mi cells: coarse enough that both carriageways of a divided highway share a cell.
_CELL_DEG = 0.01
_SAMPLE_STEP_MI = 0.5


@dataclass
class RouteCandidate:
    coords: list[LatLon]
    seg_seconds: list[float]  # provider drive time per segment (len = len(coords) - 1)
    provider: str
    kind: CandidateKind = "primary"
    road_miles: dict[str, float] = field(default_factory=dict)
    via: LatLon | None = None

    @cached_property
    def cum_miles(self) -> list[float]:
        return cumulative_miles(self.coords)

    @property
    def distance_mi(self) -> float:
        return self.cum_miles[-1]

    @property
    def duration_s(self) -> float:
        return sum(self.seg_seconds)

    @cached_property
    def cell_sequence(self) -> list[tuple[int, int]]:
        pts = resample(self.coords, self.cum_miles, _SAMPLE_STEP_MI)
        return [(round(lat / _CELL_DEG), round(lon / _CELL_DEG)) for lat, lon in pts]

    @cached_property
    def cells(self) -> frozenset[tuple[int, int]]:
        return frozenset(self.cell_sequence)

    @cached_property
    def dilated_cells(self) -> frozenset[tuple[int, int]]:
        return frozenset((a + da, b + db) for a, b in self.cells for da in (-1, 0, 1) for db in (-1, 0, 1))


def validate_candidate(c: RouteCandidate) -> None:
    """Raise ``ValueError`` unless a provider's route is usable: in-range coordinates, one
    finite, non-negative time per segment, and a total drive time that is plausible."""
    if len(c.coords) < 2:
        raise ValueError("route has fewer than two points")
    if len(c.seg_seconds) != len(c.coords) - 1:
        raise ValueError("segment times do not match the geometry")
    for lat, lon in c.coords:
        if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("coordinate out of range")
    if not all(math.isfinite(s) and s >= 0 for s in c.seg_seconds):
        raise ValueError("invalid segment time")
    total = sum(c.seg_seconds)
    if total > MAX_DRIVE_S:
        raise ValueError("drive time is implausibly long")
    if total <= 0 and c.distance_mi > 0.5:
        raise ValueError("route covers distance in no time")


def route_labels(routes: list[RouteCandidate], max_roads: int = 2, min_miles: float = 5.0) -> list[str]:
    """Name each route by the roads that set it apart, e.g. 'via I-70 · US-36'.

    A road's score is the miles this route spends on it minus the most any other option
    spends on it, so two routes that both mostly follow I-80 are told apart by the
    stretches where they differ. The route's single busiest road always comes first.
    """
    labels = []
    for idx, route in enumerate(routes):
        others = [r for j, r in enumerate(routes) if j != idx]
        roads = {k: v for k, v in route.road_miles.items() if k and v >= min_miles}
        if not roads:
            labels.append("")
            continue
        busiest = max(roads, key=roads.__getitem__)

        def distinct(road: str, miles: float, others: list[RouteCandidate] = others) -> float:
            return miles - max((o.road_miles.get(road, 0.0) for o in others), default=0.0)

        ranked = sorted(roads.items(), key=lambda kv: distinct(*kv), reverse=True)
        picked = [busiest]
        for road, miles in ranked:
            if len(picked) == max_roads:
                break
            if road not in picked and (distinct(road, miles) > min_miles or not others):
                picked.append(road)
        labels.append("via " + " · ".join(picked))
    return labels


def overlap(candidate: RouteCandidate, reference: RouteCandidate) -> float:
    """Fraction of ``candidate`` that runs along ``reference`` (0 = disjoint, 1 = identical)."""
    cells = candidate.cell_sequence
    if not cells:
        return 1.0
    ref = reference.dilated_cells
    return sum(1 for c in cells if c in ref) / len(cells)


def backtrack_fraction(candidate: RouteCandidate, min_gap_samples: int = 8) -> float:
    """Share of the route that revisits road it already drove (a detour 'spur' to a via point)."""
    first_seen: dict[tuple[int, int], int] = {}
    revisits = 0
    seq = candidate.cell_sequence
    for i, cell in enumerate(seq):
        seen = first_seen.setdefault(cell, i)
        if i - seen > min_gap_samples:
            revisits += 1
    return revisits / len(seq) if seq else 0.0


# Interstate / US / state-route references: "I 80", "US-30", "CA 99", "SR 1".
_REF_RE = re.compile(r"^(I|US|SR|[A-Z]{2})[ -]?(\d+[A-Z]?)\b")


def normalise_road_name(name: str) -> str:
    """Make 'I 80', 'I-80 West', 'I 80;US 30' comparable (first ref wins)."""
    name = name.split(";")[0].strip()
    m = _REF_RE.match(name)
    if m:
        return f"{m.group(1)}-{m.group(2)}"
    return name
