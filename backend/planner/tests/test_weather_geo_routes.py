from datetime import UTC, datetime

import pytest

from planner.domain.corridor import build_corridor_grid
from planner.domain.geo import (
    cumulative_miles,
    decode_polyline,
    destination,
    haversine_mi,
    inverse_mercator_y,
    mercator_y,
    simplify,
)
from planner.domain.routes import RouteCandidate, backtrack_fraction, normalise_road_name, overlap, route_labels
from planner.domain.weather import HourlySeries
from planner.services.weather import request_window

T0 = 1_800_000_000 - (1_800_000_000 % 3600)


def series(**overrides) -> HourlySeries:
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


class TestHourlySampling:
    def test_instantaneous_values_interpolate(self):
        s = series().sample(T0 + 1800)
        assert s.wind_mph == pytest.approx(15.0)
        assert s.temp_f == pytest.approx(41.0)

    def test_accumulations_use_the_bucket_ending_after_the_instant(self):
        # At 00:30 the truck is inside the 00:00–01:00 hour, reported at 01:00.
        assert series().sample(T0 + 1800).rain_in_hr == 0.05
        # At 01:20 → bucket stamped 02:00.
        s = series().sample(T0 + 4800)
        assert s.rain_in_hr == 0.40
        assert s.snow_in_hr == 1.5

    def test_exact_hour_reads_the_hour_ahead(self):
        assert series().sample(T0 + 3600).rain_in_hr == 0.40

    def test_outside_range_is_none(self):
        assert series().sample(T0 - 1) is None
        assert series().sample(T0 + 2 * 3600 + 1) is None


def test_request_window_covers_every_timezone_and_aligns_to_blocks():
    now = datetime(2026, 12, 4, 9, 30, tzinfo=UTC)
    lo, hi = request_window(datetime(2026, 12, 4, 10, 15, tzinfo=UTC), datetime(2026, 12, 5, 4, 0, tzinfo=UTC), now)
    assert lo == datetime(2026, 12, 3, 18, 0)  # 10:15 − 12 h → 22:15, floored to 18:00 block
    assert hi == datetime(2026, 12, 5, 18, 0)  # 04:00 + 14 h = 18:00
    assert lo.hour % 6 == 0 and hi.hour % 6 == 0


class TestGeo:
    def test_haversine(self):
        assert haversine_mi((41.8781, -87.6298), (39.7392, -104.9903)) == pytest.approx(920, rel=0.01)

    def test_polyline_roundtrip_known_value(self):
        # Google's documented example.
        assert decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@") == [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]

    def test_destination_and_mercator(self):
        p = destination((40.0, -100.0), 90, 50)
        assert haversine_mi((40.0, -100.0), p) == pytest.approx(50, rel=1e-6)
        assert inverse_mercator_y(mercator_y(47.3)) == pytest.approx(47.3)

    def test_simplify_keeps_forced_vertices(self):
        line = [(40.0, -100.0 + i * 0.001) for i in range(100)]
        kept = simplify(line, 0.01, keep=[50])
        assert kept == [0, 50, 99]


def make_route(points, roads=None) -> RouteCandidate:
    return RouteCandidate(points, [60.0] * (len(points) - 1), "test", road_miles=roads or {})


class TestRouteSimilarity:
    def test_identical_routes_overlap_fully(self):
        a = make_route([(40.0, -100.0 + i * 0.05) for i in range(40)])
        assert overlap(a, a) == 1.0

    def test_parallel_route_far_away_does_not_overlap(self):
        a = make_route([(40.0, -100.0 + i * 0.05) for i in range(40)])
        b = make_route([(40.5, -100.0 + i * 0.05) for i in range(40)])
        assert overlap(b, a) == 0.0

    def test_out_and_back_spur_is_detected(self):
        out = [(40.0, -100.0 + i * 0.05) for i in range(20)]
        spur = out + out[-2::-1] + [(40.0 - i * 0.05, -100.0) for i in range(1, 20)]
        assert backtrack_fraction(make_route(spur)) > 0.2
        assert backtrack_fraction(make_route(out)) == 0.0

    def test_road_names_normalise(self):
        assert normalise_road_name("I 80") == "I-80"
        assert normalise_road_name("I-80 West") == "I-80"
        assert normalise_road_name("US 30;I 80") == "US-30"
        assert normalise_road_name("Main Street") == "Main Street"

    def test_labels_highlight_distinguishing_roads(self):
        a = make_route([(0, 0), (0, 1)], {"I-80": 500, "I-76": 180})
        b = make_route([(0, 0), (0, 1)], {"I-80": 400, "US-34": 150, "I-76": 180})
        labels = route_labels([a, b])
        assert labels == ["via I-80", "via I-80 · US-34"]


def test_corridor_grid_respects_cell_budget_and_covers_route():
    path = [(39.0 + i * 0.02, -104.0 + i * 0.15) for i in range(100)]  # ~800 mi diagonal
    grid = build_corridor_grid([path], max_cells=200)
    assert 0 < len(grid.active) <= 200
    assert grid.west < -104.0 < -89.0 < grid.east
    assert grid.south < 39.0 and grid.north > 41.0
    lengths = cumulative_miles(path)[-1]
    assert grid.buffer_mi == pytest.approx(min(max(0.12 * lengths, 15), 90))
