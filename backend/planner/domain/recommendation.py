"""Route ranking and the human-readable reasoning behind a recommendation.

Order of preference, applied lexicographically (the brief's list, with two stricter tiers
added on top):

0. Fewest **No Travel** miles — a hard safety constraint that outranks everything.
1. Fewest **unscored** miles — road with no usable forecast could hide anything, so a
   route is never preferred because part of it went unchecked. Observed No Travel still
   comes first: a known closure is worse than a gap in the data.
2. Fewest **Severe** miles.
3. Fewest **High** miles.
4. Lowest distance-weighted **average risk** (Low=0 … No Travel=4) over the scored miles.
5. Shortest **total travel time** (drive time + required rest).

Miles are compared at 0.1-mile resolution and average risk at 0.01 so floating-point
noise never decides a recommendation.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from .risk import RiskLevel

Status = Literal["clear", "caution", "danger", "no_travel"]


@dataclass
class RouteRisk:
    route_id: str
    trip_time_s: float
    miles_by_level: dict[RiskLevel, float] = field(default_factory=lambda: dict.fromkeys(RiskLevel, 0.0))
    unknown_mi: float = 0.0

    @property
    def known_mi(self) -> float:
        return sum(self.miles_by_level.values())

    @property
    def avg_risk(self) -> float:
        known = self.known_mi
        if known <= 0:
            return 0.0
        return sum(level.value * mi for level, mi in self.miles_by_level.items()) / known

    @property
    def max_level(self) -> RiskLevel:
        for level in sorted(RiskLevel, reverse=True):
            if self.miles_by_level[level] > 0:
                return level
        return RiskLevel.LOW

    def miles(self, level: RiskLevel) -> float:
        return self.miles_by_level[level]

    def add(self, level: RiskLevel | None, miles: float) -> None:
        if level is None:
            self.unknown_mi += miles
        else:
            self.miles_by_level[level] += miles


def sort_key(r: RouteRisk) -> tuple[float, float, float, float, float, float]:
    return (
        round(r.miles(RiskLevel.NO_TRAVEL), 1),
        round(r.unknown_mi, 1),
        round(r.miles(RiskLevel.SEVERE), 1),
        round(r.miles(RiskLevel.HIGH), 1),
        round(r.avg_risk, 2),
        round(r.trip_time_s),
    )


def rank(routes: list[RouteRisk]) -> list[RouteRisk]:
    """Best route first. Python's sort is stable, so exact ties keep provider order."""
    return sorted(routes, key=sort_key)


def status_of(r: RouteRisk) -> Status:
    if r.miles(RiskLevel.NO_TRAVEL) > 0:
        return "no_travel"
    if r.miles(RiskLevel.SEVERE) > 0:
        return "danger"
    # A route is only "clear" when every mile was scored.
    if r.miles(RiskLevel.HIGH) > 0 or r.miles(RiskLevel.MODERATE) > 0 or r.unknown_mi > 0:
        return "caution"
    return "clear"


def _mi(x: float) -> str:
    return f"{x:,.0f} mi" if x >= 10 else f"{x:,.1f} mi"


def _duration(seconds: float) -> str:
    minutes = round(abs(seconds) / 60)
    h, m = divmod(minutes, 60)
    return f"{h} h {m:02d} min" if h else f"{m} min"


def explain(winner: RouteRisk, other: RouteRisk, name: dict[str, str]) -> str:
    """One sentence naming the first criterion on which ``winner`` beats ``other``."""
    w, o = sort_key(winner), sort_key(other)
    wn, on = name[winner.route_id], name[other.route_id]
    if w[0] != o[0]:
        return f"{on} has {_mi(o[0])} of No Travel conditions vs {_mi(w[0])} on {wn}."
    if w[1] != o[1]:
        return f"{on} has {_mi(o[1])} without a usable forecast vs {_mi(w[1])} on {wn}."
    for idx, label in ((2, "Severe"), (3, "High")):
        if w[idx] != o[idx]:
            return f"{on} has {_mi(o[idx])} of {label} conditions vs {_mi(w[idx])} on {wn}."
    if w[4] != o[4]:
        return f"Same Severe/High exposure; {wn} has lower average risk ({w[4]:.2f} vs {o[4]:.2f})."
    if w[5] != o[5]:
        return f"Equal weather risk; {wn} is {_duration(o[5] - w[5])} faster than {on}."
    return f"{wn} and {on} are equivalent on risk and travel time."


def headline(winner: RouteRisk, name: str) -> str:
    gap = winner.unknown_mi
    note = f" {_mi(gap)} of the route has no usable forecast; check conditions there before leaving." if gap > 0 else ""
    status = status_of(winner)
    if status == "no_travel":
        return (
            f"No safe route at this departure time. {name} is the least bad option but still crosses "
            f"{_mi(winner.miles(RiskLevel.NO_TRAVEL))} of No Travel conditions — consider delaying departure.{note}"
        )
    if status == "danger":
        text = f"{name} is recommended, but expect {_mi(winner.miles(RiskLevel.SEVERE))} of Severe conditions."
    elif winner.miles(RiskLevel.HIGH) > 0:
        text = f"{name} is recommended with {_mi(winner.miles(RiskLevel.HIGH))} of High-risk weather."
    elif winner.miles(RiskLevel.MODERATE) > 0:
        text = f"{name} is recommended — only Moderate weather expected along the way."
    elif gap > 0:
        text = f"{name} is recommended — no adverse weather in the forecasts that are available."
    else:
        text = f"{name} is recommended — clear conditions expected along the entire route."
    return text + note
