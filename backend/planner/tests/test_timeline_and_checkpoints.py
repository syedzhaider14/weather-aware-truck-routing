import pytest

from planner.domain.checkpoints import build_checkpoints, checkpoint_miles
from planner.domain.geo import cumulative_miles
from planner.domain.timeline import HosPolicy, RouteProfile, TruckTimeline, cap_segment_times, plan_stops

H = 3600.0


class TestHoursOfService:
    def test_short_trip_has_no_stops(self):
        assert plan_stops(7.9 * H, HosPolicy()) == []

    def test_break_after_8_hours_then_rest_after_11(self):
        stops = plan_stops(20 * H, HosPolicy())
        assert [(s.kind, s.drive_s / H) for s in stops] == [("break", 8), ("rest", 11), ("break", 19)]
        # Wall-clock start of each stop includes the stops before it.
        assert [s.elapsed_s / H for s in stops] == [8, 11.5, 29.5]

    def test_no_stop_exactly_at_arrival(self):
        assert plan_stops(8 * H, HosPolicy()) == []

    def test_disabled(self):
        assert plan_stops(30 * H, HosPolicy(enabled=False)) == []

    def test_elapsed_and_drive_are_inverse(self):
        tl = TruckTimeline.build(20 * H, HosPolicy())
        assert tl.total_elapsed_s == pytest.approx((20 + 0.5 + 10 + 0.5) * H)
        assert tl.elapsed_at(8 * H) == 8 * H  # arriving at the break location
        assert tl.elapsed_at(9 * H) == 9.5 * H
        assert tl.drive_at(8.25 * H) == 8 * H  # parked during the break
        assert tl.drive_at(15 * H) == 11 * H  # parked during the 10 h rest
        for drive in (1 * H, 9 * H, 12 * H, 19.9 * H):
            assert tl.drive_at(tl.elapsed_at(drive)) == pytest.approx(drive)


def test_speed_cap_only_slows_fast_segments():
    capped = cap_segment_times([65.0, 10.0], [1800.0, 1800.0], max_speed_mph=65)
    assert capped == [3600.0, 1800.0]


class TestCheckpoints:
    def test_interval_marks_include_both_ends(self):
        assert checkpoint_miles(60, 25) == [0, 25, 50, 60]
        assert checkpoint_miles(50, 25) == [0, 25, 50]
        assert checkpoint_miles(5, 10) == [0, 5]

    def test_drops_a_redundant_mark_just_before_arrival(self):
        assert checkpoint_miles(50.5, 25) == [0, 25, 50.5]

    def test_coverage_partitions_the_route(self):
        coords = [(40.0, -100.0 + i * 0.1) for i in range(40)]
        cum = cumulative_miles(coords)
        drive = [m / 60 * H for m in cum]  # 60 mph
        profile = RouteProfile(coords, cum, drive)
        cps = build_checkpoints(profile, TruckTimeline.build(profile.drive_s, HosPolicy()), 25)
        assert sum(cp.coverage_mi for cp in cps) == pytest.approx(profile.distance_mi)
        assert cps[0].cover_from_mi == 0 and cps[-1].cover_to_mi == pytest.approx(profile.distance_mi)
        assert cps[1].elapsed_s == pytest.approx(25 * 60)  # 25 mi at 60 mph, in seconds
