# Weather-Aware Truck Routing

Plan a truck trip and pick the safest of three routes. The app forecasts the weather **where the truck will be, at the time it will be there**, scores each route against wind, rain and snow thresholds (with stricter wind rules for heavy loads), and recommends the route with the least severe exposure, using travel time as the tie-breaker.

**Live app:** _add the deployed URL here_ · **API docs:** `/api/docs/` · **Walkthrough video:** _add the Loom link here_

Stack: Django 5 + Django REST Framework, React 19 + TypeScript, MapLibre GL, Open-Meteo, Valhalla / OSRM.

---

## What it does

1. **Input:** origin and destination (autocomplete, or coordinates), departure date/time, load weight, checkpoint spacing (10 / 25 / 50 mi), plus optional hours-of-service stops and a gust-based wind setting.
2. **Three routes:** truck-aware routing (weight, height, width and length) through Valhalla. When it returns fewer than three distinct options, the app asks for detours through via-points off to each side of the fastest route, and keeps only those that are distinct, not much slower, and do not double back.
3. **Truck timeline:** speeds are capped at 65 mph. Optional FMCSA hours-of-service stops are added: a 30-minute break after 8 h of driving and a 10-hour rest after 11 h. This yields an ETA at every mile.
4. **Checkpoints:** points at mile 0, then every N miles, plus the destination. Each checkpoint covers half the distance to each neighbour, so the risk miles add up to the route length.
5. **Weather at ETA:** hourly Open-Meteo forecasts. Wind, gusts and temperature are interpolated to the exact ETA; rain and snowfall use the hourly total for the hour that contains the ETA (an hourly total equals a rate in in/hr).
6. **Risk and recommendation:** each checkpoint is classified (below) and the routes are ranked. A plain-language explanation says why the recommended route won.
7. **Map:** all routes, with the selected route coloured by risk. Checkpoints show linked hover between the map, chart and table. HOS stops, live truck markers and route summaries are drawn on the map, and a **0–48 h corridor heatmap** (risk, wind, rain, snow) has a time slider and play button.
8. **Departure window:** re-scores departures over the next 24 hours from the forecasts already fetched, and offers a later start if it is safer.
9. **Light and dark mode:** follows the OS setting by default and remembers a manual choice. Each mode has its own basemap, chart colours and heatmap ramp; status colours keep the same hues, with darker text steps in light mode.

## Risk rules

| Level     | Wind (mph) | Rain (in/hr) | Snow (in/hr) |
|-----------|-----------:|-------------:|-------------:|
| Low       | < 25       | < 0.10       | < 0.5        |
| Moderate  | 25–34      | 0.10–0.25    | 0.5–1.0      |
| High      | 35–44      | 0.25–0.50    | 1.0–2.0      |
| Severe    | 45–54      | 0.50–1.00    | 2.0–3.0      |
| No Travel | ≥ 55       | > 1.00       | > 3.0        |

**Load rules (applied to wind):** ≥ 55 mph is No Travel for any load. 45–54 mph with a load over 30,000 lb is No Travel. 35–44 mph with a load over 40,000 lb is Severe.

A checkpoint's level is the **worst** of wind (after load rules), rain and snow. The UI lists every factor and any load rule that fired.

**Recommendation order** (as specified, with two stricter tiers added first):

1. fewest No Travel miles → 2. fewest miles without a usable forecast → 3. fewest Severe miles → 4. fewest High miles → 5. lowest average risk (distance-weighted over the scored miles, Low = 0 … No Travel = 4) → 6. shortest total trip time.

## Decisions and assumptions

| Topic | Decision |
|---|---|
| Band edges | Bands include their lower bound: 25.0 mph is Moderate and 0.10 in/hr is Moderate. The specification's "> 1.00 / > 3.0" for No Travel makes 1.00 in/hr rain and 3.0 in/hr snow **Severe**. Integer wind ranges (25–34) are treated as continuous (34.6 mph is Moderate). |
| No Travel | Ranked above Severe. A route that crosses any No Travel mile never beats one that doesn't. |
| Missing forecasts | A value the forecast doesn't have is never read as zero (calm). A checkpoint with a gap is scored only if the values it has already reach No Travel; otherwise it counts as *unscored* ("No forecast"). A route with unscored miles is never called clear, and ranks behind one whose miles were all checked unless that one crosses No Travel. If no checkpoint on any route can be scored, the plan fails with a clear error instead of recommending blind. |
| Ranking precision | Miles are compared to 0.1 mi and average risk to 0.01, so tiny differences in sampling do not override travel time. |
| Wind basis | Sustained 10 m wind by default, as in the specification. Gusts can be chosen under *Truck & risk options*. |
| Truck model | Gross weight = 35,000 lb tare + load. Valhalla truck costing uses 13.5 ft height, 8.5 ft width and 71 ft length. Speeds are capped at 65 mph. |
| Time | Departure is entered in the browser's zone and sent as an absolute instant. Every ETA is shown in the checkpoint's own time zone. |
| Forecast horizon | Departure can be up to 7 days ahead. Checkpoints past the forecast horizon count as unscored miles (see *Missing forecasts*). |
| Routing fallback | The public Valhalla server limits route length (about 1,500 km). For longer trips, or if Valhalla is down, **all three** options come from OSRM (car profile with the truck's speed cap), so travel times stay comparable. The UI shows a banner when this happens. |
| Provider data | Routing, weather and geocoding responses are checked before use: JSON shape, in-range coordinates, finite non-negative times and distances, maneuvers that cover the route with no gaps or overlaps, and at most 30 days of driving. A bad main route is an upstream error (the router fallback then applies); a bad alternative or forecast location is dropped. Provider error text is shortened and stripped before it reaches the UI. |
| Heatmap | A grid of at most 320 cells in Web Mercator, masked to a corridor around the routes. The work is bounded before anything is allocated: at most 12,000 grid cells in the bounding box and 3,000 route samples, whatever the input. Paths must stay within ±85° latitude, under 8,000 mi, and not cross the 180° meridian. The server sends hourly values as compact integers. Risk cells use the same backend classifier and load rules as the route scoring. The browser upsamples the grid with a Catmull-Rom filter and redraws a MapLibre canvas source only when the hour or the variable changes. |

## Architecture

```
frontend/ (React + Vite)                      backend/ (Django + DRF)
┌──────────────────────────────┐   /api   ┌───────────────────────────────────────────┐
│ PlannerForm → store (zustand)│ ───────▶ │ views → serializers (validation)          │
│ ResultsPanel · RiskProfile   │          │ services/planner.py   orchestration       │
│ MapView (MapLibre)           │          │ services/routing/     Valhalla, OSRM,     │
│  ├ route / risk / checkpoint │          │                       option builder      │
│  ├ heatmap canvas source     │          │ services/weather.py   Open-Meteo client   │
│  └ truck markers, slider     │          │ services/geocoding.py Photon → Nominatim  │
└──────────────────────────────┘          │ services/heatmap.py   corridor grid       │
                                          │ domain/  pure logic: risk, timeline,      │
                                          │   checkpoints, recommendation, geo, grid  │
                                          └───────────────────────────────────────────┘
```

- **Domain and services:** all scoring logic is in `backend/planner/domain/`. It is pure Python with no I/O, and is unit-tested directly. `services/` handles HTTP, caching and orchestration. Dependencies are wired once in `services/__init__.py`, and tests replace them with fakes.
- **Performance:** geocoding runs in parallel. Forecast requests are snapped to 0.02° cells, de-duplicated, batched 50 locations per call over 6 workers, and limited to the hours the trip needs. Routes are cached for 6 h, forecasts for 30 min and geocodes for 24 h (in-memory, or Redis if `REDIS_URL` is set). Throttling uses DRF scoped rates.
- **Errors:** every failure returns `{"error": {"code", "message", "details"}}` with a meaningful status: 400 validation, 422 no route or place not found, 502/503 upstream failure.
- **Serving:** in production Django serves the built SPA through WhiteNoise (hashed assets are cached as immutable), so the app and API share one origin and need no CORS.

## API

| Method | Path | Purpose |
|---|---|---|
| GET  | `/api/health/` | Liveness |
| GET  | `/api/config/` | Thresholds, load rules, intervals, limits (the UI reads its legend from here) |
| GET  | `/api/geocode/?q=…` | Place suggestions |
| POST | `/api/plan/` | Routes, checkpoints, risk, recommendation, departure window |
| POST | `/api/heatmap/` | Hourly corridor grid for 0–48 h |

```jsonc
// POST /api/plan/
{
  "origin": { "label": "Denver, CO", "lat": 39.7392, "lon": -104.9903 },   // lat/lon optional
  "destination": { "label": "Salt Lake City, UT" },
  "departure_time": "2026-12-05T08:00:00-07:00",                          // must include an offset
  "load_weight_lbs": 38000,
  "checkpoint_interval_miles": 25,                                         // 10 | 25 | 50
  "hos_enabled": true,
  "wind_basis": "sustained"                                                // or "gust"
}
```

The full schema is in Swagger UI at `/api/docs/`.

## Run locally

Requirements: Python 3.12+ and Node 22+ (CI uses Node 24).

```bash
# API: http://127.0.0.1:8000
cd backend
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                                   # DJANGO_DEBUG=true for local work
python manage.py runserver

# Web app: http://localhost:5173 (proxies /api to :8000)
cd frontend
npm install
npm run dev
```

No API keys are needed: Open-Meteo, Valhalla, OSRM, Photon and Nominatim are public services. All settings are environment variables, documented in `backend/.env.example`.

### Tests and checks

```bash
cd backend  && pytest -q && ruff check . && ruff format --check .
cd frontend && npm test && npm run lint && npm run build
```

- **Backend:** 158 tests. They cover every threshold boundary and load rule, the ranking order and explanations, HOS timeline maths, checkpoint coverage, forecast interpolation, polyline and corridor geometry, and API validation and error paths. The planner runs end to end against fake routing and weather providers. Regression tests cover missing forecast values, malformed provider responses, drive-time bounds, bounded heatmap work, thread-confined HTTP sessions and weak production keys.
- **Frontend:** 40 tests. They cover band classification (it must agree with the backend), track interpolation and truck state, heatmap decoding and lookup, shareable-link round-trips and formatting.

GitHub Actions runs both suites, the linters, Django's deployment checks and a production build on every push (`.github/workflows/ci.yml`).

Python dependencies are pinned: `backend/requirements.in` lists the direct dependencies, and `backend/requirements.txt` pins the full set that Docker, CI and Render install.

## Deploy

The repo ships a multi-stage `Dockerfile`. It builds the React app, then runs Django under gunicorn (gthread) and serves both the API and the SPA from one container.

**Render (Blueprint):** push to GitHub, then in Render choose *New → Blueprint* and select the repo. `render.yaml` creates the web service, generates `DJANGO_SECRET_KEY` and sets the health check. Render's hostname is added to `ALLOWED_HOSTS` automatically.

**Any container host:**

```bash
docker build -t truck-routing .
docker run -p 8000:8000 -e DJANGO_ALLOWED_HOSTS=localhost   -e DJANGO_SECRET_KEY="$(python -c 'import secrets; print(secrets.token_urlsafe(50))')"   -e DJANGO_SECURE_SSL_REDIRECT=false truck-routing     # plain HTTP for local testing only
```

**Production defaults** (with `DJANGO_DEBUG` off): the app refuses to start with a missing, short or placeholder secret key; HTTP redirects to HTTPS (the health check is exempt); HSTS is on for a year; pages send `X-Frame-Options: DENY`. TLS is expected to end at the platform's proxy, which must set `X-Forwarded-Proto`. Without `REDIS_URL`, gunicorn runs one process with 8 threads, because the cache and the API rate limits live in process memory and would otherwise be split between workers. Browser source maps are off unless built with `VITE_SOURCEMAP=true`.

The API is public and stateless by design (no accounts or stored data); scoped rate limits on planning, heatmaps and geocoding protect the upstream services.

## Project layout

```
backend/
  config/                 settings (env-driven), urls, wsgi
  planner/domain/         risk.py · timeline.py · checkpoints.py · recommendation.py · weather.py · corridor.py · routes.py · geo.py
  planner/services/       planner.py · heatmap.py · weather.py · geocoding.py · routing/{valhalla,osrm,options}.py
  planner/tests/          pytest suite
frontend/src/
  api/                    typed client and payload types
  state/store.ts          app state (zustand), plan and heatmap loading
  lib/                    risk bands, heatmap decode/render, timeline, geo, formatting, share links
  components/planner/     form, place autocomplete, load-weight control
  components/results/     recommendation, route cards, risk profile chart, checkpoint table, departure window
  components/map/         MapLibre map, layers, heatmap layer, markers, time slider, legend
```

## Limitations

- These are public, rate-limited services: a cold plan takes a few seconds and depends on their uptime. Heavy use needs self-hosted Valhalla and Open-Meteo's commercial API (`OPEN_METEO_API_KEY`).
- Weather risk comes only from forecast wind, rain and snow, as specified. Road closures, ice and visibility are not modelled.
- HOS stops are placed by drive time, not at real truck stops.
