"""Truck travel-time model: governed top speed plus FMCSA hours-of-service stops.

Routing engines return drive time only. A truck's real arrival time at a checkpoint
800 miles away also depends on mandatory rest, and that shifts *which hour's* forecast
applies — so the ETA model directly affects risk correctness.

Simplified property-carrying HOS rules (49 CFR 395.3) modelled here:

* a 30-minute break after 8 cumulative hours of driving;
* a 10-hour off-duty rest after 11 hours of driving in a shift (resets both counters).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal

from .geo import LatLon, locate

HOUR = 3600.0
MAX_DRIVE_S = 30 * 24 * HOUR  # no supported trip needs more than 30 days of driving


@dataclass(frozen=True)
class HosPolicy:
    enabled: bool = True
    drive_before_break_s: float = 8 * HOUR
    break_s: float = 0.5 * HOUR
    drive_per_shift_s: float = 11 * HOUR
    rest_s: float = 10 * HOUR


@dataclass(frozen=True)
class Stop:
    kind: Literal["break", "rest"]
    drive_s: float  # cumulative drive time at which the stop begins
    duration_s: float
    elapsed_s: float  # wall-clock seconds after departure at which the stop begins


def cap_segment_times(seg_miles: list[float], seg_seconds: list[float], max_speed_mph: float) -> list[float]:
    """Never let a segment be driven faster than the truck's governed top speed."""
    if max_speed_mph <= 0:
        return list(seg_seconds)
    return [max(sec, miles / max_speed_mph * HOUR) for miles, sec in zip(seg_miles, seg_seconds, strict=True)]


def plan_stops(total_drive_s: float, policy: HosPolicy) -> list[Stop]:
    """Insert breaks/rests along the drive-time axis. No stop is planned at arrival."""
    if not math.isfinite(total_drive_s) or not 0 <= total_drive_s <= MAX_DRIVE_S:
        # Also keeps the loop below bounded: NaN would never satisfy its exit test.
        raise ValueError(f"drive time out of range: {total_drive_s!r}")
    if not policy.enabled:
        return []
    stops: list[Stop] = []
    drive = since_break = in_shift = 0.0
    offset = 0.0  # stop time accumulated so far
    while True:
        step = min(policy.drive_before_break_s - since_break, policy.drive_per_shift_s - in_shift)
        if drive + step >= total_drive_s - 1e-6:
            return stops
        drive += step
        since_break += step
        in_shift += step
        if in_shift >= policy.drive_per_shift_s - 1e-6:
            stops.append(Stop("rest", drive, policy.rest_s, drive + offset))
            offset += policy.rest_s
            since_break = in_shift = 0.0
        else:
            stops.append(Stop("break", drive, policy.break_s, drive + offset))
            offset += policy.break_s
            since_break = 0.0


@dataclass
class TruckTimeline:
    """Bidirectional mapping between drive time and elapsed wall-clock time."""

    total_drive_s: float
    stops: list[Stop] = field(default_factory=list)

    @classmethod
    def build(cls, total_drive_s: float, policy: HosPolicy) -> TruckTimeline:
        return cls(total_drive_s, plan_stops(total_drive_s, policy))

    @property
    def total_elapsed_s(self) -> float:
        return self.total_drive_s + sum(s.duration_s for s in self.stops)

    def elapsed_at(self, drive_s: float) -> float:
        """Wall-clock time when the truck *arrives* at a point ``drive_s`` into the drive."""
        return drive_s + sum(s.duration_s for s in self.stops if s.drive_s < drive_s - 1e-9)

    def drive_at(self, elapsed_s: float) -> float:
        """Inverse of :meth:`elapsed_at`; constant while the truck is stopped."""
        offset = 0.0
        for s in self.stops:
            start = s.drive_s + offset
            if elapsed_s < start:
                break
            if elapsed_s < start + s.duration_s:
                return s.drive_s
            offset += s.duration_s
        return max(0.0, min(elapsed_s - offset, self.total_drive_s))


@dataclass
class RouteProfile:
    """A route's full-resolution geometry with per-vertex distance and drive time."""

    coords: list[LatLon]
    cum_miles: list[float]
    cum_drive_s: list[float]

    @property
    def distance_mi(self) -> float:
        return self.cum_miles[-1]

    @property
    def drive_s(self) -> float:
        return self.cum_drive_s[-1]

    def mile_at_drive(self, drive_s: float) -> float:
        i, t = locate(self.cum_drive_s, drive_s)
        return self.cum_miles[i] + (self.cum_miles[i + 1] - self.cum_miles[i]) * t if len(self.cum_miles) > 1 else 0.0

    def drive_at_mile(self, mile: float) -> float:
        i, t = locate(self.cum_miles, mile)
        if len(self.cum_drive_s) == 1:
            return 0.0
        return self.cum_drive_s[i] + (self.cum_drive_s[i + 1] - self.cum_drive_s[i]) * t
