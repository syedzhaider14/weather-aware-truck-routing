"""HTTP endpoints. Views only validate input and delegate to the service layer."""

from __future__ import annotations

from django.conf import settings
from django.http import FileResponse, HttpResponse
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from .domain.checkpoints import ALLOWED_INTERVALS_MI
from .domain.risk import rules_payload
from .serializers import GeocodeQuerySerializer, HeatmapRequestSerializer, PlanRequestSerializer
from .services import get_services


class HealthView(APIView):
    throttle_classes = ()

    @extend_schema(summary="Liveness probe", responses={200: OpenApiResponse(description="OK")})
    def get(self, request: Request) -> Response:
        return Response({"status": "ok"})


class ConfigView(APIView):
    throttle_classes = ()

    @extend_schema(summary="Risk thresholds, load rules and limits used by the UI", responses=OpenApiTypes.OBJECT)
    def get(self, request: Request) -> Response:
        cfg = settings.PLANNER
        return Response(
            {
                "risk": rules_payload(),
                "checkpoint_intervals_miles": list(ALLOWED_INTERVALS_MI),
                "max_departure_days_ahead": cfg["MAX_DEPARTURE_DAYS_AHEAD"],
                "heatmap_hours": 48,
                "truck": {
                    "max_speed_mph": cfg["TRUCK_MAX_SPEED_MPH"],
                    "tare_weight_lbs": cfg["TRUCK_TARE_WEIGHT_LBS"],
                },
                "routing_provider": cfg["ROUTING_PROVIDER"],
            }
        )


class GeocodeView(APIView):
    throttle_scope = "geocode"

    @extend_schema(summary="Place autocomplete", parameters=[GeocodeQuerySerializer], responses=OpenApiTypes.OBJECT)
    def get(self, request: Request) -> Response:
        params = GeocodeQuerySerializer(data=request.query_params)
        params.is_valid(raise_exception=True)
        d = params.validated_data
        bias = (d["lat"], d["lon"]) if "lat" in d and "lon" in d else None
        places = get_services().geocoder.search(d["q"], limit=d["limit"], bias=bias)
        return Response({"results": [p.as_dict() for p in places]})


class PlanView(APIView):
    throttle_scope = "plan"

    @extend_schema(
        summary="Plan a trip: 3 route options with weather checkpoints, risk and a recommendation",
        request=PlanRequestSerializer,
        responses=OpenApiTypes.OBJECT,
    )
    def post(self, request: Request) -> Response:
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(get_services().planner.plan(serializer.to_request()))


class HeatmapView(APIView):
    throttle_scope = "heatmap"

    @extend_schema(
        summary="Hourly weather grid along the trip corridor (0–48 h)",
        request=HeatmapRequestSerializer,
        responses=OpenApiTypes.OBJECT,
    )
    def post(self, request: Request) -> Response:
        serializer = HeatmapRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data
        data = get_services().heatmap.build(
            d["paths"],
            d["start_time"],
            hours=d["hours"],
            load_lbs=d["load_weight_lbs"],
            wind_basis=d["wind_basis"],
        )
        return Response(data)


def spa_index(request):
    """Serve the built React app; in development the Vite dev server is used instead."""
    index = settings.FRONTEND_DIST / "index.html"
    if index.exists():
        response = FileResponse(index.open("rb"), content_type="text/html")
        response["Cache-Control"] = "no-cache"
        return response
    return HttpResponse(
        "Frontend not built. Run `npm run build` in /frontend, or use the Vite dev server on :5173.",
        content_type="text/plain",
        status=503,
    )
