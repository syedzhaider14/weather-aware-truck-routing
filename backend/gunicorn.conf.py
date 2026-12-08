"""Gunicorn settings. Planning waits on external routing/weather APIs, so the work is I/O-bound:
threads do the waiting, and the timeout is long enough for a cold forecast fetch."""

import os

# Without Redis, the forecast/route cache and the API rate limits live in process memory.
# A second process would keep its own copies (doubling every limit), so default to one
# process with more threads unless a shared cache is configured.
_shared_cache = bool(os.environ.get("REDIS_URL"))
workers = int(os.environ.get("WEB_CONCURRENCY", "2" if _shared_cache else "1"))
threads = int(os.environ.get("GUNICORN_THREADS", "4" if _shared_cache else "8"))
worker_class = "gthread"
timeout = int(os.environ.get("GUNICORN_TIMEOUT", "120"))
graceful_timeout = 30
keepalive = 5
accesslog = "-"
errorlog = "-"
loglevel = os.environ.get("LOG_LEVEL", "info").lower()
