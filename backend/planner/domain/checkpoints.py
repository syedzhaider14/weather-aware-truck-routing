"""Weather checkpoint placement along a route.

Checkpoints sit at mile 0, every ``interval`` miles, and at the destination. Each one
"covers" the stretch of road halfway to its neighbours, so the coverage of all
checkpoints adds up to exactly the route length. Risk miles (e.g. "Severe miles") are
the summed coverage of checkpoints at that level.
"""

from __future__ import annotations

from dataclasses import dataclass

from .geo import LatLon, point_at
from .timeline import RouteProfile, TruckTimeline

ALLOWED_INTERVALS_MI = (10, 25, 50)


@dataclass(frozen=True)
class Checkpoint:
    index: int
    mile: float
    point: LatLon
    drive_s: float
    elapsed_s: float  # seconds after departure, including HOS stops
    cover_from_mi: float
    cover_to_mi: float

    @property
    def coverage_mi(self) -> float:
        return self.cover_to_mi - self.cover_from_mi


def checkpoint_miles(total_mi: float, interval_mi: float) -> list[float]:
    """Mile markers for checkpoints, always including origin and destination."""
    if total_mi <= 0:
        return [0.0]
    marks = [0.0]
    k = 1
    while k * interval_mi < total_mi:
        marks.append(k * interval_mi)
        k += 1
    # A final regular checkpoint less than a mile before arrival adds noise, not information.
    if len(marks) > 1 and total_mi - marks[-1] < 1.0:
        marks.pop()
    marks.append(total_mi)
    return marks


def build_checkpoints(profile: RouteProfile, timeline: TruckTimeline, interval_mi: float) -> list[Checkpoint]:
    marks = checkpoint_miles(profile.distance_mi, interval_mi)
    out: list[Checkpoint] = []
    for i, mile in enumerate(marks):
        lo = 0.0 if i == 0 else (marks[i - 1] + mile) / 2
        hi = profile.distance_mi if i == len(marks) - 1 else (mile + marks[i + 1]) / 2
        drive_s = profile.drive_at_mile(mile)
        out.append(
            Checkpoint(
                index=i,
                mile=mile,
                point=point_at(profile.coords, profile.cum_miles, mile),
                drive_s=drive_s,
                elapsed_s=timeline.elapsed_at(drive_s),
                cover_from_mi=lo,
                cover_to_mi=hi,
            )
        )
    return out
