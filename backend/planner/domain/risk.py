"""Weather risk classification — the assessment's risk & load rules, encoded as data.

Boundary convention (the brief lists ranges such as "25–34" and "0.10–0.25"):

* Every band is ``lower <= value < upper`` — the lower bound is inclusive, the upper
  bound exclusive — so integer ranges like 25–34 mph cover 25.0 ≤ wind < 35.0.
* The *Severe* band of rain and snow is closed on the right ("0.50–1.00" then ">1.00"),
  so exactly 1.00 in/hr of rain is Severe and anything above it is No Travel.

These thresholds are also served to the frontend (``GET /api/config``) so the map legend
and the classifier can never drift apart.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from enum import IntEnum
from typing import Literal

Factor = Literal["wind", "rain", "snow"]


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return _LABELS[self]

    @property
    def key(self) -> str:
        return self.name.lower()


_LABELS = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}


@dataclass(frozen=True)
class BandScale:
    """Upper bounds separating Low|Moderate|High|Severe|No Travel for one weather factor."""

    factor: Factor
    unit: str
    bounds: tuple[float, float, float, float]
    severe_upper_inclusive: bool

    def level(self, value: float) -> RiskLevel:
        for idx, upper in enumerate(self.bounds):
            closed = self.severe_upper_inclusive and idx == len(self.bounds) - 1
            if value < upper or (closed and value == upper):
                return RiskLevel(idx)
        return RiskLevel.NO_TRAVEL


WIND = BandScale("wind", "mph", (25.0, 35.0, 45.0, 55.0), severe_upper_inclusive=False)
RAIN = BandScale("rain", "in/hr", (0.10, 0.25, 0.50, 1.00), severe_upper_inclusive=True)
SNOW = BandScale("snow", "in/hr", (0.5, 1.0, 2.0, 3.0), severe_upper_inclusive=True)
SCALES: dict[Factor, BandScale] = {"wind": WIND, "rain": RAIN, "snow": SNOW}


@dataclass(frozen=True)
class LoadRule:
    """Wind-speed window combined with a load-weight condition that sets a minimum level."""

    id: str
    wind_min_mph: float
    wind_max_mph: float  # exclusive
    load_over_lbs: float | None  # ``None`` = applies to any load
    level: RiskLevel
    description: str

    def applies(self, wind_mph: float, load_lbs: float) -> bool:
        in_window = self.wind_min_mph <= wind_mph < self.wind_max_mph
        heavy_enough = self.load_over_lbs is None or load_lbs > self.load_over_lbs
        return in_window and heavy_enough


LOAD_RULES: tuple[LoadRule, ...] = (
    LoadRule("wind_55_any_load", 55.0, math.inf, None, RiskLevel.NO_TRAVEL, "Wind ≥55 mph → No Travel for any load"),
    LoadRule(
        "wind_45_54_over_30k",
        45.0,
        55.0,
        30_000,
        RiskLevel.NO_TRAVEL,
        "Wind 45–54 mph with load >30,000 lb → No Travel",
    ),
    LoadRule(
        "wind_35_44_over_40k", 35.0, 45.0, 40_000, RiskLevel.SEVERE, "Wind 35–44 mph with load >40,000 lb → Severe"
    ),
)


@dataclass(frozen=True)
class FactorRisk:
    factor: Factor
    value: float
    unit: str
    base_level: RiskLevel  # level from the threshold table alone
    level: RiskLevel  # after load rules
    rule: str | None = None  # description of the load rule that escalated it, if any


@dataclass(frozen=True)
class RiskAssessment:
    level: RiskLevel
    factors: tuple[FactorRisk, ...] = field(default_factory=tuple)

    @property
    def drivers(self) -> tuple[FactorRisk, ...]:
        """Factors responsible for the overall level (empty when the level is Low)."""
        if self.level == RiskLevel.LOW:
            return ()
        return tuple(f for f in self.factors if f.level == self.level)

    @property
    def load_rule(self) -> str | None:
        for f in self.drivers:
            if f.rule and f.level > f.base_level:
                return f.rule
        return None


def assess_wind(wind_mph: float, load_lbs: float) -> FactorRisk:
    base = WIND.level(wind_mph)
    level, rule = base, None
    for r in LOAD_RULES:
        if r.applies(wind_mph, load_lbs) and r.level >= level:
            level, rule = r.level, r.description
    return FactorRisk("wind", wind_mph, WIND.unit, base, level, rule)


def assess(wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lbs: float) -> RiskAssessment:
    """Overall checkpoint risk = the worst of the wind (load-adjusted), rain and snow levels."""
    wind = assess_wind(wind_mph, load_lbs)
    rain_level = RAIN.level(rain_in_hr)
    snow_level = SNOW.level(snow_in_hr)
    factors = (
        wind,
        FactorRisk("rain", rain_in_hr, RAIN.unit, rain_level, rain_level),
        FactorRisk("snow", snow_in_hr, SNOW.unit, snow_level, snow_level),
    )
    return RiskAssessment(max(f.level for f in factors), factors)


def assess_partial(
    wind_mph: float | None, rain_in_hr: float | None, snow_in_hr: float | None, load_lbs: float
) -> RiskAssessment | None:
    """Like :func:`assess`, for a forecast that may be missing values (``None``).

    A missing factor could only raise the overall level, never lower it. So a partial
    forecast gives a level only when the known factors already reach No Travel. Otherwise
    the result is ``None`` (unknown); a missing value is never read as calm weather.
    """
    factors: list[FactorRisk] = []
    if wind_mph is not None:
        factors.append(assess_wind(wind_mph, load_lbs))
    for factor, value, scale in (("rain", rain_in_hr, RAIN), ("snow", snow_in_hr, SNOW)):
        if value is not None:
            level = scale.level(value)
            factors.append(FactorRisk(factor, value, scale.unit, level, level))
    if not factors:
        return None
    level = max(f.level for f in factors)
    if len(factors) < 3 and level < RiskLevel.NO_TRAVEL:
        return None
    return RiskAssessment(level, tuple(factors))


def rules_payload() -> dict:
    """Serializable description of every threshold and load rule (for the UI legend)."""
    return {
        "levels": [{"value": lvl.value, "key": lvl.key, "label": lvl.label} for lvl in RiskLevel],
        "scales": {
            name: {
                "unit": s.unit,
                "bounds": list(s.bounds),
                "severe_upper_inclusive": s.severe_upper_inclusive,
            }
            for name, s in SCALES.items()
        },
        "load_rules": [
            {
                "id": r.id,
                "wind_min_mph": r.wind_min_mph,
                "wind_max_mph": None if math.isinf(r.wind_max_mph) else r.wind_max_mph,
                "load_over_lbs": r.load_over_lbs,
                "level": r.level.value,
                "description": r.description,
            }
            for r in LOAD_RULES
        ],
    }
