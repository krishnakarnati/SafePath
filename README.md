# SafePath

SafePath recommends the most _comfortable_ walking route, not just the fastest one: well-lit
streets, open businesses and active sidewalks, weighted by what each person cares about.
Walking routes cover all of Waterloo Region: Kitchener, Waterloo and Cambridge. It's a Google × University of Waterloo Futures Lab project.

> SafePath estimates comfort. It does not guarantee safety.

## Repository

| path                         | what                                                         | stack                                                                               |
| ---------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [`frontend/`](frontend/)     | web app (mobile-responsive)                                  | React + TypeScript, Tailwind, Google Maps JS (`@vis.gl/react-google-maps`), deck.gl |
| [`backend/`](backend/)       | comfort router, routing/feedback/data API, data pipeline     | Python, FastAPI, SciPy (csgraph), OSMnx                                             |
| [`supabase/`](supabase/)     | database schema                                              | Supabase (PostgreSQL + PostGIS)                                                     |
| [`docs/API.md`](docs/API.md) | API contract shared by web and (later) mobile                |                                                                                     |
| [`prototype/`](prototype/)   | the earlier Leaflet demo with mock data (kept for reference) | vanilla JS                                                                          |

## Quick start

```bash
# 1. Backend: build the data and run the API on :8000
cd backend
uv sync --extra pipeline
uv run python -m pipeline.fetch && uv run python -m pipeline.build
uv run uvicorn safepath.api:app --reload

# 2. Frontend on :5173 (needs a Google Maps JS API key, see frontend/README.md)
cd frontend
cp .env.example .env.local   # set VITE_GOOGLE_MAPS_API_KEY
npm install && npm run dev
```

`VITE_USE_MOCK=true npm run dev` runs the frontend against built-in fixtures without the backend.

## Architecture

Data is scored offline into a per-segment feature store. At request time the router applies the
user's weights and departure time and runs Dijkstra three times: fastest (the normal route), balanced and
comfort. Lighting comes only from mapped light poles, each lighting a 25 m radius.

```
OSM / Overpass ─┐
Kitchener lamps ├─► pipeline (build) ─► feature store ─► FastAPI comfort router ─► React + Google Maps
Field survey ───┤                       (Supabase/PostGIS)        ▲
User feedback ──┘                                                  └── feedback, reports, study
```

### Segment identity across network refreshes

Segment IDs are the sorted OSM endpoint-node pair (`<node-a>-<node-b>`), not a position in the
feature-store array. This keeps IDs stable when graph ordering changes. Because OSM can also split,
merge or replace nodes, each rebuild compares old and new segment geometry in metres and persists
historical aliases in `segment_id_mappings` (Supabase) or
`backend/data/processed/segment_id_mappings.json` (local mode). A high-confidence one-to-one match
is marked `mapped` when the rebuilt geometry covers at least 80% of the old segment, including
when a merge produces a longer segment; a confidently covered split maps to each child. Unchanged
IDs are not stored as aliases and resolve directly to themselves.
Nearby but inconclusive candidates are `ambiguous`, and segments with no candidate are `unmatched`.
If an ambiguous or unmatched ID later returns, it resolves to itself again. Otherwise such reports
remain stored against their original ID and are not applied to routing;
the recorded status makes that loss of current applicability explicit rather than silently attaching
the report to a guess. Mapped reports are applied to current IDs without rewriting their source rows.

User-study responses contain trip IDs and route-metric snapshots, not segment IDs. Refreshes never
truncate `study_responses`, so the historical choices and metrics remain unchanged.

Data rules that follow from the Google Maps Platform terms: comfort scoring uses only OSM,
municipal and field-survey data. Google Places content is never stored; it's fetched live when someone
taps a business. OSM is credited in the app.

## Deployment

- **Backend → Render**: [`render.yaml`](render.yaml). The service loads the feature store from Supabase
  (`SAFEPATH_DATA_SOURCE=postgres`). [`.github/workflows/refresh-data.yml`](.github/workflows/refresh-data.yml)
  refreshes the full dataset weekly (network, roads, POIs, streetlights, and opening hours), rebuilds the
  feature store, loads it into Supabase, and triggers a Render redeploy. Configure the required repository
  secrets `DATABASE_URL` (the Supabase session-pooler connection string) and `RENDER_DEPLOY_HOOK_URL`.
  Apply all Supabase migrations, including the segment-ID mapping migration, before the next refresh.
  The workflow can also be started manually from GitHub Actions.
- **Frontend → Vercel**: root directory `frontend/`, env vars from `frontend/.env.example`.
- **CI**: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs backend lint and tests, then the frontend build.

## Status against the MVP plan

Done in code: the data pipeline (network, POIs, opening hours, Kitchener streetlights, survey import,
spatial matching, feature store), the comfort router and `POST /route` (worked example as a unit test,
latency test across the region), feedback API and Supabase tables, the web
frontend, and study-mode tooling with an analysis script.

Still needs people: finalising the study-area boundary, the Google Cloud project with restricted keys,
the Supabase/Render/Vercel projects, the Waterloo streetlight data request, the ethics check, the field
survey, and running the user study.
