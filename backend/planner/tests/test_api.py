"""End-to-end API tests with deterministic in-memory providers (no network)."""

from datetime import UTC, datetime, timedelta
from typing import ClassVar

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from planner.domain.routes import RouteCandidate
from planner.domain.weather import HourlySeries
from planner.exceptions import NoRouteFound
from planner.services import Services, override
from planner.services.geocoding import Place
from planner.services.heatmap import HeatmapService
from planner.services.planner import PlannerConfig, TripPlanner
from planner.services.routing import RouteOptionsBuilder

ORIGIN = (40.0, -100.0)
DEST = (40.0, -96.0)  # ~210 mi due east


class FakeGeocoder:
    places: ClassVar[dict[str, Place]] = {"alpha": Place("Alpha", *ORIGIN), "omega": Place("Omega", *DEST)}

    def search(self, q, *, limit=6, bias=None):
        return [p for k, p in self.places.items() if k.startswith(q.lower())][:limit]

    def resolve(self, q):
        if q.lat is not None:
            return Place(q.label, q.lat, q.lon)
        found = self.search(q.label, limit=1)
        if not found:
            from planner.exceptions import PlaceNotFound

            raise PlaceNotFound(f"Couldn't find {q.label}")
        return found[0]


def arc(lat_bulge: float, n: int = 60) -> list[tuple[float, float]]:
    """Origin → destination, bowing north/south by ``lat_bulge`` degrees mid-way."""
    pts = []
    for i in range(n + 1):
        t = i / n
        pts.append((ORIGIN[0] + lat_bulge * 4 * t * (1 - t), ORIGIN[1] + (DEST[1] - ORIGIN[1]) * t))
    return pts


class FakeProvider:
    """Three clearly distinct routes: straight (fastest), a northern and a southern arc."""

    name = "fake"
    truck_aware = True

    def accepts(self, points):
        return True

    def routes(self, origin, destination, vehicle, *, alternatives=0, via=None):
        if destination == origin:
            raise NoRouteFound("same place")
        out = []
        for kind, bulge in (("primary", 0.0), ("alternate", 0.8), ("alternate", -0.8)):
            coords = arc(bulge)
            out.append(RouteCandidate(coords, [60.0] * (len(coords) - 1), self.name, kind, {"I-1": 100.0}))
        return out[: alternatives + 1]


class FakeWeather:
    """A gale sits on the straight route: anything within 0.15° of lat 40.0 east of -99°."""

    def hourly(self, points, start, end):
        t0 = int(start.timestamp()) // 3600 * 3600
        hours = int((end - start).total_seconds() // 3600) + 3
        out = []
        for lat, lon in points:
            windy = abs(lat - 40.0) < 0.15 and lon > -99.0
            wind = 50.0 if windy else 10.0
            out.append(
                HourlySeries(
                    start=t0,
                    wind=[wind] * hours,
                    gust=[wind + 10] * hours,
                    rain=[0.0] * hours,
                    snow=[0.0] * hours,
                    temp=[35.0] * hours,
                    code=[0] * hours,
                    timezone="America/Chicago",
                )
            )
        return out


@pytest.fixture
def client():
    cache.clear()
    weather = FakeWeather()
    planner = TripPlanner(
        FakeGeocoder(),
        RouteOptionsBuilder(FakeProvider(), None, cache),
        weather,
        PlannerConfig(advisor_hours=3),
    )
    override(Services(FakeGeocoder(), planner, HeatmapService(weather, max_cells=60)))
    yield APIClient()
    override(None)


def plan_body(**overrides):
    body = {
        "origin": {"label": "Alpha"},
        "destination": {"label": "Omega"},
        "departure_time": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        "load_weight_lbs": 35_000,
        "checkpoint_interval_miles": 10,
    }
    body.update(overrides)
    return body


def test_plan_recommends_route_avoiding_no_travel_wind(client):
    res = client.post("/api/plan/", plan_body(), format="json")
    assert res.status_code == 200, res.content
    data = res.json()
    assert [r["id"] for r in data["routes"]] == ["A", "B", "C"]
    straight = data["routes"][0]
    # 50 mph with a 35,000 lb load → No Travel on the straight (fastest) route.
    assert straight["risk"]["miles_by_level"]["no_travel"] > 0
    assert data["recommendation"]["route_id"] != "A"
    assert data["recommendation"]["ranking"][-1] == "A"
    assert any("No Travel" in reason for reason in data["recommendation"]["reasons"])

    cp = straight["checkpoints"][-1]
    assert cp["risk"]["load_rule"] == "Wind 45–54 mph with load >30,000 lb → No Travel"
    assert cp["timezone"] == "America/Chicago"
    assert sum(c["coverage_mi"] for c in straight["checkpoints"]) == pytest.approx(straight["distance_mi"], abs=0.2)
    assert len(data["departure_advisor"]["slots"]) == 4


def test_light_load_downgrades_the_same_wind_to_severe(client):
    data = client.post("/api/plan/", plan_body(load_weight_lbs=20_000), format="json").json()
    straight = data["routes"][0]["risk"]["miles_by_level"]
    assert straight["no_travel"] == 0 and straight["severe"] > 0


def test_checkpoint_interval_controls_sampling(client):
    ten = client.post("/api/plan/", plan_body(checkpoint_interval_miles=10), format="json").json()
    fifty = client.post("/api/plan/", plan_body(checkpoint_interval_miles=50), format="json").json()
    assert len(ten["routes"][0]["checkpoints"]) > 3 * len(fifty["routes"][0]["checkpoints"]) - 3


@pytest.mark.parametrize(
    ("override_fields", "fragment"),
    [
        ({"checkpoint_interval_miles": 15}, "checkpoint_interval_miles"),
        ({"load_weight_lbs": -5}, "load_weight_lbs"),
        ({"departure_time": "2020-01-01T00:00:00Z"}, "past"),
        ({"departure_time": "2030-01-01T00:00:00Z"}, "next 7 days"),
        ({"departure_time": (datetime.now() + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%S")}, "UTC offset"),
    ],
)
def test_validation_errors_use_a_consistent_shape(client, override_fields, fragment):
    res = client.post("/api/plan/", plan_body(**override_fields), format="json")
    assert res.status_code == 400
    err = res.json()["error"]
    assert err["code"] == "invalid_request"
    assert fragment in err["message"] or fragment in str(err["details"])


def test_unknown_place_is_422(client):
    res = client.post("/api/plan/", plan_body(origin={"label": "Nowhere"}), format="json")
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "place_not_found"


def test_same_origin_and_destination_rejected(client):
    res = client.post("/api/plan/", plan_body(destination={"label": "Alpha"}), format="json")
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "invalid_trip"


def test_heatmap_grid_is_consistent(client):
    body = {
        "paths": [[list(p) for p in arc(0.0)], [list(p) for p in arc(0.8)]],
        "start_time": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        "hours": 6,
        "load_weight_lbs": 35_000,
    }
    res = client.post("/api/heatmap/", body, format="json")
    assert res.status_code == 200, res.content
    data = res.json()
    n = len(data["active"])
    assert 0 < n <= 60
    assert all(len(values) == n * 7 for values in data["fields"].values())
    assert set(data["fields"]["risk"]) <= {0, 4}  # calm or gale (No Travel at 35k lb)


def test_config_exposes_rules(client):
    data = client.get("/api/config/").json()
    assert data["risk"]["scales"]["wind"]["bounds"] == [25.0, 35.0, 45.0, 55.0]
    assert len(data["risk"]["load_rules"]) == 3
    assert data["checkpoint_intervals_miles"] == [10, 25, 50]


def test_geocode(client):
    assert client.get("/api/geocode/", {"q": "alp"}).json()["results"][0]["label"] == "Alpha"
