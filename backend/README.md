# SafePath backend

FastAPI comfort router, data pipeline and feedback API. Python 3.11+, managed with
[uv](https://docs.astral.sh/uv/).

```bash
cd backend
uv sync --extra pipeline        # API + pipeline dependencies (OSMnx, GeoPandas)
uv run python -m pipeline.fetch # download raw data for Waterloo Region (Overpass can be busy; fetch retries alternate providers)
uv run python -m pipeline.build # build data/processed/feature_store.{npz,json.gz}
uv run uvicorn safepath.api:app --reload   # http://localhost:8000/docs
uv run pytest                   # unit + API tests, and the latency test once data is built
```

## Layout

| path | what |
|------|------|
| `safepath/scoring.py` | per-factor penalties `p_i(e,t)` and `cost = length × (1 + Σ w·p) × m` |
| `safepath/router.py` | per-request conditions (night, open businesses, bar hours), Dijkstra (SciPy `csgraph`) for fastest/balanced/comfort, route metrics, one-line reason |
| `safepath/opening_hours.py` | OSM `opening_hours` → 672 × 15-min weekly slots |
| `safepath/store.py` | loads the feature store (file or Supabase) into numpy arrays + a CSR walk graph |
| `safepath/ask.py` | spoken SafePath controls: Gemini fills a fixed trip/preferences/panel schema, checked here; per-device and daily caps |
| `safepath/feedback.py` | route ratings, segment reports, study responses (Supabase or local JSONL); shared-report aggregation |
| `safepath/api.py` | HTTP API — contract in [`../docs/API.md`](../docs/API.md) |
| `safepath/config.py` | factors, default weights and every threshold the user study will tune |
| `pipeline/fetch.py` | OSM walk network (OSMnx), POIs/lamps/named roads (Overpass), Kitchener streetlights (ArcGIS), city boundary |
| `pipeline/build.py` | spatial matching → per-segment feature store |
| `pipeline/load_postgis.py` | load the feature store into Supabase |
| `pipeline/audit.py` | OSM `lit` / `opening_hours` coverage report; `checklist` writes the survey checklist |
| `pipeline/study_report.py` | agreement and cost of comfort from study responses |
| `data/study_area.geojson` | service area: Kitchener + Waterloo + Cambridge city limits (OSM) |
| `data/study_area_mvp_draft.geojson` | the smaller draft MVP study area (UW → downtown Kitchener), kept for the user study |
| `data/study_trips.json` | draft night-time trips for the user study |
| `data/survey/` | field-survey CSV template and rubric |

## How a segment is scored

- **Lighting** (night only, i.e. after civil dusk): each light pole lights a 25 m radius; a
  segment's penalty is the share of it outside every pole's radius. Poles come from City of
  Kitchener open data, OSM `highway=street_lamp` and the field survey. Streets with no mapped
  poles get no lighting bonus, so the fastest route stays the normal choice there; nothing is
  labelled "dark".
- **Open businesses**: OSM shops/food/etc. within 30 m whose hours say open at departure;
  0 at ≥ 2 per 100 m. Businesses without parseable hours never count as open.
- **Police / hospital**: 0 within 250 m, 1 beyond 1 km. Off by default.
- **Late-night bar areas**: bars/nightclubs within 50 m during 21:00–03:00 (Thu–Sat nights
  count fully, other nights half).
- **Shared reports** (bonus factor, weight 0.5): only after ≥ 3 independent sessions, 30-day
  half-life, never shown individually.

Fastest = all weights 0; balanced = user weights × 0.4; comfort = user weights.

**Buildings at night** (all three routes): an indoor corridor (OSM `highway=corridor`, about 7 km)
counts as locked if it's dark when the walker enters or leaves it, judged by the timing along the
chosen route. Routes leave locked corridors out and go through a building only when there is no
way around (e.g. the start or end is inside it), then as little indoors as possible. This is a
temporary rule until real building hours are known (#11, #30).

Time-dependent factors (open businesses, bar activity, darkness) are judged at the moment the
walker reaches each street: departure time + walking time. The fastest search's distance field
gives that time for routing; returned routes are re-scored with the exact time along the route.

## Segment identity across network refreshes

Segment IDs are the sorted OSM endpoint-node pair (`<node-a>-<node-b>`), not an array position.
Rebuilds compare old and new geometry and persist only changed aliases. Old segments that are
covered at least 80% by a rebuilt segment map to it, including longer merged segments; splits map
to each substantial child segment, while ambiguous or unmatched IDs remain stored explicitly.
If an old ID returns to the network, it resolves directly to itself. Stable IDs are not stored
as aliases.

## Data findings

- **Kitchener**: the open `Hydro_Poles` layer (city-owned poles, all `POLE_USE = STREETLIGHTING`)
  plus light poles from `Traffic_Poles`. Positions are accurate (median 6 m from the road
  centreline), but lights mounted on utility poles aren't included, so many residential streets
  have none. Licence: Open Government Licence – Kitchener (attribution shown in the app).
- **Waterloo and Cambridge** publish no streetlight data; only OSM `street_lamp` nodes are used.
  Request the City of Waterloo data (see the plan) and ask Kitchener for its full luminaire inventory.
- OSMnx's walk network drops roads whose sidewalks are mapped separately, so King St etc. are
  represented by their sidewalks; the build names those sidewalks from the adjacent road.
- Routing uses SciPy's compiled Dijkstra instead of NetworkX: the region-wide graph is ~25× the
  original study area, and the plan's risk table anticipated swapping the engine at scale.

## Supabase

1. Create a project; PostGIS is enabled by the migration.
2. Apply [`../supabase/migrations/`](../supabase/migrations/) (`supabase db push`, or paste into the SQL editor).
3. `DATABASE_URL=<session pooler URL> uv run python -m pipeline.load_postgis`
4. Run the API with `SAFEPATH_DATA_SOURCE=postgres DATABASE_URL=...` (this is how Render runs it).

Without `DATABASE_URL`, feedback is written to `data/feedback/*.jsonl` for local development.

The [cycling SQL proposal](../supabase/proposals/20261119000000_cycling_foundation.sql) is **not approved
for deployment** and stays outside `supabase/migrations/`, so `supabase db push` cannot apply it.
It is validated explicitly only in disposable local Docker databases. Promotion into the migration
directory requires approval and the [cycling preflight checks](../docs/CYCLING_DATA.md#step-2b2-preflight--no-deployment-yet).
The importer continues to reject Supabase and other nonlocal targets.

## Environment

### Cycling API startup

The API prewarms the existing cycling graph and attribute caches in one background
worker per process. Requests reuse that engine; concurrent requests cannot trigger
duplicate loads. Missing/corrupt cycling artifacts leave walking available and
return a clear cycling-only 503. The UI polls during initialization and offers a
retry after failure. Set `SAFEPATH_CYCLING_PREWARM=false` to load on the first cycling
request instead. Routing never downloads municipal data or reruns infrastructure matching.

Use the previously prepared local cycling graph and Step 4–6 caches. They are
gitignored and must be supplied separately on any server; deploying source alone
does not provide cycling data. Allow for cold-load time and regional graph memory.

From the repository root, start each command block in a separate terminal:

```bash
cd backend
uv sync --frozen --extra pipeline
uv run uvicorn safepath.api:app --reload
```

```bash
cd frontend
npm ci
npm run dev
```

Configure the frontend as described in its README. Local file mode also needs the
existing walking snapshot. This integration changes no database or deployment.
See [the API contract](../docs/API.md#cycling-alternatives) for cycling endpoints
and the current single-destination limitation. To prepare temporal lighting/business
attribution from the existing walking snapshot, run `uv run python -m pipeline.cycling_time`.
For local day/night validation, add `--validate-kwc`. Both commands use existing files
and write only gitignored derivatives; no downloads or database changes occur.

| var | default | |
|-----|---------|-|
| `DATABASE_URL` | – | Supabase Postgres (use the session pooler URL on Render) |
| `SAFEPATH_DATA_SOURCE` | `file` | `postgres` to load the feature store from Supabase |
| `CORS_ORIGINS` | `*` | comma-separated origins, e.g. the web app's `https://safepath-web.onrender.com` (no path, no trailing slash) |
| `SAFEPATH_DATA_DIR` | `backend/data` | |
| `GEMINI_API_KEY` | – | turns on spoken requests (the map's microphone); keep it in `backend/.env` (gitignored) or Render's environment, never in the frontend |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | any Gemini 3 or later model (thinking is set to minimal) |
| `ASK_PER_DAY` | `500` | requests to Gemini per day across everyone; about $0.001 each on the paid tier |

To try requests locally: `cp .env.example .env`, set `GEMINI_API_KEY`, then
`uv run --env-file .env uvicorn safepath.api:app --reload`. Use a paid-tier key for real users: on the free tier Google may use
recordings to improve its products and human reviewers may listen to them.
