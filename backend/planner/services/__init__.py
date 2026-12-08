"""Service wiring. Views obtain collaborators here, and tests swap them via ``override``."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

from django.conf import settings
from django.core.cache import cache

from .geocoding import Geocoder
from .heatmap import HeatmapService
from .http import SessionPool, build_session
from .planner import PlannerConfig, TripPlanner
from .routing import OsrmProvider, RouteOptionsBuilder, ValhallaProvider
from .weather import OpenMeteoClient


@dataclass
class Services:
    geocoder: Geocoder
    planner: TripPlanner
    heatmap: HeatmapService


_override: Services | None = None


@lru_cache(maxsize=1)
def _build() -> Services:
    cfg = settings.PLANNER
    # One pool for every provider: each request borrows a session no other thread is using.
    session = SessionPool(lambda: build_session(cfg["USER_AGENT"]))
    geocoder = Geocoder(session, cfg["PHOTON_URL"], cfg["NOMINATIM_URL"], cache)
    valhalla = ValhallaProvider(session, cfg["VALHALLA_URL"])
    osrm = OsrmProvider(session, cfg["OSRM_URL"])
    primary, fallback = (osrm, None) if cfg["ROUTING_PROVIDER"] == "osrm" else (valhalla, osrm)
    options = RouteOptionsBuilder(primary, fallback, cache)
    weather = OpenMeteoClient(session, cfg["OPEN_METEO_URL"], cache, api_key=cfg["OPEN_METEO_API_KEY"])
    planner = TripPlanner(
        geocoder,
        options,
        weather,
        PlannerConfig(max_speed_mph=cfg["TRUCK_MAX_SPEED_MPH"], tare_lbs=cfg["TRUCK_TARE_WEIGHT_LBS"]),
    )
    return Services(geocoder, planner, HeatmapService(weather, max_cells=cfg["HEATMAP_MAX_CELLS"]))


def get_services() -> Services:
    return _override or _build()


def override(services: Services | None) -> None:
    """Replace the service container (tests only); pass ``None`` to restore."""
    global _override
    _override = services
