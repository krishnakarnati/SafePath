# <img src="frontend/public/favicon.svg" alt="SafePath logo" width="36" height="36" align="top"> SafePath

SafePath recommends the most *comfortable* walking route, not just the fastest one: well-lit
streets, open businesses and active sidewalks, weighted by what each person cares about.
It also suggests cycling routes that favour bike lanes and quieter streets. Routes cover all of Waterloo Region:
Kitchener, Waterloo and Cambridge. 

#### 🏆 SafePath won the People's Choice Award at the Google × University of Waterloo Futures Lab.


**Try it: [safepathmaps.ca](https://safepathmaps.ca)**

> SafePath estimates comfort. It does not guarantee safety.

## What it does

- **Three routes to choose from:** the fastest, a balanced one and the most comfortable one.
- **Walking or cycling:** cycling routes lean toward bike lanes and quieter streets.
- **Your priorities:** choose how much lighting, open businesses and avoiding late-night bar areas matter to you.
- **Places to avoid:** save spots you'd rather stay away from, and your routes keep their distance.
- **Voice control with Gemini:** tap the microphone and say where you're going, or change a setting just by asking.
- **Buddy Matching:** find someone heading the same way to walk with.
- **Report a problem:** flag poor lighting or a blocked sidewalk so routes can steer around it.

## Installing SafePath

SafePath is a web app you can add to your home screen, with no app store needed. Open
[safepathmaps.ca](https://safepathmaps.ca) on your phone, then:

- **iPhone or iPad:** tap Share, then **Add to Home Screen**.
- **Android:** tap the browser menu (⋮), then **Install app** or **Add to Home screen**.

If you opened the link inside another app (like Instagram), open it in Safari or Chrome first. Updates install
automatically. If you installed SafePath from the old `onrender.com` address, reinstall it from safepathmaps.ca.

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

Everything works without an account; signing in with Google just syncs your comfort preferences across devices. Setup steps are in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#optional-accounts-google-sign-in).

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

## Deployment

Both services deploy to Render from [`render.yaml`](render.yaml). See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the settings to fill in, the web app's address and the custom domain.
