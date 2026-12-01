# SafePath — web frontend (Phase 1)

Walking **comfort routing** for Waterloo Region (Kitchener, Waterloo, Cambridge): compares the fastest, a balanced and the most
comfortable route (near streetlights, open businesses, away from late-night bar areas), weighted by the
user's sliders and departure time. SafePath estimates comfort and does not guarantee safety.

Stack: Vite + React + TypeScript, Tailwind CSS v4, Google Maps JS API via `@vis.gl/react-google-maps`,
deck.gl (`GoogleMapsOverlay`, `ScatterplotLayer`, `PathLayer`, …) and Places API (New). The API contract
lives in [`../docs/API.md`](../docs/API.md).

## Unified Walking / Cycling directions

The row below Add stop selects Walking or Cycling and opens the same Preferences
dialog. Leave now, Leave at (date/time) and walking After dark now live inside that
dialog, without a separate heading. Departure state is shared; cycling lighting and
business comfort now use the selected departure and estimated pass times.
Walking weights, account syncing and avoided places retain their existing behavior.
Cycling has six independent, device-persisted segmented controls: traffic, infrastructure,
high-speed roads, residential streets, Well-lit streets, and Open shops & cafés. Off / A little / Some / A lot map to 0 / 25 / 60 / 100.
Defaults are Some / A lot / Some / Some / Some / A little. Old numeric settings normalize to the nearest level
(ties choose the lower value). Detour willingness stays internal at 50. Reset affects only
the active mode's preferences. Switching modes preserves locations and settings.

Routes show Most comfortable and Fastest first, then Balanced when it's a path of its own.
Identical alternatives respect the backend's aliases.
The existing map uses actual cycling geometry and segment comfort scores; Details
shows cycling metrics, time-aware lighting evidence, expected open-business proximity
and uncertainty. Main cycling cards use one concise comparison; full reasons stay in Details.

Cycling currently accepts one destination. Intermediate stops remain in the form
but produce an explicit error until removed or Walking is selected. Places to avoid
apply to cycling as to walking: Most comfortable and Balanced keep 200 m from them,
Fastest ignores them, and a trip that can't keep clear offers Fastest and says why.
Cycling always calls the real backend, even if walking mock mode is enabled; no
synthetic cycling routes are substituted.

For the complete local application, set `VITE_USE_MOCK=false` and
`VITE_API_URL=http://localhost:8000` in `.env.local`, retain your Google Maps settings,
start the backend as described in its README, then run `npm ci` and `npm run dev`.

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
| `VITE_ANALYTICS_URL`       | —                       | Optional anonymous usage counts (the counter's `/count` address). Blank turns them off; never on localhost. |
| `VITE_CANONICAL_ORIGIN`    | —                       | Optional main domain (e.g. `https://safepathmaps.ca`). Visits to the old `*.onrender.com` address go there. |

Production builds run on Render (see [`../docs/DEPLOYMENT.md`](../docs/DEPLOYMENT.md)). There,
[`deployEnv.ts`](deployEnv.ts) stops the build if the Maps key, a real Map ID or an `https://` API URL is
missing, or mock mode is on. Local and CI builds aren't checked.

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
| `npm test`          | Stop editing and mock multi-stop routing tests (Node 22.18+) |
| `npm run format`    | Prettier                                   |
| `npm run preview`   | Serve the production build                 |

## Using it

The UI follows Google Maps patterns: a full-bleed map with a floating panel (desktop) or a bottom
sheet with three snap points (phone).

In directions, **Add stop** appends another destination (up to seven locations
including the start). Select a place for every row to calculate routes. Stops are
visited in the order shown, with matching numbered map pins. Drag a destination's
handle (mouse or touch), or use its up/down buttons to reorder; use × to remove it.
The reverse button reverses the entire trip. Route Details shows each leg's walking
time and distance. All three route choices include every stop. No time spent at
stops is assumed. Your existing feature store works without a data rebuild.

- **Search**: "Where to?" (Places API (New), restricted to Waterloo Region), a quick-pick chip, or tap
  the map. Picking a destination opens directions; the start defaults to "Your location" when
  location permission is already granted, otherwise the Start field is focused.
- **Directions**: From/To with "use my location", "choose on map" and swap; "Leave now ▾" (or a date
  and time, Waterloo time) with an "After dark" note; **Preferences** (four factors, Off → A lot).
- **Routes**: one row per distinct path (identical paths are merged, e.g. "Balanced · Most
  comfortable"). The most comfortable route is selected by default. The selected row shows the
  reason and a Details button; the map colours its segments by comfort (red → green); other routes
  are grey and can be tapped.
- **Details**: why, main streets, near-streetlights share, open businesses, comfort score, places
  along the way (tap for live Google details), "Rate this route". Tap a coloured part of the route to
  report a problem there.
- **Map**: Layers button (Streetlights, Open businesses, Police & hospitals), my location and zoom (bottom right). Open businesses: zoomed out, a magenta glow shows the streets with the most places open; up close, open places are storefront badges and closed or unknown-hours ones are small grey dots.
- **⋯ menu**: theme, user study mode (`/#/study`, or `/study` with SPA fallback), Install SafePath (Chrome's
  install prompt where it offers one, otherwise the steps; hidden in the installed app), About & data sources.
- **Install card** (phone, in a browser on iOS or Android): once this device has had routes, "Install SafePath" shows
  under the search bar with the map in view, and does what the menu item does. Closed or used, it comes back once,
  two weeks later (`safepath.installInvite` in localStorage).

The app is installable from the browser ([`public/manifest.webmanifest`](public/manifest.webmanifest)), with no
service worker yet. The PNG icons in `public/icons/` and `public/apple-touch-icon.png` are `public/favicon.svg`
rendered with headless Chrome; the maskable and Apple icons put the mark on a full-bleed #0f766e square (the
maskable one at 80% size, so it stays inside the safe zone).

## Code map

```
src/
  api/types.ts        types mirroring docs/API.md
  api/client.ts       fetch wrapper, error handling, mock switch
  mocks/              fixtures + mock implementations of every endpoint
  components/
    PlannerPage.tsx   main screen: state, data fetching, layout (floating panel / phone search screen and route cards)
    search/           search pill, phone search screen, Places autocomplete, quick picks
    directions/       From/To fields, trip summary, Walk/Cycle + preferences row, route list and cards, details, preferences
    map/              MapView, DeckOverlay (GoogleMapsOverlay), layer builders, controls, layers menu
    business/         business row and details panel (Places API (New))
    feedback/         rate-route and report-segment dialogs
    menu/             ⋯ menu, About dialog and install steps
    layout/           bottom sheet (phone route details), panel card, logo
    ui/               dialog (bottom sheet on phones), popover, icons, button styles
  study/StudyPage.tsx user-study mode
  hooks/, lib/        fetching, debouncing, theme, time zone, route grouping, opening hours, colours
```

Privacy: the only thing stored on the device is an anonymous session id (`safepath.session_id`) and
the theme choice. Google Places content is kept in memory only.
