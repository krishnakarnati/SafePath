# SafePath

SafePath recommends the most *comfortable* walking route, not just the fastest one: well-lit
streets, open businesses and active sidewalks, weighted by what each person cares about.
It also suggests cycling routes that favour bike lanes and quieter streets. Routes cover all of Waterloo Region:
Kitchener, Waterloo and Cambridge. It's a Google × University of Waterloo Futures Lab project.

**Try it: [safepathmaps.ca](https://safepathmaps.ca)**

> SafePath estimates comfort. It does not guarantee safety.

## Repository

| path                         | what                                                         | stack                                                                               |
|------------------------------|--------------------------------------------------------------|-----------------------------------------------------------------------------------|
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

### Optional accounts (Google sign-in)

Accounts only keep comfort preferences across devices; everything works signed out. Sign-in uses
Supabase Auth with Google, and the browser can reach only `profiles`, `user_preferences` and `user_zones`,
each limited to its owner by row-level security.

1. Apply every file in [`supabase/migrations/`](supabase/migrations/), in order, to the Supabase project.
2. Google Cloud OAuth client (Web): JavaScript origin `http://localhost:5173`, redirect URI
   `https://<project-ref>.supabase.co/auth/v1/callback`. Paste its ID and secret into Supabase → Authentication → Providers → Google.
3. Supabase → Authentication → URL Configuration: Site URL `http://localhost:5173`, redirect URL `http://localhost:5173/**`.
4. `frontend/.env.local`: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (never the secret key).

The privacy policy and terms are static pages in [`frontend/public/`](frontend/public/) (`/privacy.html`, `/terms.html`).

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

Data rules that follow from the Google Maps Platform terms: comfort scoring uses only OSM,
municipal and field-survey data. Google Places content is never stored; it's fetched live when someone
taps a business. OSM is credited in the app.

### Segment identity across network refreshes

Segment IDs are the sorted OSM endpoint-node pair (`<node-a>-<node-b>`), not an array position.
Rebuilds compare old and new geometry and persist only changed aliases. Old segments that are
covered at least 80% by a rebuilt segment map to it, including longer merged segments; splits map
to each substantial child segment, while ambiguous or unmatched IDs remain stored explicitly.
If an old ID returns to the network, it resolves directly to itself. Stable IDs are not stored
as aliases.

## Deployment

Both services deploy to Render from [`render.yaml`](render.yaml): in Render, choose **New → Blueprint** and pick this repo.

- **API → `safepath-api`** (Python web service). It loads the feature store from Supabase
  (`SAFEPATH_DATA_SOURCE=postgres`). [`.github/workflows/refresh-data.yml`](.github/workflows/refresh-data.yml)
  refreshes the full dataset weekly (network, roads, POIs, streetlights, and opening hours), rebuilds the
  feature store, loads it into Supabase, and triggers a Render redeploy. Configure the required repository
  secrets `DATABASE_URL` (the Supabase session-pooler connection string) and `RENDER_DEPLOY_HOOK_URL`.
  The workflow can also be started manually from GitHub Actions.
- **Web app → `safepath-web`** (static site built from `frontend/`). It's an installable web app: people add it
  to their home screen from the browser, with no app store.
- **CI**: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs backend lint and tests, then the frontend build.

### Settings to fill in

Render asks for each value marked `sync: false` when the Blueprint is first created. For a Blueprint that
already exists it doesn't ask: add new values on the service's **Environment** page (the web app's build
stops until they're there).

| service | variable | value |
|---------|----------|-------|
| `safepath-api` | `DATABASE_URL` | Supabase session-pooler connection string |
| `safepath-api` | `CORS_ORIGINS` | exactly the web app's origin, e.g. `https://safepath-web.onrender.com`: no path, no trailing slash |
| `safepath-api` | `GEMINI_API_KEY` | turns on spoken requests (the map's microphone); use a paid-tier key, see [`backend/README.md`](backend/README.md) |
| `safepath-web` | `VITE_GOOGLE_MAPS_API_KEY` | Maps JavaScript API key |
| `safepath-web` | `VITE_GOOGLE_MAP_ID` | a real Map ID, not `DEMO_MAP_ID` |
| `safepath-web` | `VITE_API_URL` | the API's `https://` address, copied from `safepath-api`'s Render page once the Blueprint has created it |
| `safepath-web` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | optional Google sign-in |

`ASK_PER_DAY` in `render.yaml` caps Gemini requests at 500 a day across everyone. The `VITE_` values are
built into the web app, so changing one needs a new deploy. The web app's build on Render stops with a
message if the Maps key, a real Map ID or an `https://` API address is missing, or `VITE_USE_MOCK` is `true`.

### The web app's address

Each service's address is on its Render page: `https://<name>.onrender.com`, unless that name was taken.
People open and install SafePath at the web app's address, so it also goes in:

1. Supabase → Authentication → URL Configuration: Site URL `https://safepath-web.onrender.com`, and Redirect
   URLs `https://safepath-web.onrender.com/**`. Keep `http://localhost:5173/**` for development.
2. The Google OAuth client (step 2 under Optional accounts): Authorized JavaScript origins, next to
   `http://localhost:5173`.
3. The Google Maps API key: Application restrictions → Websites → `https://safepath-web.onrender.com/*`.
4. `CORS_ORIGINS` on `safepath-api`: exactly that origin.

**A main domain** (e.g. `https://safepathmaps.ca`, added under safepath-web → Settings → Custom Domains): add it to
all four places above *before* setting `VITE_CANONICAL_ORIGIN` on safepath-web, keeping the onrender.com entries.
`CORS_ORIGINS` takes a comma-separated list, e.g. `https://safepath-web.onrender.com,https://safepathmaps.ca`.
Once `VITE_CANONICAL_ORIGIN` is set, visits to the onrender.com address (old links, NFC tags) go to the main domain,
so never delete or rename safepath-web or turn off its onrender.com address.

### Installing SafePath

SafePath supports iOS 26 or later and current Chrome on Android. Open the web app's address on the phone, then:

- **iPhone or iPad, Safari**: tap Share (in iOS 26 it can be inside the ⋯ menu), then Add to Home Screen.
  Keep Open as Web App on and tap Add.
- **iPhone or iPad with another browser** (Chrome, Edge, Firefox, Opera or DuckDuckGo): tap Share,
  then Add to Home Screen.
- **Android, Chrome**: tap ⋮, then Install app (or Add to Home screen).
- **Android with another browser** (Samsung Internet, Firefox, Edge, Opera or DuckDuckGo): open the browser's menu,
  then tap Install or Add to Home screen.

A browser inside another app (Instagram, Facebook, the Google app) can't add to the home screen: open the page
in Safari or Chrome first. The app's ⋯ menu has **Install SafePath** with the same steps, or Chrome's own install
prompt once Chrome offers one. On a phone SafePath also offers it by itself, once someone has had routes: back on the
map, a card under the search bar opens the same prompt or steps (on Android Chrome only once Chrome offers its prompt,
since without one SafePath may already be installed). Nothing shows before the first route. Closed or used, the
card comes back once, two weeks later. On iPhone and iPad the installed app keeps its own settings and sign-in, separate from the
browser. Updates need no reinstall: only the files under `/assets`, whose names change whenever their content
does, are cached for long, so the installed app picks up a deploy the next time it opens. A change of address is
different: settings, saved places and sign-in stay with the address they were saved on, and an app installed from the
old onrender.com address opens there and is redirected on every launch, so reinstall from the main domain.
