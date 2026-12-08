"""The assessment's threshold table and load rules, including every band boundary."""

import pytest

from planner.domain.risk import RAIN, SNOW, WIND, RiskLevel, assess, assess_wind

L, M, H, S, NT = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


@pytest.mark.parametrize(
    ("mph", "level"),
    [(0, L), (24.9, L), (25, M), (34, M), (34.9, M), (35, H), (44.9, H), (45, S), (54.9, S), (55, NT), (80, NT)],
)
def test_wind_bands(mph, level):
    assert WIND.level(mph) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [
        (0, L),
        (0.099, L),
        (0.10, M),
        (0.249, M),
        (0.25, H),
        (0.499, H),
        (0.50, S),
        (1.00, S),  # "0.50–1.00" is Severe, inclusive of 1.00
        (1.001, NT),  # ">1.00" is No Travel
    ],
)
def test_rain_bands(inches, level):
    assert RAIN.level(inches) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [(0, L), (0.49, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.01, NT)],
)
def test_snow_bands(inches, level):
    assert SNOW.level(inches) == level


class TestLoadRules:
    def test_55_mph_is_no_travel_for_any_load(self):
        assert assess_wind(55, 0).level == NT
        assert assess_wind(60, 1_000).level == NT

    @pytest.mark.parametrize(("load", "level"), [(30_000, S), (30_001, NT), (45_000, NT)])
    def test_45_to_54_mph_over_30k_is_no_travel(self, load, level):
        assert assess_wind(45, load).level == level
        assert assess_wind(54.9, load).level == level

    @pytest.mark.parametrize(("load", "level"), [(40_000, H), (40_001, S)])
    def test_35_to_44_mph_over_40k_is_severe(self, load, level):
        assert assess_wind(35, load).level == level
        assert assess_wind(44.9, load).level == level

    def test_rule_does_not_apply_outside_its_wind_window(self):
        assert assess_wind(34.9, 80_000).level == M
        assert assess_wind(25, 80_000).level == M

    def test_escalation_is_reported(self):
        wind = assess_wind(40, 42_000)
        assert wind.base_level == H
        assert wind.level == S
        assert wind.rule == "Wind 35–44 mph with load >40,000 lb → Severe"

    def test_no_rule_reported_without_escalation(self):
        assert assess_wind(40, 10_000).rule is None


class TestCombinedAssessment:
    def test_worst_factor_wins(self):
        a = assess(wind_mph=10, rain_in_hr=0.3, snow_in_hr=0.6, load_lbs=0)
        assert a.level == H
        assert [f.factor for f in a.drivers] == ["rain"]

    def test_ties_report_every_driver(self):
        a = assess(wind_mph=30, rain_in_hr=0.2, snow_in_hr=0, load_lbs=0)
        assert a.level == M
        assert {f.factor for f in a.drivers} == {"wind", "rain"}

    def test_load_rule_can_dominate_precipitation(self):
        a = assess(wind_mph=46, rain_in_hr=0.3, snow_in_hr=0, load_lbs=35_000)
        assert a.level == NT
        assert a.load_rule == "Wind 45–54 mph with load >30,000 lb → No Travel"

    def test_calm_weather_has_no_drivers(self):
        a = assess(5, 0, 0, 80_000)
        assert a.level == L
        assert a.drivers == ()
