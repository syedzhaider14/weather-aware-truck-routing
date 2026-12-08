"""Hourly forecast series and the rules for reading them at an arbitrary instant.

Open-Meteo reports two kinds of hourly values and they need different handling:

* **Instantaneous** values (wind speed, gusts, temperature) are valid *at* the timestamp,
  so a truck arriving at 14:40 gets a linear blend of the 14:00 and 15:00 values.
* **Accumulations** (rain, showers, snowfall) are the total over the *preceding* hour, so
  the value stamped 15:00 is the rate during 14:00–15:00. A truck arriving at 14:40
  therefore reads the 15:00 bucket. Its unit (inches over one hour) is directly in/hr.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

HOUR_S = 3600


@dataclass(frozen=True)
class WeatherSample:
    """Forecast at one instant. ``None`` means the provider had no value: it is never read as zero."""

    wind_mph: float | None
    gust_mph: float | None
    rain_in_hr: float | None
    snow_in_hr: float | None
    temp_f: float | None
    weather_code: int | None


@dataclass
class HourlySeries:
    """Hourly values starting at ``start`` (unix seconds, on the hour)."""

    start: int
    wind: list[float | None]
    gust: list[float | None]
    rain: list[float | None]  # rain + showers, in/hr
    snow: list[float | None]  # snowfall, in/hr
    temp: list[float | None]
    code: list[int | None]
    timezone: str = "UTC"

    @property
    def end(self) -> int:
        return self.start + (len(self.wind) - 1) * HOUR_S

    def _instant(self, values: list[float | None], t: float) -> float | None:
        pos = (t - self.start) / HOUR_S
        i = math.floor(pos)
        if i < 0 or i >= len(values):
            return None
        frac = pos - i
        a = values[i]
        if frac < 1e-9:
            return a
        if i + 1 >= len(values):
            return None
        b = values[i + 1]
        if a is None or b is None:
            return a if b is None else b
        return a + (b - a) * frac

    def _bucket_index(self, t: float) -> int | None:
        """Index of the accumulation bucket covering instant ``t`` (the one ending after it)."""
        i = math.floor((t - self.start) / HOUR_S) + 1
        return i if 0 <= i < len(self.wind) else None

    def sample(self, t: float) -> WeatherSample | None:
        """Values at instant ``t``; ``None`` outside the series or when it has no wind, rain or snow value."""
        bucket = self._bucket_index(t)
        if t < self.start or bucket is None:
            return None
        wind = self._instant(self.wind, t)
        rain, snow = self.rain[bucket], self.snow[bucket]
        if wind is None and rain is None and snow is None:
            return None
        return WeatherSample(
            wind_mph=wind,
            gust_mph=self._instant(self.gust, t),
            rain_in_hr=rain,
            snow_in_hr=snow,
            temp_f=self._instant(self.temp, t),
            weather_code=self.code[bucket],
        )
