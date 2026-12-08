"""Trip planning pipeline.

places ─► 3 route options ─► truck timeline (speed cap + HOS) ─► checkpoints every N mi
       ─► forecast at each checkpoint's ETA ─► risk per checkpoint ─► risk miles per route
       ─► ranking + explanation ─► departure-window advisor
"""

from __future__ import annotations

import logging
import time
import uuid
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from ..domain.checkpoints import Checkpoint, build_checkpoints
from ..domain.geo import LatLon, bounds, haversine_mi, point_at, simplify
from ..domain.recommendation import RouteRisk, explain, headline, rank, sort_key, status_of
from ..domain.risk import RiskAssessment, RiskLevel, assess_partial
from ..domain.routes import RouteCandidate, route_labels
from ..domain.timeline import MAX_DRIVE_S, HosPolicy, RouteProfile, TruckTimeline, cap_segment_times
from ..domain.weather import HourlySeries, WeatherSample
from ..exceptions import InvalidTrip, UpstreamError
from .geocoding import Geocoder, PlaceQuery
from .routing import RouteOptionsBuilder, VehicleProfile
from .weather import OpenMeteoClient

logger = logging.getLogger(__name__)
WindBasis = Literal["sustained", "gust"]
HOUR_S = 3600


@dataclass(frozen=True)
class TripRequest:
    origin: PlaceQuery
    destination: PlaceQuery
    departure: datetime  # timezone-aware
    load_lbs: float
    interval_mi: int
    hos: bool = True
    wind_basis: WindBasis = "sustained"


@dataclass(frozen=True)
class PlannerConfig:
    max_speed_mph: float = 65.0
    tare_lbs: float = 35_000.0
    advisor_hours: int = 24
    display_tolerance_mi: float = 0.015


@dataclass
class PlannedRoute:
    id: str
    candidate: RouteCandidate
    profile: RouteProfile
    timeline: TruckTimeline
    checkpoints: list[Checkpoint]
    label: str = ""
    weather_idx: list[int] = field(default_factory=list)


@dataclass(frozen=True)
class CheckpointResult:
    checkpoint: Checkpoint
    sample: WeatherSample | None
    assessment: RiskAssessment | None
    timezone: str


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _r(x: float | None, nd: int) -> float | None:
    return None if x is None else round(x, nd)


def _peak(values: Iterable[float | None], nd: int, fn: Callable = max) -> float | None:
    """Rounded max (or min) of the values that exist; ``None`` when there are none."""
    return _r(fn((v for v in values if v is not None), default=None), nd)


class TripPlanner:
    def __init__(
        self,
        geocoder: Geocoder,
        options: RouteOptionsBuilder,
        weather: OpenMeteoClient,
        config: PlannerConfig | None = None,
    ):
        self.geocoder = geocoder
        self.options = options
        self.weather = weather
        self.config = config or PlannerConfig()

    # -- pipeline ----------------------------------------------------------------------------

    def plan(self, req: TripRequest) -> dict:
        t0 = time.perf_counter()
        with ThreadPoolExecutor(max_workers=2) as pool:
            origin, destination = pool.map(self.geocoder.resolve, (req.origin, req.destination))
        if haversine_mi(origin.point, destination.point) < 0.5:
            raise InvalidTrip("Origin and destination are the same place — pick two different locations.")

        vehicle = VehicleProfile(load_lbs=req.load_lbs, tare_lbs=self.config.tare_lbs)
        t1 = time.perf_counter()
        options = self.options.build(origin.point, destination.point, vehicle)
        t2 = time.perf_counter()
        policy = HosPolicy(enabled=req.hos)
        candidates = sorted(options.routes, key=lambda c: self._capped_profile(c).drive_s)
        routes = [self._prepare(chr(ord("A") + i), c, policy, req.interval_mi) for i, c in enumerate(candidates)]
        for r, label in zip(routes, route_labels(candidates), strict=True):
            r.label = label

        points: list[LatLon] = []
        for r in routes:
            r.weather_idx = list(range(len(points), len(points) + len(r.checkpoints)))
            points.extend(cp.point for cp in r.checkpoints)
        longest_s = max(r.timeline.total_elapsed_s for r in routes)
        window_end = req.departure + timedelta(seconds=longest_s + (self.config.advisor_hours + 2) * HOUR_S)
        series = self.weather.hourly(points, req.departure - timedelta(hours=1), window_end)
        t3 = time.perf_counter()

        dep_ts = req.departure.timestamp()
        evaluated = {r.id: self._evaluate(r, series, dep_ts, req) for r in routes}
        if all(risk.known_mi <= 0 for risk, _ in evaluated.values()):
            # Nothing was scored: a recommendation would rest on no data at all.
            raise UpstreamError("open-meteo", "No usable forecast is available for this trip — please retry shortly.")
        ranked = rank([risk for risk, _ in evaluated.values()])
        winner = ranked[0]
        names = {r.id: f"Route {r.id}" for r in routes}
        position = {risk.route_id: i + 1 for i, risk in enumerate(ranked)}

        warnings = list(options.warnings)
        unknown = max(risk.unknown_mi for risk, _ in evaluated.values())
        if unknown > 0:
            warnings.append(
                f"No usable forecast covers up to {unknown:,.0f} mi of a route. Those miles are shown as "
                "'No forecast', never counted as clear, and a route with fewer of them is preferred."
            )

        all_coords = [pt for r in routes for pt in r.profile.coords]
        payload = {
            "id": uuid.uuid4().hex[:12],
            "generated_at": iso(datetime.now(UTC).timestamp()),
            "request": {
                "origin": origin.as_dict(),
                "destination": destination.as_dict(),
                "departure_time": iso(dep_ts),
                "load_weight_lbs": req.load_lbs,
                "checkpoint_interval_miles": req.interval_mi,
                "hos_enabled": req.hos,
                "wind_basis": req.wind_basis,
            },
            "provider": {"name": options.provider, "truck_aware": options.truck_aware},
            "assumptions": {
                "truck_max_speed_mph": self.config.max_speed_mph,
                "tare_weight_lbs": self.config.tare_lbs,
                "gross_weight_lbs": vehicle.gross_lbs,
                "hos": policy.enabled,
            },
            "bounds": list(bounds(all_coords)),
            "routes": [
                self._route_payload(
                    r,
                    *evaluated[r.id],
                    dep_ts=dep_ts,
                    rank=position[r.id],
                    recommended=r.id == winner.route_id,
                    comparison=None if r.id == winner.route_id else explain(winner, evaluated[r.id][0], names),
                )
                for r in routes
            ],
            "recommendation": {
                "route_id": winner.route_id,
                "status": status_of(winner),
                "headline": headline(winner, names[winner.route_id]),
                "reasons": [explain(winner, other, names) for other in ranked[1:]],
                "ranking": [risk.route_id for risk in ranked],
            },
            "departure_advisor": self._departure_advisor(routes, series, req),
            "warnings": warnings,
        }
        t4 = time.perf_counter()
        payload["timings_ms"] = {
            "geocoding": round((t1 - t0) * 1000),
            "routing": round((t2 - t1) * 1000),
            "weather": round((t3 - t2) * 1000),
            "analysis": round((t4 - t3) * 1000),
        }
        logger.info("Planned %s → %s: %s", origin.label, destination.label, payload["timings_ms"])
        return payload

    # -- steps -------------------------------------------------------------------------------

    def _capped_profile(self, cand: RouteCandidate) -> RouteProfile:
        seg_miles = [cand.cum_miles[i + 1] - cand.cum_miles[i] for i in range(len(cand.coords) - 1)]
        seconds = cap_segment_times(seg_miles, cand.seg_seconds, self.config.max_speed_mph)
        cum = [0.0]
        for s in seconds:
            cum.append(cum[-1] + s)
        return RouteProfile(cand.coords, cand.cum_miles, cum)

    def _prepare(self, route_id: str, cand: RouteCandidate, policy: HosPolicy, interval: int) -> PlannedRoute:
        profile = self._capped_profile(cand)
        if profile.drive_s > MAX_DRIVE_S:
            raise InvalidTrip("This trip needs more than 30 days of driving, beyond what the planner supports.")
        timeline = TruckTimeline.build(profile.drive_s, policy)
        return PlannedRoute(route_id, cand, profile, timeline, build_checkpoints(profile, timeline, interval))

    def _evaluate(
        self,
        route: PlannedRoute,
        series: list[HourlySeries | None],
        dep_ts: float,
        req: TripRequest,
        *,
        detail: bool = True,
    ) -> tuple[RouteRisk, list[CheckpointResult]]:
        risk = RouteRisk(route.id, route.timeline.total_elapsed_s)
        results: list[CheckpointResult] = []
        for cp in route.checkpoints:
            s = series[route.weather_idx[cp.index]]
            sample = s.sample(dep_ts + cp.elapsed_s) if s else None
            assessment = None
            if sample:
                wind = sample.gust_mph if req.wind_basis == "gust" else sample.wind_mph
                assessment = assess_partial(wind, sample.rain_in_hr, sample.snow_in_hr, req.load_lbs)
            risk.add(assessment.level if assessment else None, cp.coverage_mi)
            if detail:
                results.append(CheckpointResult(cp, sample, assessment, s.timezone if s else "UTC"))
        return risk, results

    def _departure_advisor(
        self, routes: list[PlannedRoute], series: list[HourlySeries | None], req: TripRequest
    ) -> dict:
        """Re-score every route for departures 0…N hours later, using forecasts already fetched."""
        slots = []
        base_ts = req.departure.timestamp()
        for h in range(self.config.advisor_hours + 1):
            dep_ts = base_ts + h * HOUR_S
            best = rank([self._evaluate(r, series, dep_ts, req, detail=False)[0] for r in routes])[0]
            slots.append(
                {
                    "offset_h": h,
                    "departure_time": iso(dep_ts),
                    "route_id": best.route_id,
                    "status": status_of(best),
                    "max_level": best.max_level.value,
                    "no_travel_mi": round(best.miles(RiskLevel.NO_TRAVEL), 1),
                    "severe_mi": round(best.miles(RiskLevel.SEVERE), 1),
                    "high_mi": round(best.miles(RiskLevel.HIGH), 1),
                    "moderate_mi": round(best.miles(RiskLevel.MODERATE), 1),
                    "avg_risk": round(best.avg_risk, 3),
                    "unknown_mi": round(best.unknown_mi, 1),
                    "trip_time_s": round(best.trip_time_s),
                    "_key": sort_key(best)[:-1],  # risk only: a later slot is never "better" for being faster
                }
            )
        eligible = [s for s in slots if s["unknown_mi"] == 0] or slots
        best_slot = min(eligible, key=lambda s: (*s["_key"], s["offset_h"]))
        improves = best_slot["_key"] < slots[0]["_key"]
        for s in slots:
            del s["_key"]
        return {"best_offset_h": best_slot["offset_h"], "improves_on_now": improves, "slots": slots}

    # -- payload -----------------------------------------------------------------------------

    def _display_track(self, r: PlannedRoute) -> tuple[list[LatLon], list[float], list[float]]:
        """Simplified geometry with per-vertex mile and elapsed time; HOS stops become a
        pair of co-located vertices (arrive, depart) so the UI can animate the truck pausing."""
        p, tl = r.profile, r.timeline
        stops = [(p.mile_at_drive(s.drive_s), s) for s in tl.stops]
        coords: list[LatLon] = []
        miles: list[float] = []
        elapsed: list[float] = []
        forced: list[int] = []
        si = 0
        for i, pt in enumerate(p.coords):
            while si < len(stops) and stops[si][0] < p.cum_miles[i]:
                mile, stop = stops[si]
                here = point_at(p.coords, p.cum_miles, mile)
                for t in (stop.elapsed_s, stop.elapsed_s + stop.duration_s):
                    forced.append(len(coords))
                    coords.append(here)
                    miles.append(mile)
                    elapsed.append(t)
                si += 1
            coords.append(pt)
            miles.append(p.cum_miles[i])
            elapsed.append(tl.elapsed_at(p.cum_drive_s[i]))
        keep = simplify(coords, self.config.display_tolerance_mi, forced)
        return [coords[i] for i in keep], [miles[i] for i in keep], [elapsed[i] for i in keep]

    @staticmethod
    def _slice(coords: list[LatLon], miles: list[float], a: float, b: float) -> list[list[float]]:
        start = point_at(coords, miles, a)
        end = point_at(coords, miles, b)
        inner = coords[bisect_right(miles, a) : bisect_left(miles, b)]
        return [[round(lon, 5), round(lat, 5)] for lat, lon in (start, *inner, end)]

    def _route_payload(
        self,
        r: PlannedRoute,
        risk: RouteRisk,
        results: list[CheckpointResult],
        *,
        dep_ts: float,
        rank: int,
        recommended: bool,
        comparison: str | None,
    ) -> dict:
        coords, miles, elapsed = self._display_track(r)

        segments: list[dict] = []
        for res in results:
            level = res.assessment.level.value if res.assessment else -1
            lo, hi = res.checkpoint.cover_from_mi, res.checkpoint.cover_to_mi
            if hi - lo <= 0:
                continue
            if segments and segments[-1]["level"] == level:
                segments[-1]["to_mi"] = hi
            else:
                segments.append({"level": level, "from_mi": lo, "to_mi": hi})
        for seg in segments:
            seg["coordinates"] = self._slice(coords, miles, seg["from_mi"], seg["to_mi"])
            seg["from_mi"], seg["to_mi"] = round(seg["from_mi"], 2), round(seg["to_mi"], 2)

        samples = [res.sample for res in results if res.sample]

        p = r.profile
        return {
            "id": r.id,
            "name": f"Route {r.id}",
            "label": r.label or ("Fastest route" if r.id == "A" else "Alternative route"),
            "kind": r.candidate.kind,
            "rank": rank,
            "recommended": recommended,
            "status": status_of(risk),
            "comparison": comparison,
            "distance_mi": round(p.distance_mi, 1),
            "drive_time_s": round(p.drive_s),
            "trip_time_s": round(r.timeline.total_elapsed_s),
            "departure_time": iso(dep_ts),
            "arrival_time": iso(dep_ts + r.timeline.total_elapsed_s),
            "risk": {
                "miles_by_level": {lvl.key: round(risk.miles(lvl), 1) for lvl in RiskLevel},
                "unknown_mi": round(risk.unknown_mi, 1),
                "avg_risk": round(risk.avg_risk, 3),
                "max_level": risk.max_level.value,
            },
            "weather": {
                "max_wind_mph": _peak((s.wind_mph for s in samples), 1),
                "max_gust_mph": _peak((s.gust_mph for s in samples), 1),
                "max_rain_in_hr": _peak((s.rain_in_hr for s in samples), 3),
                "max_snow_in_hr": _peak((s.snow_in_hr for s in samples), 3),
                "min_temp_f": _peak((s.temp_f for s in samples), 1, min),
                "max_temp_f": _peak((s.temp_f for s in samples), 1),
            },
            "geometry": [[round(lon, 5), round(lat, 5)] for lat, lon in coords],
            "track": {"mile": [round(m, 2) for m in miles], "elapsed_s": [round(e) for e in elapsed]},
            "risk_segments": segments,
            "checkpoints": [self._checkpoint_payload(res, dep_ts) for res in results],
            "stops": [
                {
                    "kind": s.kind,
                    "mile": round(p.mile_at_drive(s.drive_s), 1),
                    "lat": round((pt := point_at(p.coords, p.cum_miles, p.mile_at_drive(s.drive_s)))[0], 5),
                    "lon": round(pt[1], 5),
                    "start_time": iso(dep_ts + s.elapsed_s),
                    "duration_s": round(s.duration_s),
                }
                for s in r.timeline.stops
            ],
        }

    @staticmethod
    def _checkpoint_payload(res: CheckpointResult, dep_ts: float) -> dict:
        cp, s, a = res.checkpoint, res.sample, res.assessment
        return {
            "index": cp.index,
            "mile": round(cp.mile, 1),
            "lat": round(cp.point[0], 5),
            "lon": round(cp.point[1], 5),
            "eta": iso(dep_ts + cp.elapsed_s),
            "elapsed_s": round(cp.elapsed_s),
            "timezone": res.timezone,
            "coverage_mi": round(cp.coverage_mi, 2),
            "weather": None
            if s is None
            else {
                "wind_mph": _r(s.wind_mph, 1),
                "gust_mph": _r(s.gust_mph, 1),
                "rain_in_hr": _r(s.rain_in_hr, 3),
                "snow_in_hr": _r(s.snow_in_hr, 3),
                "temp_f": _r(s.temp_f, 1),
                "weather_code": s.weather_code,
            },
            "risk": None
            if a is None
            else {
                "level": a.level.value,
                "drivers": [f.factor for f in a.drivers],
                "load_rule": a.load_rule,
                "factors": {
                    f.factor: {"value": round(f.value, 3), "level": f.level.value, "base_level": f.base_level.value}
                    for f in a.factors
                },
            },
        }
