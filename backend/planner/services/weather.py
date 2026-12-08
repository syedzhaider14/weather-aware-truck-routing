"""Open-Meteo hourly forecasts for many points at once.

* Points are snapped to a ~2 km grid so nearby checkpoints (and repeated plans) share a
  forecast; the forecast models themselves are 3–13 km resolution.
* Up to ``batch_size`` locations go in one request (Open-Meteo multi-location syntax);
  batches run concurrently. Small batches matter: the API's latency grows sharply with
  the number of cold (never-requested) coordinates in a single call.
* Each location's series is cached for ``ttl_s`` (models update hourly).
* ``timezone=auto`` returns every location's IANA zone, so ETAs can be shown in the
  local time of the checkpoint; ``timeformat=unixtime`` keeps the maths in UTC.
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import requests
from django.core.cache import BaseCache

from ..domain.geo import LatLon
from ..domain.weather import HOUR_S, HourlySeries
from ..exceptions import UpstreamError, UpstreamRateLimited
from .http import HttpClient, json_body, provider_text

logger = logging.getLogger(__name__)

HOURLY_VARIABLES = (
    "wind_speed_10m",
    "wind_gusts_10m",
    "rain",
    "showers",
    "snowfall",
    "temperature_2m",
    "weather_code",
)
FORECAST_HORIZON_DAYS = 15  # Open-Meteo serves 16 days; stay one day inside it.
MAX_UTC_BEHIND = timedelta(hours=12)  # local time can be up to 12 h behind UTC …
MAX_UTC_AHEAD = timedelta(hours=14)  # … and up to 14 h ahead of it
BLOCK_H = 6
Cell = tuple[float, float]


def request_window(start: datetime, end: datetime, now: datetime | None = None) -> tuple[datetime, datetime] | None:
    """Naive local-time ``(start_hour, end_hour)`` that covers the UTC window in every time zone."""
    now = now or datetime.now(UTC)
    lo = (start - MAX_UTC_BEHIND).astimezone(UTC).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    hi = (end + MAX_UTC_AHEAD).astimezone(UTC).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    lo -= timedelta(hours=lo.hour % BLOCK_H)
    hi += timedelta(hours=(BLOCK_H - hi.hour % BLOCK_H) % BLOCK_H)
    floor = (now - timedelta(days=60)).replace(tzinfo=None)
    ceiling = (now + timedelta(days=FORECAST_HORIZON_DAYS)).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    lo, hi = max(lo, floor), min(hi, ceiling)
    return (lo, hi) if lo < hi else None


def _add(a: float | None, b: float | None) -> float | None:
    """Rain + showers. Unknown if either part is unknown: a missing value is not zero."""
    return None if a is None or b is None else a + b


# IANA zone names ("America/Chicago", "Etc/GMT+5"); the browser formats ETAs with them.
_TIMEZONE = re.compile(r"^[A-Za-z][A-Za-z0-9_+\-]*(?:/[A-Za-z0-9_+\-]+){0,2}$")


def _values(hourly: dict, key: str, n: int, *, lo: float | None = 0.0) -> list[float | None]:
    """One hourly variable: ``n`` finite numbers (``>= lo`` when given) or nulls."""
    raw = hourly.get(key)
    if not isinstance(raw, list) or len(raw) != n:
        raise ValueError(f"{key}: expected {n} values")
    out: list[float | None] = []
    for v in raw:
        if v is None:
            out.append(None)
        elif isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v) and (lo is None or v >= lo):
            out.append(float(v))
        else:
            raise ValueError(f"{key}: invalid value {v!r}")
    return out


def parse_series(payload: dict) -> HourlySeries:
    """Validate one location's forecast. Raises ``ValueError`` (or ``TypeError``) if it is unusable."""
    hourly = payload["hourly"]
    if not isinstance(hourly, dict):
        raise ValueError("hourly is not an object")
    times = hourly.get("time")
    if not isinstance(times, list) or not times:
        raise ValueError("empty hourly series")
    if not all(isinstance(t, int) and not isinstance(t, bool) for t in times):
        raise ValueError("non-integer timestamps")
    n = len(times)
    # Unix timestamps are consecutive hours even across DST changes; guard anyway.
    if times[0] % HOUR_S or any(times[i + 1] - times[i] != HOUR_S for i in range(n - 1)):
        raise ValueError("non-hourly time axis")
    rain = [_add(r, s) for r, s in zip(_values(hourly, "rain", n), _values(hourly, "showers", n), strict=True)]
    codes = _values(hourly, "weather_code", n)
    tz = payload.get("timezone")
    return HourlySeries(
        start=times[0],
        wind=_values(hourly, "wind_speed_10m", n),
        gust=_values(hourly, "wind_gusts_10m", n),
        rain=rain,
        snow=_values(hourly, "snowfall", n),
        temp=_values(hourly, "temperature_2m", n, lo=None),
        code=[None if c is None else int(c) for c in codes],
        timezone=tz if isinstance(tz, str) and len(tz) <= 64 and _TIMEZONE.match(tz) else "UTC",
    )


class OpenMeteoClient:
    def __init__(
        self,
        session: HttpClient,
        base_url: str,
        cache: BaseCache,
        *,
        api_key: str = "",
        cell_deg: float = 0.02,
        batch_size: int = 50,
        workers: int = 6,
        ttl_s: int = 1800,
        timeout: float = 30,
    ):
        self.session = session
        self.base_url = base_url.rstrip("/")
        self.cache = cache
        self.api_key = api_key
        self.cell_deg = cell_deg
        self.batch_size = batch_size
        self.workers = workers
        self.ttl_s = ttl_s
        self.timeout = timeout

    def snap(self, point: LatLon) -> Cell:
        d = self.cell_deg
        return (round(round(point[0] / d) * d, 4), round(round(point[1] / d) * d, 4))

    def hourly(self, points: Sequence[LatLon], start: datetime, end: datetime) -> list[HourlySeries | None]:
        """Hourly series covering ``[start, end]`` (UTC) for each point; ``None`` if unavailable.

        With ``timezone=auto`` Open-Meteo reads ``start_hour``/``end_hour`` in each location's
        *local* time, so the window is padded by the widest possible UTC offsets (−12 h/+14 h)
        and aligned to 6-hour blocks so that similar requests share cache entries.
        """
        window = request_window(start, end)
        if window is None:
            return [None] * len(points)
        lo, hi = window

        cells = [self.snap(p) for p in points]
        unique = list(dict.fromkeys(cells))
        keys = {c: f"wx:v2:{c[0]}:{c[1]}:{lo:%Y%m%d%H}:{hi:%Y%m%d%H}" for c in unique}
        found: dict[Cell, HourlySeries] = {}
        cached = self.cache.get_many(list(keys.values()))
        for cell, key in keys.items():
            if key in cached:
                found[cell] = cached[key]
        missing = [c for c in unique if c not in found]
        if missing:
            fetched = self._fetch_all(missing, lo, hi)
            self.cache.set_many({keys[c]: s for c, s in fetched.items()}, self.ttl_s)
            found.update(fetched)
        return [found.get(c) for c in cells]

    def _fetch_all(self, cells: list[Cell], lo: datetime, hi: datetime) -> dict[Cell, HourlySeries]:
        batches = [cells[i : i + self.batch_size] for i in range(0, len(cells), self.batch_size)]
        out: dict[Cell, HourlySeries] = {}
        with ThreadPoolExecutor(max_workers=min(self.workers, len(batches))) as pool:
            for result in pool.map(lambda b: self._fetch(b, lo, hi), batches):
                out.update(result)
        return out

    def _fetch(self, cells: list[Cell], lo: datetime, hi: datetime) -> dict[Cell, HourlySeries]:
        params = {
            "latitude": ",".join(f"{c[0]:.4f}" for c in cells),
            "longitude": ",".join(f"{c[1]:.4f}" for c in cells),
            "hourly": ",".join(HOURLY_VARIABLES),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "temperature_unit": "fahrenheit",
            "timezone": "auto",
            "timeformat": "unixtime",
            "start_hour": lo.strftime("%Y-%m-%dT%H:%M"),
            "end_hour": hi.strftime("%Y-%m-%dT%H:%M"),
        }
        if self.api_key:
            params["apikey"] = self.api_key
        try:
            resp = self.session.get(f"{self.base_url}/v1/forecast", params=params, timeout=self.timeout)
        except requests.RequestException as exc:
            raise UpstreamError("open-meteo", "The weather service is unreachable.") from exc
        if resp.status_code == 429:
            raise UpstreamRateLimited("open-meteo", "Weather API rate limit reached — please retry in a minute.")
        if resp.status_code >= 400:
            try:
                body = resp.json()
            except ValueError:
                body = None
            reason = provider_text(body.get("reason") if isinstance(body, dict) else None, f"HTTP {resp.status_code}")
            raise UpstreamError("open-meteo", f"Weather request failed: {reason}")

        payload = json_body(resp, "open-meteo", (dict, list))
        items = payload if isinstance(payload, list) else [payload]
        if len(items) != len(cells):
            raise UpstreamError("open-meteo", "Weather service returned an unexpected number of locations.")
        out: dict[Cell, HourlySeries] = {}
        for cell, item in zip(cells, items, strict=True):
            try:
                out[cell] = parse_series(item)
            except (KeyError, TypeError, ValueError) as exc:
                # Left out, so the checkpoints it serves count as unscored rather than calm.
                logger.warning("Unusable forecast for %s: %s", cell, exc)
        return out
