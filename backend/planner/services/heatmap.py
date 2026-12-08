"""Hourly weather grid over the trip corridor for the 0–48 h heatmap slider.

Values are packed hour-major (``index = hour * n_cells + cell``) as scaled integers to
keep the payload compact: wind/gust/temp ×10, rain/snow ×1000. ``null`` marks missing
data. The ``risk`` field is computed with the same classifier as the checkpoints, so the
heatmap and the route assessment always agree.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

from ..domain.corridor import build_corridor_grid
from ..domain.geo import LatLon
from ..domain.risk import assess_partial
from .weather import OpenMeteoClient

HOUR_S = 3600
SCALE = {"wind": 10, "gust": 10, "rain": 1000, "snow": 1000, "temp": 10}


def _q(value: float | None, factor: int) -> int | None:
    return None if value is None else round(value * factor)


class HeatmapService:
    def __init__(self, weather: OpenMeteoClient, *, max_cells: int = 320):
        self.weather = weather
        self.max_cells = max_cells

    def build(
        self,
        paths: list[list[LatLon]],
        start: datetime,
        *,
        hours: int,
        load_lbs: float,
        wind_basis: Literal["sustained", "gust"] = "sustained",
    ) -> dict:
        grid = build_corridor_grid(paths, max_cells=self.max_cells)
        t0 = start.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
        series = self.weather.hourly(grid.centers, t0 - timedelta(hours=1), t0 + timedelta(hours=hours + 1))

        n, frames = len(grid.active), hours + 1
        fields: dict[str, list[int | None]] = {k: [None] * (n * frames) for k in (*SCALE, "risk")}
        base = t0.timestamp()
        for i, s in enumerate(series):
            if s is None:
                continue
            for h in range(frames):
                sample = s.sample(base + h * HOUR_S)
                if sample is None:
                    continue
                idx = h * n + i
                fields["wind"][idx] = _q(sample.wind_mph, SCALE["wind"])
                fields["gust"][idx] = _q(sample.gust_mph, SCALE["gust"])
                fields["rain"][idx] = _q(sample.rain_in_hr, SCALE["rain"])
                fields["snow"][idx] = _q(sample.snow_in_hr, SCALE["snow"])
                fields["temp"][idx] = _q(sample.temp_f, SCALE["temp"])
                wind = sample.gust_mph if wind_basis == "gust" else sample.wind_mph
                risk = assess_partial(wind, sample.rain_in_hr, sample.snow_in_hr, load_lbs)
                fields["risk"][idx] = None if risk is None else risk.level.value

        return {
            "start_time": t0.isoformat().replace("+00:00", "Z"),
            "step_s": HOUR_S,
            "hours": hours,
            "grid": {
                "cols": grid.cols,
                "rows": grid.rows,
                "west": round(grid.west, 5),
                "east": round(grid.east, 5),
                "north": round(grid.north, 5),
                "south": round(grid.south, 5),
                "cell_mi": round(grid.cell_mi, 2),
                "buffer_mi": round(grid.buffer_mi, 1),
            },
            "active": grid.active,
            "scale": SCALE,
            "fields": fields,
        }
