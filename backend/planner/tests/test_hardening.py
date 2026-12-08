"""Regression tests for the robustness audit: missing data, malformed provider responses,
bounded work on the public endpoints, and thread-confined HTTP sessions."""

import math
import os
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from django.core.cache import cache

from planner.domain.corridor import MAX_GRID_CELLS, build_corridor_grid
from planner.domain.recommendation import RouteRisk, explain, headline, rank, status_of
from planner.domain.risk import RiskLevel, assess, assess_partial
from planner.domain.routes import RouteCandidate, validate_candidate
from planner.domain.timeline import HosPolicy, plan_stops
from planner.domain.weather import HourlySeries
from planner.exceptions import UpstreamError
from planner.services.geocoding import Geocoder
from planner.services.http import SessionPool, provider_text
from planner.services.routing import OsrmProvider, RouteOptionsBuilder, ValhallaProvider, VehicleProfile
from planner.services.weather import OpenMeteoClient, parse_series

from .test_api import FakeGeocoder, FakeProvider, plan_body

T0 = 1_800_000_000 - (1_800_000_000 % 3600)
VEHICLE = VehicleProfile(load_lbs=30_000)


# --- fakes ----------------------------------------------------------------------------------


class FakeResponse:
    def __init__(self, status_code=200, body=None, *, text=None):
        self.status_code = status_code
        self._body = body
        self._text = text

    def json(self):
        if self._text is not None:
            raise ValueError("not JSON")
        return self._body


class FakeSession:
    """Returns queued responses for any GET/POST."""

    def __init__(self, *responses):
        self.responses = list(responses)

    def _next(self, *args, **kwargs):
        return self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]

    get = post = _next


def encode_polyline(points, precision=6):
    factor = 10**precision
    out, prev_lat, prev_lon = [], 0, 0
    for lat, lon in points:
        ilat, ilon = round(lat * factor), round(lon * factor)
        for delta in (ilat - prev_lat, ilon - prev_lon):
            v = ~(delta << 1) if delta < 0 else delta << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


SHAPE = [(40.0, -100.0 + i * 0.01) for i in range(11)]  # ~5 mi due east, 10 segments


def valhalla_trip(maneuvers=None, shape=None):
    shape = SHAPE if shape is None else shape
    if maneuvers is None:
        maneuvers = [
            {"begin_shape_index": 0, "end_shape_index": 6, "time": 180.0, "length": 3.2, "street_names": ["I 80"]},
            {"begin_shape_index": 6, "end_shape_index": 10, "time": 120.0, "length": 2.1},
            {"begin_shape_index": 10, "end_shape_index": 10, "time": 0.0, "length": 0.0},
        ]
    return {"legs": [{"shape": shape if isinstance(shape, str) else encode_polyline(shape), "maneuvers": maneuvers}]}


def valhalla(body, status=200):
    return ValhallaProvider(FakeSession(FakeResponse(status, body)), "https://valhalla.test")


# --- missing forecast values ----------------------------------------------------------------


class TestMissingWeather:
    def series(self, **overrides):
        base = dict(
            start=T0,
            wind=[10.0, 20.0, 30.0],
            gust=[15.0, 25.0, 35.0],
            rain=[0.0, 0.05, 0.40],
            snow=[0.0, 0.0, 1.5],
            temp=[40.0, 42.0, 44.0],
            code=[0, 61, 73],
        )
        base.update(overrides)
        return HourlySeries(**base)

    def test_missing_precipitation_is_not_read_as_zero(self):
        s = self.series(rain=[0.0, None, 0.4]).sample(T0 + 1800)
        assert s.rain_in_hr is None
        assert assess_partial(s.wind_mph, s.rain_in_hr, s.snow_in_hr, 30_000) is None

    def test_missing_gust_is_not_replaced_by_sustained_wind(self):
        s = self.series(gust=[None, None, None]).sample(T0 + 1800)
        assert s.gust_mph is None and s.wind_mph == pytest.approx(15.0)

    def test_hour_with_no_values_at_all_is_no_sample(self):
        nulls = [None, None, None]
        assert self.series(wind=nulls, rain=nulls, snow=nulls).sample(T0 + 1800) is None

    def test_partial_forecast_scores_only_when_no_travel_is_certain(self):
        assert assess_partial(60.0, None, 0.0, 10_000).level == RiskLevel.NO_TRAVEL
        assert assess_partial(10.0, 1.5, None, 10_000).level == RiskLevel.NO_TRAVEL
        assert assess_partial(50.0, None, None, 10_000) is None  # Severe so far, could be worse
        assert assess_partial(None, None, None, 10_000) is None

    def test_complete_forecast_matches_the_strict_classifier(self):
        for args in [(10.0, 0.0, 0.0), (40.0, 0.3, 0.0), (50.0, 0.0, 2.5)]:
            assert assess_partial(*args, 42_000) == assess(*args, 42_000)


class TestUnscoredMilesInRanking:
    @staticmethod
    def route(rid, hours=10, unknown=0.0, **miles):
        r = RouteRisk(rid, hours * 3600)
        for key, value in miles.items():
            r.add(RiskLevel[key.upper()], value)
        if unknown:
            r.add(None, unknown)
        return r

    def test_unscored_route_never_reads_clear(self):
        nothing = self.route("A", unknown=300)
        assert status_of(nothing) == "caution"
        assert "clear conditions" not in headline(nothing, "Route A")
        assert "no usable forecast" in headline(nothing, "Route A")

    def test_unscored_miles_outrank_severe(self):
        gap = self.route("A", low=200, unknown=100)
        severe = self.route("B", low=280, severe=20)
        assert [r.route_id for r in rank([gap, severe])] == ["B", "A"]
        assert "without a usable forecast" in explain(severe, gap, {"A": "Route A", "B": "Route B"})

    def test_observed_no_travel_outranks_unscored_miles(self):
        closed = self.route("A", low=290, no_travel=10)
        gap = self.route("B", low=200, unknown=100)
        assert rank([closed, gap])[0].route_id == "B"


def test_plan_with_missing_forecasts_is_not_clear(client_with_weather):
    class PatchyWeather:
        """Calm everywhere, but no forecast at all for points north of lat 40.2."""

        def hourly(self, points, start, end):
            t0 = int(start.timestamp()) // 3600 * 3600
            n = int((end - start).total_seconds() // 3600) + 3
            calm = HourlySeries(t0, [5.0] * n, [8.0] * n, [0.0] * n, [0.0] * n, [40.0] * n, [0] * n)
            return [None if lat > 40.2 else calm for lat, _ in points]

    client = client_with_weather(PatchyWeather())
    data = client.post("/api/plan/", plan_body(), format="json").json()
    by_id = {r["id"]: r for r in data["routes"]}
    north = next(r for r in data["routes"] if r["risk"]["unknown_mi"] > 0)
    assert north["status"] == "caution"
    assert data["recommendation"]["route_id"] != north["id"]
    assert all(r["status"] == "clear" for rid, r in by_id.items() if rid != north["id"])
    assert any("No usable forecast" in w for w in data["warnings"])


def test_plan_with_no_forecast_anywhere_fails_instead_of_guessing(client_with_weather):
    class NoWeather:
        def hourly(self, points, start, end):
            return [None] * len(points)

    res = client_with_weather(NoWeather()).post("/api/plan/", plan_body(), format="json")
    assert res.status_code == 502
    assert res.json()["error"]["code"] == "upstream_error"


@pytest.fixture
def client_with_weather():
    from rest_framework.test import APIClient

    from planner.services import Services, override
    from planner.services.heatmap import HeatmapService
    from planner.services.planner import PlannerConfig, TripPlanner

    def make(weather):
        cache.clear()
        planner = TripPlanner(
            FakeGeocoder(), RouteOptionsBuilder(FakeProvider(), None, cache), weather, PlannerConfig(advisor_hours=2)
        )
        override(Services(FakeGeocoder(), planner, HeatmapService(weather, max_cells=60)))
        return APIClient()

    yield make
    override(None)


# --- forecast payload validation -----------------------------------------------------------


def forecast(n=3, **hourly_overrides):
    hourly = {
        "time": [T0 + i * 3600 for i in range(n)],
        "wind_speed_10m": [10.0] * n,
        "wind_gusts_10m": [15.0] * n,
        "rain": [0.0] * n,
        "showers": [0.0] * n,
        "snowfall": [0.0] * n,
        "temperature_2m": [-5.0] * n,
        "weather_code": [3] * n,
    }
    hourly.update(hourly_overrides)
    return {"timezone": "America/Denver", "hourly": hourly}


class TestForecastValidation:
    def test_valid_payload_parses(self):
        s = parse_series(forecast())
        assert s.timezone == "America/Denver" and s.temp == [-5.0, -5.0, -5.0] and s.code == [3, 3, 3]

    @pytest.mark.parametrize(
        "overrides",
        [
            {"rain": [0.0, 0.0]},  # wrong length
            {"wind_speed_10m": ["10", 10.0, 10.0]},  # not a number
            {"snowfall": [0.0, -1.0, 0.0]},  # negative precipitation
            {"wind_gusts_10m": [True, 1.0, 1.0]},  # bool is not a number
            {"time": [T0, T0 + 1800, T0 + 3600]},  # not hourly
            {"time": []},
            {"wind_speed_10m": None},
        ],
    )
    def test_malformed_payloads_are_rejected(self, overrides):
        with pytest.raises((ValueError, TypeError)):
            parse_series(forecast(**overrides))

    def test_missing_showers_make_rain_unknown(self):
        assert parse_series(forecast(showers=[0.0, None, 0.0])).rain == [0.0, None, 0.0]

    def test_unrecognised_timezone_falls_back_to_utc(self):
        payload = forecast()
        payload["timezone"] = "<script>"
        assert parse_series(payload).timezone == "UTC"

    def test_non_json_response_is_an_upstream_error(self):
        client = OpenMeteoClient(FakeSession(FakeResponse(text="<html>")), "https://wx.test", cache)
        with pytest.raises(UpstreamError):
            client._fetch([(40.0, -100.0)], datetime(2026, 1, 1), datetime(2026, 1, 2))

    def test_unusable_location_is_left_unscored(self):
        client = OpenMeteoClient(FakeSession(FakeResponse(200, [forecast(), {"hourly": "x"}])), "https://wx", cache)
        out = client._fetch([(40.0, -100.0), (41.0, -100.0)], datetime(2026, 1, 1), datetime(2026, 1, 2))
        assert list(out) == [(40.0, -100.0)]

    def test_provider_error_text_is_sanitised(self):
        body = {"reason": "bad\x00 request\n" + "x" * 500}
        client = OpenMeteoClient(FakeSession(FakeResponse(400, body)), "https://wx.test", cache)
        with pytest.raises(UpstreamError) as err:
            client._fetch([(40.0, -100.0)], datetime(2026, 1, 1), datetime(2026, 1, 2))
        assert "\x00" not in err.value.message and "\n" not in err.value.message
        assert len(err.value.message) < 200


def test_provider_text():
    assert provider_text(None, "fallback") == "fallback"
    assert provider_text({"x": 1}, "fallback") == "fallback"
    assert provider_text("  two\tlines\r\nhere ", "f") == "two lines here"
    assert provider_text("y" * 300, "f").endswith("…")


# --- route validation -----------------------------------------------------------------------


class TestValhallaParsing:
    def test_valid_trip_spreads_maneuver_time_over_the_shape(self):
        [route] = valhalla({"trip": valhalla_trip()}).routes((40, -100), (40, -99.9), VEHICLE)
        assert len(route.coords) == 11
        assert route.duration_s == pytest.approx(300.0)
        assert route.road_miles == {"I-80": pytest.approx(3.2)}

    @pytest.mark.parametrize(
        "spans",
        [
            [(0, 4, 60), (6, 10, 60)],  # gap
            [(0, 6, 60), (4, 10, 60)],  # overlap
            [(0, 6, 60)],  # stops short of the end
            [(0, 99, 60)],  # index out of range
            [(0, 10, "NaN")],
            [(0, 10, -5)],
            [(0, 10, 0)],  # distance in no time
            [(0, 10, 1e9)],  # decades of driving
        ],
    )
    def test_inconsistent_maneuvers_are_rejected(self, spans):
        maneuvers = [{"begin_shape_index": b, "end_shape_index": e, "time": t} for b, e, t in spans]
        with pytest.raises(UpstreamError):
            valhalla({"trip": valhalla_trip(maneuvers)}).routes((40, -100), (40, -99.9), VEHICLE)

    @pytest.mark.parametrize(
        "body",
        [
            {"trip": {"legs": [{"shape": "@@@@@", "maneuvers": []}]}},  # truncated polyline
            {"trip": valhalla_trip(shape=[(95.0, -100.0), (96.0, -100.0)])},  # latitude out of range
            {"trip": {"legs": "nope"}},
            {"trip": None},
            ["not", "an", "object"],
        ],
    )
    def test_malformed_responses_are_upstream_errors(self, body):
        with pytest.raises(UpstreamError):
            valhalla(body).routes((40, -100), (40, -99.9), VEHICLE)

    def test_non_json_body_is_an_upstream_error(self):
        provider = ValhallaProvider(FakeSession(FakeResponse(text="oops")), "https://valhalla.test")
        with pytest.raises(UpstreamError):
            provider.routes((40, -100), (40, -99.9), VEHICLE)

    def test_a_malformed_alternative_is_dropped(self):
        body = {"trip": valhalla_trip(), "alternates": [{"trip": {"legs": [{"shape": "@@"}]}}, {"nope": 1}]}
        routes = valhalla(body).routes((40, -100), (40, -99.9), VEHICLE, alternatives=2)
        assert len(routes) == 1

    def test_rejection_text_is_sanitised(self):
        with pytest.raises(UpstreamError) as err:
            valhalla({"error_code": 999, "error": "boom\n" * 100}, status=400).routes((40, -100), (40, -99), VEHICLE)
        assert "\n" not in err.value.message and len(err.value.message) < 200


class TestOsrmParsing:
    def osrm(self, body, status=200):
        return OsrmProvider(FakeSession(FakeResponse(status, body)), "https://osrm.test")

    def step(self, duration=60.0, geometry=None):
        return {"geometry": geometry or encode_polyline(SHAPE), "duration": duration, "distance": 8000, "name": "I 80"}

    def test_valid_route(self):
        [route] = self.osrm({"code": "Ok", "routes": [{"legs": [{"steps": [self.step()]}]}]}).routes(
            (40, -100), (40, -99.9), VEHICLE
        )
        assert route.duration_s == pytest.approx(60.0)

    @pytest.mark.parametrize("duration", [float("nan"), float("inf"), -1, "soon"])
    def test_bad_durations_are_rejected(self, duration):
        body = {"code": "Ok", "routes": [{"legs": [{"steps": [self.step(duration)]}]}]}
        with pytest.raises(UpstreamError):
            self.osrm(body).routes((40, -100), (40, -99.9), VEHICLE)

    def test_unexpected_json_is_an_upstream_error(self):
        with pytest.raises(UpstreamError):
            self.osrm(["Ok"]).routes((40, -100), (40, -99.9), VEHICLE)


class TestDriveTimeBounds:
    def test_candidate_needing_decades_is_invalid(self):
        with pytest.raises(ValueError):
            validate_candidate(RouteCandidate(SHAPE[:2], [40 * 24 * 3600.0], "x"))

    @pytest.mark.parametrize("total", [math.nan, math.inf, -1.0, 31 * 24 * 3600.0])
    def test_hos_planner_refuses_unbounded_input(self, total):
        with pytest.raises(ValueError):
            plan_stops(total, HosPolicy())

    def test_thirty_day_trip_still_plans(self):
        assert len(plan_stops(30 * 24 * 3600.0, HosPolicy())) > 50


def test_fastest_route_survives_when_filters_reject_every_base_route():
    class SpurProvider(FakeProvider):
        def routes(self, origin, destination, vehicle, *, alternatives=0, via=None):
            # Out and back along the same road: a pure spur, which the backtrack filter rejects.
            out = [(40.0, -100.0 + i * 0.02) for i in range(60)]
            coords = out + out[::-1][1:]
            return [RouteCandidate(coords, [30.0] * (len(coords) - 1), self.name)]

    builder = RouteOptionsBuilder(SpurProvider(), None, cache)
    cache.clear()
    options = builder.build((40.0, -100.0), (40.0, -99.0), VEHICLE)
    assert len(options.routes) >= 1


# --- geocoding ------------------------------------------------------------------------------


class TestGeocoding:
    def geocoder(self, *responses):
        cache.clear()
        return Geocoder(FakeSession(*responses), "https://photon.test", "https://nominatim.test", cache)

    def test_malformed_photon_features_are_skipped(self):
        features = [
            {"properties": {"name": "Good"}, "geometry": {"coordinates": [-100.0, 40.0]}},
            {"properties": {"name": "Off the map"}, "geometry": {"coordinates": [-100.0, 140.0]}},
            {"properties": {"name": "Not numbers"}, "geometry": {"coordinates": ["a", "b"]}},
            {"properties": "nope", "geometry": {"coordinates": [0, 0]}},
            "garbage",
        ]
        places = self.geocoder(FakeResponse(200, {"features": features})).search("good")
        assert [p.label for p in places] == ["Good"]

    def test_non_json_photon_falls_back_to_nominatim(self):
        nominatim = [{"lat": "40.5", "lon": "-100.5", "display_name": "Here, Kansas"}, {"lat": "x"}]
        places = self.geocoder(FakeResponse(text="<html>"), FakeResponse(200, nominatim)).search("here")
        assert [(p.label, p.lat) for p in places] == [("Here", 40.5)]

    def test_unexpected_nominatim_shape_is_an_upstream_error(self):
        with pytest.raises(UpstreamError):
            self.geocoder(FakeResponse(text="<html>"), FakeResponse(200, {"error": "x"})).search("here")


# --- bounded heatmap work ---------------------------------------------------------------------


class TestCorridorBounds:
    def test_far_apart_paths_do_not_explode_the_grid(self):
        paths = [[(-84.0, -179.0), (-84.0, -178.99)], [(84.0, 179.0), (84.0, 179.01)]]
        started = time.perf_counter()
        grid = build_corridor_grid(paths, max_cells=320)
        assert grid.cols * grid.rows <= MAX_GRID_CELLS * 1.05
        assert len(grid.active) <= 320
        assert time.perf_counter() - started < 5

    def test_extremely_long_paths_stay_cheap(self):
        zigzag = [((-80.0 if i % 2 else 80.0), (i % 300) - 150.0) for i in range(800)]
        started = time.perf_counter()
        grid = build_corridor_grid([zigzag] * 3, max_cells=320)
        assert len(grid.active) <= 320
        assert time.perf_counter() - started < 5


def heatmap_body(paths):
    return {
        "paths": paths,
        "start_time": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        "hours": 6,
        "load_weight_lbs": 30_000,
    }


@pytest.mark.parametrize(
    ("paths", "fragment"),
    [
        ([[[51.0, 179.5], [51.2, -179.5]]], "180° meridian"),
        ([[[86.0, 10.0], [86.5, 11.0]]], "85"),
        ([[[0.0, -170.0], [0.0, -10.0], [0.0, 150.0]]], "shorter than"),
    ],
)
def test_heatmap_rejects_paths_the_grid_cannot_represent(client_with_weather, paths, fragment):
    res = client_with_weather(None).post("/api/heatmap/", heatmap_body(paths), format="json")
    assert res.status_code == 400
    assert fragment in res.json()["error"]["message"]


# --- HTTP sessions ----------------------------------------------------------------------------


def test_session_pool_never_shares_a_session_between_concurrent_requests():
    in_use: set[int] = set()
    clashes: list[int] = []
    created: list[object] = []
    lock = threading.Lock()

    class SlowSession:
        def request(self, method, url, **kwargs):
            with lock:
                if id(self) in in_use:
                    clashes.append(id(self))
                in_use.add(id(self))
            time.sleep(0.02)
            with lock:
                in_use.discard(id(self))
            return FakeResponse(200, {})

    def factory():
        s = SlowSession()
        created.append(s)
        return s

    pool = SessionPool(factory)
    threads = [threading.Thread(target=lambda: [pool.get("https://x.test") for _ in range(5)]) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert clashes == []
    assert len(created) <= 8  # sessions are reused, not rebuilt per request


# --- production settings ----------------------------------------------------------------------


@pytest.mark.parametrize("key", ["", "change-me", "short", "django-insecure-" + "k" * 40, "a" * 60])
def test_production_settings_refuse_weak_secret_keys(key):
    env = {**os.environ, "DJANGO_DEBUG": "false", "DJANGO_SECRET_KEY": key}
    backend = Path(__file__).resolve().parents[2]
    res = subprocess.run(
        [sys.executable, "manage.py", "check"], cwd=backend, env=env, capture_output=True, text=True, timeout=60
    )
    assert res.returncode != 0
    assert "DJANGO_SECRET_KEY" in res.stderr
