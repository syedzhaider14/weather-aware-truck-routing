"""Place search via Photon (OSM, autocomplete-friendly) with a Nominatim fallback."""

from __future__ import annotations

import hashlib
import logging
import math
from dataclasses import asdict, dataclass

import requests
from django.core.cache import BaseCache

from ..domain.geo import LatLon
from ..exceptions import PlaceNotFound, UpstreamError, UpstreamRateLimited
from .http import HttpClient, json_body

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Place:
    label: str
    lat: float
    lon: float
    detail: str = ""
    kind: str = ""
    country_code: str = ""

    @property
    def point(self) -> LatLon:
        return (self.lat, self.lon)

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class PlaceQuery:
    """What the user typed, plus coordinates when they picked a suggestion."""

    label: str
    lat: float | None = None
    lon: float | None = None


def _coordinate(lat: object, lon: object) -> LatLon | None:
    """``(lat, lon)`` if both parse as finite, in-range degrees."""
    try:
        la, lo = float(lat), float(lon)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(la) and math.isfinite(lo) and -90 <= la <= 90 and -180 <= lo <= 180):
        return None
    return la, lo


def _text(value: object) -> str:
    return value.strip()[:200] if isinstance(value, str) else ""


def _photon_place(feature: object) -> Place | None:
    if not isinstance(feature, dict):
        return None
    props = feature.get("properties")
    geometry = feature.get("geometry")
    if not isinstance(props, dict) or not isinstance(geometry, dict):
        return None
    coords = geometry.get("coordinates")
    point = _coordinate(coords[1], coords[0]) if isinstance(coords, list) and len(coords) >= 2 else None
    if point is None:
        return None
    p = {k: _text(props.get(k)) for k in ("name", "housenumber", "street", "city", "county", "state", "country")}
    street = " ".join(v for v in (p["housenumber"], p["street"]) if v)
    name = p["name"] or street or p["city"] or p["state"]
    if not name:
        return None
    locality = p["city"] or p["county"]
    parts = [v for v in (locality, p["state"], p["country"]) if v and v != name]
    return Place(
        label=name,
        lat=point[0],
        lon=point[1],
        detail=", ".join(dict.fromkeys(parts)),
        kind=_text(props.get("osm_value")) or _text(props.get("type")),
        country_code=_text(props.get("countrycode")).upper(),
    )


def _nominatim_place(item: object) -> Place | None:
    if not isinstance(item, dict):
        return None
    point = _coordinate(item.get("lat"), item.get("lon"))
    if point is None:
        return None
    display = _text(item.get("display_name"))
    head, _, tail = display.partition(", ")
    label = _text(item.get("name")) or head
    if not label:
        return None
    address = item.get("address")
    country = _text(address.get("country_code")) if isinstance(address, dict) else ""
    return Place(
        label=label,
        lat=point[0],
        lon=point[1],
        detail=tail,
        kind=_text(item.get("type")),
        country_code=country.upper(),
    )


class Geocoder:
    CACHE_TTL_S = 24 * 3600

    def __init__(self, session: HttpClient, photon_url: str, nominatim_url: str, cache: BaseCache, timeout: float = 8):
        self.session = session
        self.photon_url = photon_url.rstrip("/")
        self.nominatim_url = nominatim_url.rstrip("/")
        self.cache = cache
        self.timeout = timeout

    def search(self, query: str, *, limit: int = 6, bias: LatLon | None = None) -> list[Place]:
        query = " ".join(query.split())
        if len(query) < 2:
            return []
        bias_key = f"{bias[0]:.1f},{bias[1]:.1f}" if bias else "-"
        key = "geo:v1:" + hashlib.sha1(f"{query.lower()}|{limit}|{bias_key}".encode()).hexdigest()
        cached = self.cache.get(key)
        if cached is not None:
            return [Place(**p) for p in cached]
        try:
            places = self._photon(query, limit, bias)
        except UpstreamError as exc:
            logger.info("Photon failed (%s); falling back to Nominatim", exc.message)
            places = self._nominatim(query, limit)
        self.cache.set(key, [p.as_dict() for p in places], self.CACHE_TTL_S)
        return places

    def resolve(self, q: PlaceQuery) -> Place:
        if q.lat is not None and q.lon is not None:
            return Place(label=q.label or f"{q.lat:.4f}, {q.lon:.4f}", lat=q.lat, lon=q.lon)
        results = self.search(q.label, limit=1)
        if not results:
            raise PlaceNotFound(f"Couldn't find a location matching “{q.label}”.", details={"query": q.label})
        return results[0]

    def _get(self, service: str, url: str, params: dict) -> requests.Response:
        try:
            resp = self.session.get(url, params=params, timeout=self.timeout)
        except requests.RequestException as exc:
            raise UpstreamError(service, f"{service} is unreachable.") from exc
        if resp.status_code == 429:
            raise UpstreamRateLimited(service, "Geocoding rate limit reached — please retry in a moment.")
        if resp.status_code >= 400:
            raise UpstreamError(service, f"{service} returned HTTP {resp.status_code}.")
        return resp

    def _photon(self, query: str, limit: int, bias: LatLon | None) -> list[Place]:
        params: dict = {"q": query, "limit": limit, "lang": "en"}
        if bias:
            params.update(lat=round(bias[0], 3), lon=round(bias[1], 3))
        resp = self._get("photon", f"{self.photon_url}/api/", params)
        features = json_body(resp, "photon").get("features")
        places = [p for f in (features if isinstance(features, list) else []) if (p := _photon_place(f))]
        seen: set[tuple[str, str]] = set()
        unique = []
        for p in places:
            if (k := (p.label, p.detail)) not in seen:
                seen.add(k)
                unique.append(p)
        return unique

    def _nominatim(self, query: str, limit: int) -> list[Place]:
        params = {"q": query, "format": "jsonv2", "limit": limit, "addressdetails": 1}
        resp = self._get("nominatim", f"{self.nominatim_url}/search", params)
        return [p for item in json_body(resp, "nominatim", list) if (p := _nominatim_place(item))]
