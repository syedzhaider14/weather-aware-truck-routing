from planner.domain.recommendation import RouteRisk, explain, headline, rank, status_of
from planner.domain.risk import RiskLevel


def route(rid: str, hours: float, **miles: float) -> RouteRisk:
    r = RouteRisk(rid, hours * 3600)
    for key, value in miles.items():
        r.add(RiskLevel[key.upper()], value)
    return r


NAMES = {"A": "Route A", "B": "Route B", "C": "Route C"}


def test_fewest_severe_miles_wins_over_speed():
    fast_but_severe = route("A", 10, low=500, severe=10)
    slow_but_safe = route("B", 14, low=500, high=200)
    assert [r.route_id for r in rank([fast_but_severe, slow_but_safe])] == ["B", "A"]


def test_high_miles_break_severe_ties():
    a = route("A", 10, low=400, high=50)
    b = route("B", 12, low=400, high=20, moderate=30)
    assert rank([a, b])[0].route_id == "B"


def test_average_risk_breaks_severe_and_high_ties():
    a = route("A", 10, low=100, moderate=100)  # avg 0.5
    b = route("B", 12, low=180, moderate=20)  # avg 0.1
    assert rank([a, b])[0].route_id == "B"


def test_travel_time_is_the_final_tiebreaker():
    a = route("A", 12, low=300)
    b = route("B", 10, low=300)
    assert rank([a, b])[0].route_id == "B"


def test_no_travel_outranks_everything():
    a = route("A", 10, low=500, no_travel=1)
    b = route("B", 20, low=100, severe=400)
    assert rank([a, b])[0].route_id == "B"


def test_average_risk_is_distance_weighted():
    r = route("A", 1, low=75, severe=25)
    assert r.avg_risk == 0.75


def test_unknown_miles_are_excluded_from_average():
    r = route("A", 1, high=10)
    r.add(None, 90)
    assert r.avg_risk == 2.0
    assert r.unknown_mi == 90


def test_floating_noise_does_not_decide():
    a = route("A", 10, low=100, high=20.00001)
    b = route("B", 11, low=100, high=20.0)
    assert rank([a, b])[0].route_id == "A"  # equal High miles at 0.1 mi → faster wins


def test_statuses():
    assert status_of(route("A", 1, low=10)) == "clear"
    assert status_of(route("A", 1, low=10, moderate=1)) == "caution"
    assert status_of(route("A", 1, high=1)) == "caution"
    assert status_of(route("A", 1, severe=1)) == "danger"
    assert status_of(route("A", 1, no_travel=1)) == "no_travel"


def test_explanations_name_the_deciding_criterion():
    w = route("A", 10, low=500)
    assert "Severe" in explain(w, route("B", 9, low=480, severe=20), NAMES)
    assert "High" in explain(w, route("B", 9, low=480, high=20), NAMES)
    assert "average risk" in explain(w, route("B", 9, low=480, moderate=20), NAMES)
    assert "faster" in explain(w, route("B", 12, low=500), NAMES)


def test_headline_warns_when_no_safe_route():
    assert "No safe route" in headline(route("A", 1, no_travel=5), "Route A")
    assert "clear conditions" in headline(route("A", 1, low=5), "Route A")
