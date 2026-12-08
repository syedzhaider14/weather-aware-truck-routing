"""Domain errors and their translation into consistent JSON API responses."""

from __future__ import annotations

import logging

from rest_framework import status
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

logger = logging.getLogger(__name__)


class PlannerError(Exception):
    """Base class for errors a user can act on (bad place name, no road connection, …)."""

    status_code = status.HTTP_422_UNPROCESSABLE_ENTITY
    code = "planner_error"

    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message)
        self.message = message
        self.details = details or {}


class PlaceNotFound(PlannerError):
    code = "place_not_found"


class NoRouteFound(PlannerError):
    code = "no_route"


class InvalidTrip(PlannerError):
    code = "invalid_trip"


class UpstreamError(PlannerError):
    """A third-party API (routing, weather, geocoding) failed or timed out."""

    status_code = status.HTTP_502_BAD_GATEWAY
    code = "upstream_error"

    def __init__(self, service: str, message: str, *, details: dict | None = None):
        super().__init__(message, details={"service": service, **(details or {})})
        self.service = service


class UpstreamRateLimited(UpstreamError):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    code = "upstream_rate_limited"


class ProviderLimitExceeded(UpstreamError):
    """The request is beyond what this provider instance accepts (e.g. a distance cap)."""

    code = "provider_limit"


def _first_message(detail) -> str:
    if isinstance(detail, dict):
        for key, value in detail.items():
            msg = _first_message(value)
            return msg if key == "non_field_errors" else f"{key}: {msg}"
    if isinstance(detail, list) and detail:
        return _first_message(detail[0])
    return str(detail)


def api_exception_handler(exc, context):
    """Render every error as ``{"error": {"code", "message", "details"}}``."""
    if isinstance(exc, PlannerError):
        if isinstance(exc, UpstreamError):
            logger.warning("Upstream failure (%s): %s", exc.service, exc.message)
        return Response(
            {"error": {"code": exc.code, "message": exc.message, "details": exc.details}},
            status=exc.status_code,
        )

    response = drf_exception_handler(exc, context)
    if response is None:
        logger.exception("Unhandled error in %s", context.get("view"))
        return Response(
            {"error": {"code": "server_error", "message": "Unexpected server error.", "details": {}}},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    if isinstance(exc, ValidationError):
        body = {"code": "invalid_request", "message": _first_message(exc.detail), "details": {"fields": exc.detail}}
    elif isinstance(exc, APIException):
        body = {"code": exc.default_code, "message": _first_message(exc.detail), "details": {}}
    else:  # pragma: no cover - DRF only handles APIException subclasses and Http404/PermissionDenied
        body = {"code": "error", "message": str(exc), "details": {}}
    response.data = {"error": body}
    return response
