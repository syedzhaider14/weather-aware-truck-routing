"""Request validation. Responses are plain dicts built by the services."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from itertools import pairwise
from typing import ClassVar

from django.conf import settings
from django.utils.dateparse import parse_datetime
from rest_framework import serializers

from .domain.checkpoints import ALLOWED_INTERVALS_MI
from .domain.geo import cumulative_miles
from .services.geocoding import PlaceQuery
from .services.planner import TripRequest

MAX_LOAD_LBS = 120_000
DEPARTURE_GRACE = timedelta(hours=6)
MAX_MAP_LAT = 85.0  # Web-Mercator rows are clamped here (geo.mercator_y and the browser's lib/geo.ts)
MAX_HEATMAP_PATH_MI = 8_000  # far beyond any road trip the planner returns


class PlaceSerializer(serializers.Serializer):
    label = serializers.CharField(max_length=200, allow_blank=True, default="")
    lat = serializers.FloatField(min_value=-90, max_value=90, required=False, allow_null=True)
    lon = serializers.FloatField(min_value=-180, max_value=180, required=False, allow_null=True)

    def validate(self, attrs):
        has_lat, has_lon = attrs.get("lat") is not None, attrs.get("lon") is not None
        if has_lat != has_lon:
            raise serializers.ValidationError("Provide both lat and lon, or neither.")
        if not has_lat and len(attrs.get("label", "").strip()) < 2:
            raise serializers.ValidationError("Enter a place name or pick a suggestion.")
        return attrs

    def to_query(self, data: dict) -> PlaceQuery:
        return PlaceQuery(data.get("label", "").strip(), data.get("lat"), data.get("lon"))


class AwareDateTimeField(serializers.DateTimeField):
    """ISO-8601 datetime that must carry a UTC offset.

    DRF would otherwise silently read a naive value as UTC, shifting a driver's local
    departure time by several hours."""

    default_error_messages: ClassVar[dict[str, str]] = {
        **serializers.DateTimeField.default_error_messages,
        "naive": "Include a UTC offset, e.g. 2026-12-05T08:00:00-06:00.",
    }

    def to_internal_value(self, value):
        if isinstance(value, str) and (parsed := parse_datetime(value)) and parsed.tzinfo is None:
            self.fail("naive")
        return super().to_internal_value(value)


def _validate_departure(value: datetime) -> datetime:
    now = datetime.now(UTC)
    max_days = settings.PLANNER["MAX_DEPARTURE_DAYS_AHEAD"]
    if value < now - DEPARTURE_GRACE:
        raise serializers.ValidationError("Departure time is in the past.")
    if value > now + timedelta(days=max_days):
        raise serializers.ValidationError(f"Departure must be within the next {max_days} days (forecast horizon).")
    return value.astimezone(UTC)


class PlanRequestSerializer(serializers.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure_time = AwareDateTimeField()
    load_weight_lbs = serializers.FloatField(min_value=0, max_value=MAX_LOAD_LBS)
    checkpoint_interval_miles = serializers.ChoiceField(choices=ALLOWED_INTERVALS_MI, default=25)
    hos_enabled = serializers.BooleanField(default=True)
    wind_basis = serializers.ChoiceField(choices=("sustained", "gust"), default="sustained")

    def validate_departure_time(self, value: datetime) -> datetime:
        return _validate_departure(value)

    def to_request(self) -> TripRequest:
        d = self.validated_data
        place = PlaceSerializer()
        return TripRequest(
            origin=place.to_query(d["origin"]),
            destination=place.to_query(d["destination"]),
            departure=d["departure_time"],
            load_lbs=float(d["load_weight_lbs"]),
            interval_mi=int(d["checkpoint_interval_miles"]),
            hos=d["hos_enabled"],
            wind_basis=d["wind_basis"],
        )


class HeatmapRequestSerializer(serializers.Serializer):
    paths = serializers.ListField(
        child=serializers.ListField(
            child=serializers.ListField(child=serializers.FloatField(), min_length=2, max_length=2),
            min_length=2,
            max_length=800,
        ),
        min_length=1,
        max_length=3,
        help_text="Route polylines as [[lat, lon], …]; up to 3 routes of 800 points.",
    )
    start_time = AwareDateTimeField()
    hours = serializers.IntegerField(min_value=1, max_value=48, default=48)
    load_weight_lbs = serializers.FloatField(min_value=0, max_value=MAX_LOAD_LBS)
    wind_basis = serializers.ChoiceField(choices=("sustained", "gust"), default="sustained")

    def validate_start_time(self, value: datetime) -> datetime:
        return _validate_departure(value)

    def validate_paths(self, paths):
        out = []
        for path in paths:
            points = [(lat, lon) for lat, lon in path]
            for lat, lon in points:
                if not (-MAX_MAP_LAT <= lat <= MAX_MAP_LAT and -180 <= lon <= 180):
                    raise serializers.ValidationError(
                        f"Coordinates must be within ±{MAX_MAP_LAT:g}° latitude (the map's limit) and ±180° longitude."
                    )
            if any(abs(b[1] - a[1]) > 180 for a, b in pairwise(points)):
                raise serializers.ValidationError("Paths that cross the 180° meridian are not supported.")
            if cumulative_miles(points)[-1] > MAX_HEATMAP_PATH_MI:
                raise serializers.ValidationError(f"Each path must be shorter than {MAX_HEATMAP_PATH_MI:,} miles.")
            out.append(points)
        return out


class GeocodeQuerySerializer(serializers.Serializer):
    q = serializers.CharField(max_length=200)
    limit = serializers.IntegerField(min_value=1, max_value=10, default=6)
    lat = serializers.FloatField(min_value=-90, max_value=90, required=False)
    lon = serializers.FloatField(min_value=-180, max_value=180, required=False)
