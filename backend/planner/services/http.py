"""HTTP plumbing shared by the provider clients: sessions, JSON decoding and error text."""

from __future__ import annotations

import queue
import re
from collections.abc import Callable
from typing import Any

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from ..exceptions import UpstreamError


def build_session(user_agent: str, *, pool_size: int = 4) -> requests.Session:
    session = requests.Session()
    retry = Retry(
        total=2,
        connect=2,
        read=1,
        backoff_factor=0.6,
        status_forcelist=(502, 503, 504),
        allowed_methods=frozenset({"GET", "POST"}),
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=8, pool_maxsize=pool_size)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    session.headers.update({"User-Agent": user_agent, "Accept": "application/json"})
    return session


class SessionPool:
    """Hands each request a ``requests.Session`` that no other thread is using.

    ``requests`` does not promise that one session is safe to share between threads, and
    geocoding, routing and weather all fan out over worker threads. Each call borrows an
    idle session (or builds one) and returns it afterwards, so a session is only ever used
    by one thread at a time while its connections stay open for the next request.
    """

    def __init__(self, factory: Callable[[], requests.Session]):
        self._factory = factory
        self._idle: queue.LifoQueue[requests.Session] = queue.LifoQueue()

    def request(self, method: str, url: str, **kwargs: Any) -> requests.Response:
        try:
            session = self._idle.get_nowait()
        except queue.Empty:
            session = self._factory()
        try:
            # Not streamed, so the body is read and the connection released before returning.
            return session.request(method, url, **kwargs)
        finally:
            self._idle.put(session)

    def get(self, url: str, **kwargs: Any) -> requests.Response:
        return self.request("GET", url, **kwargs)

    def post(self, url: str, **kwargs: Any) -> requests.Response:
        return self.request("POST", url, **kwargs)


# What the provider clients accept: a plain session (tests, scripts) or the shared pool.
HttpClient = requests.Session | SessionPool

_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def provider_text(value: object, fallback: str, *, limit: int = 160) -> str:
    """A provider's error text made safe to show: plain, single-line and short."""
    if not isinstance(value, str):
        return fallback
    text = " ".join(_CONTROL.sub(" ", value).split())
    if not text:
        return fallback
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def json_body(resp: requests.Response, service: str, expect: type | tuple[type, ...] = dict) -> Any:
    """Decoded JSON of the expected top-level type, or an :class:`UpstreamError`."""
    try:
        data = resp.json()
    except ValueError as exc:
        raise UpstreamError(service, "The service returned a response that is not valid JSON.") from exc
    if not isinstance(data, expect):
        raise UpstreamError(service, "The service returned an unexpected response.")
    return data
