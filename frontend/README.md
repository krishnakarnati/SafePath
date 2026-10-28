# SafePath — web frontend (Phase 1)

Walking **comfort routing** for Waterloo Region (Kitchener, Waterloo, Cambridge): compares the fastest, a balanced and the most
comfortable route (near streetlights, open businesses, away from late-night bar areas), weighted by the
user's sliders and departure time. SafePath estimates comfort and does not guarantee safety.

Stack: Vite + React + TypeScript, Tailwind CSS v4, Google Maps JS API via `@vis.gl/react-google-maps`,
deck.gl (`GoogleMapsOverlay`, `ScatterplotLayer`, `PathLayer`, …) and Places API (New). The API contract
lives in [`../docs/API.md`](../docs/API.md).

## Setup

```bash
cd frontend
npm install
cp .env.example .env.local   # then fill in the values below
npm run dev                  # http://localhost:5173
```

Without `VITE_GOOGLE_MAPS_API_KEY` the app shows a setup screen; from there "Preview without the map"
still lets you use the planner panel (route cards, sliders, feedback) with quick picks.

### Environment variables

| Variable                   | Default                 | Notes                                                                                                     |
| -------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `VITE_GOOGLE_MAPS_API_KEY` | —                       | Required for the map. Enable **Maps JavaScript API** and **Places API (New)**; restrict by HTTP referrer. |
| `VITE_GOOGLE_MAP_ID`       | `DEMO_MAP_ID`           | Vector map ID (needed for AdvancedMarker and interleaved deck.gl).                                        |
| `VITE_API_URL`             | `http://localhost:8000` | SafePath FastAPI backend.                                                                                 |
| `VITE_USE_MOCK`            | `false`                 | `true` serves every API call from `src/mocks/` — no backend needed.                                       |

### Mock mode

```bash
VITE_USE_MOCK=true npm run dev
```

Mock mode simulates the whole API (`/config`, `/route`, `/layers/*`, `/feedback/*`, `/study/*`) with
~0.3 s latency. `/route` uses hand-drawn paths for **UW Davis Centre ↔ Uptown Waterloo** (try the
"Try UW Davis Centre → Uptown" button) and synthetic paths for any other pair. It applies the
cost model from the API doc, so sliders and departure time really change which path wins
(set every slider to _Off_ and all three routes become "Same as fastest"). Feedback/study POSTs are
logged to the browser console.

## Scripts

| Script              | What it does                               |
| ------------------- | ------------------------------------------ |
| `npm run dev`       | Vite dev server                            |
| `npm run build`     | Type-check (`tsc -b`) and production build |
| `npm run typecheck` | Type-check only                            |
| `npm run lint`      | oxlint (React, TypeScript, jsx-a11y rules) |
| `npm run format`    | Prettier                                   |
| `npm run preview`   | Serve the production build                 |

## Using it

- **Plan**: search places (biased to Waterloo Region), use a quick pick, "use my location", or tap
  the pin button and then the map. With nothing chosen yet, tapping the map sets the start and then
  the destination.
- **Compare**: the fastest (normal) route is selected by default; balanced and comfort are options
  customised by the sliders. Cards for fastest / balanced / comfort; tap one (or a grey route on the map) to select.
  The selected route is coloured per segment by comfort score (red → amber → teal-green).
- **Report**: tap a coloured segment to report a problem there. **Rate**: "Rate the … route".
- **Layers**: streetlights (each mapped pole with its lit radius; pole dots from zoom 15) and open
  businesses. Tap a
  business for OSM info plus live Google Places details (fetched on demand, never stored).
- **User study**: open `/#/study` (or `/study` on a server with SPA fallback; the Vite dev server has it).

## Code map

```
src/
  api/types.ts        types mirroring docs/API.md
  api/client.ts       fetch wrapper, error handling, mock switch
  mocks/              fixtures + mock implementations of every endpoint
  components/
    PlannerPage.tsx   main screen (state, data fetching, layers)
    map/              MapView, DeckOverlay (GoogleMapsOverlay), deck.gl layer builders, legend
    planner/          place search, trip planner, departure time, weight sliders
    routes/           route cards and details
    business/         business row and details panel (Places API (New))
    feedback/         rate-route and report-segment dialogs
    layout/           responsive shell (sidebar / bottom sheet), header, disclaimer
  study/StudyPage.tsx user-study mode
  hooks/, lib/        fetching, debouncing, theme, time zone helpers, colours, geo
```

Privacy: the only thing stored on the device is an anonymous session id (`safepath.session_id`) and
the theme choice. Google Places content is kept in memory only.
