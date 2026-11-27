# SafePath API (v1)

Base URL: `http://localhost:8000` in development (`VITE_API_URL` in the frontend).
Service area: Waterloo Region — Kitchener, Waterloo and Cambridge. Points outside it get `422`
(see [Route errors](#route-errors)).
All coordinates in geometry arrays are **`[lng, lat]`** (GeoJSON order, which is also what deck.gl
expects). Point objects use `{ "lat": ..., "lng": ... }`. Times are ISO 8601 with offset; the
backend interprets everything in `America/Toronto`.

The same API serves the web app now and the mobile app later.

## Factors

| key          | label                      | weight range | default | penalty `p_i(e,t)` (0 = comfortable, 1 = not)                    |
|--------------|----------------------------|--------------|---------|------------------------------------------------------------------|
| `lighting`   | Street lighting            | 0–3          | 2       | share of the segment *outside* the lit radius of every light pole; night only |
| `businesses` | Open businesses            | 0–3          | 1       | 1 with no open businesses nearby, 0 at ≥ 2 open per 100 m        |
| `police`     | Near police / hospital     | 0–3          | 0       | 0 within 250 m of a police station or hospital, 1 beyond 1 km   |
| `bars`       | Avoid late-night bar areas | 0–3          | 1       | share of active bars nearby (late nights, weekends weigh more)   |

Segment cost: `length × (1 + Σ w_i · p_i(e,t)) × m_u(e)`; `m_u` is 1 in Phase 1.

## `GET /config`

```json
{
  "factors": [
    { "key": "lighting", "label": "Street lighting", "description": "...", "default_weight": 2, "min": 0, "max": 3 }
  ],
  "report_categories": [
    { "key": "poor_lighting", "label": "Poor lighting" }
  ],
  "study_area": { "type": "Feature", "geometry": { "type": "Polygon", "coordinates": [[[lng, lat], ...]] }, "properties": {} },
  "bounds": { "south": 43.33, "west": -80.63, "north": 43.53, "east": -80.25 },
  "center": { "lat": 43.4643, "lng": -80.5204 },
  "disclaimer": "SafePath estimates how comfortable a walk is likely to feel. It does not guarantee safety.",
  "attribution": ["© OpenStreetMap contributors", "Streetlights: City of Kitchener Open Data"],
  "help_near_m": 250,
  "ask": { "enabled": true, "max_seconds": 15 }
}
```

`help_near_m`: a police station or hospital this close (metres) counts as near a route (see
`help_places`); the `police` factor's penalty is 0 within it.

Report categories (environment/experience, never *who* is there):
`poor_lighting`, `few_people`, `harassment_experienced`, `sidewalk_problem`, `winter_conditions`, `other`.

## `POST /route`

Request:

```json
{
  "origin": { "lat": 43.4723, "lng": -80.5449 },
  "destination": { "lat": 43.4643, "lng": -80.5204 },
  "departure_time": "2026-10-28T23:00:00-04:00",
  "weights": { "lighting": 2, "businesses": 1, "police": 0, "bars": 1 }
}
```

`departure_time` may be `null` (leave now). Missing weights use defaults.

Optional `waypoints: [{ "lat": 43.4725, "lng": -80.5370 }]` adds up to five
intermediate stops. Visit order is origin → waypoints in array order → destination.
Stop order is never optimized, and no waiting time at stops is assumed. Existing
requests without waypoints keep working. Each location is snapped to the walking
graph; an invalid intermediate location produces a 422 naming the stop (`point: "stop"`, `stop: n`). Adjacent
stops snapped to the same node contribute a zero-length leg. Round trips are
supported when at least one stop snaps to another node.

For every route kind, each leg starts at that kind's arrival time at the preceding
stop. Leg searches retain the router's estimated arrival-time cost model; this is
not a globally optimal time-dependent itinerary search. The combined path is then
scored at the exact walking times along it. Repeated street traversals count toward
distance; each business counts once at its first pass when open.

`snapped.waypoints` returns the snapped intermediate coordinates in the same order.
Each route also returns a `legs` array (including for two-point requests):

```json
{
  "from_index": 0,
  "to_index": 1,
  "segment_start": 0,
  "segment_end": 12,
  "distance_m": 850.4,
  "duration_s": 654,
  "departure_time": "2026-10-28T23:00:00-04:00",
  "arrival_time": "2026-10-28T23:10:54-04:00"
}
```

Indexes address `[origin, ...waypoints, destination]`. Segment ranges are zero-based,
start inclusive and end exclusive in the combined route's `segments`. Distances,
durations and comfort metrics on the route describe the whole journey; rounding
can cause small differences between a sum of displayed leg values and the total.
Feedback uses one request ID for the complete journey and does not persist stops.

Time-dependent factors are judged **when the walker reaches each street**, not at departure:
open businesses, late-night bar activity and darkness are evaluated at departure time plus the
walking time to that point (1.3 m/s). Routing estimates that time from the walking distance to
each street; the returned routes use the exact time along each route.

Response:

```json
{
  "request_id": "b2f1…",
  "departure_time": "2026-10-28T23:00:00-04:00",
  "is_night": true,   // true if any part of the walk is after dark
  "sun": { "sunrise": "2026-10-28T07:52:00-04:00", "sunset": "2026-10-28T18:15:00-04:00" },
  "snapped": { "origin": { "lat": 0, "lng": 0 }, "destination": { "lat": 0, "lng": 0 } },
  "routes": [ Route, Route, Route ],
  "compute_ms": 142,
  "disclaimer": "...",
  "attribution": ["..."]
}
```

`routes` is always ordered `fastest`, `balanced`, `comfort`. When two kinds produce the same path
they are still both returned; `same_as` lists the other kinds with an identical path so the UI can
say "same as fastest".

`Route`:

```json
{
  "kind": "comfort",
  "same_as": [],
  "geometry": [[-80.5449, 43.4723], ...],
  "distance_m": 2210.4,
  "duration_s": 1700,
  "open_businesses": 21,
  "lit_share": 0.86,
  "bar_area_share": 0.05,
  "comfort_score": 78,
  "reason": "Adds 4 min to stay on lit King St N and pass 19 more open businesses.",
  "main_streets": ["King Street North", "University Avenue West"],
  "segments": [
    {
      "id": "123456-789012",
      "coords": [[-80.54, 43.47], [-80.53, 43.47]],
      "length_m": 84.2,
      "name": "King Street North",
      "score": 0.82,
      "lighting": "lit",
      "lit_fraction": 0.93,
      "open_businesses": 3,
      "penalties": { "lighting": 0.0, "businesses": 0.2, "police": 1.0, "bars": 0.0 }
    }
  ],
  "businesses": [ Business ],
  "help_places": [ Business ],
  "reported_areas": [{ "lat": 43.4651, "lng": -80.5228 }]
}
```

- `reported_areas`: centres of places on this route where people nearby recently reported
  problems (see [Recent reports](#recent-reports)). When it isn't empty, `reason` ends with
  "People nearby recently reported problems on part of this route." Areas the trip starts,
  stops or ends in are never listed, since no route can go round them.

- `score` is the segment comfort score 0–1 (1 = most comfortable) used to colour the map.
- `lit_fraction` is the share of the segment within `radius_m` (see `/layers/lighting`) of a mapped light pole.
  `lighting` summarises it: `lit` (≥ 0.7), `partial` (≥ 0.2) or `none` (no mapped poles nearby —
  *not* a claim that it's dark; most poles in Waterloo and Cambridge aren't mapped). During daytime
  the values still describe the infrastructure.
- `lit_share` is the length-weighted share of the route within reach of a light pole.

`Business`:

```json
{
  "id": "node/2390234",
  "name": "Campus Pizza",
  "category": "restaurant",
  "lat": 43.4729,
  "lng": -80.5375,
  "opening_hours": "Mo-Su 11:00-03:00",
  "open": true,
  "closes_at": "03:00",
  "passes_at": "2026-10-28T23:12-04:00"
}
```

`open` is `true`/`false`, or `null` when hours are unknown. In route responses each business
also has `passes_at` (when the walker passes it), and `open`/`closes_at` are judged at that time;
a route's `businesses` lists only places open when you pass them. Only OSM and field-survey data —
no Google Places content is ever returned by this API. The frontend fetches Places details live
when a user taps a business (search by name near `lat/lng`).

### Route errors

A place SafePath can't route to is a `422` whose `detail` is a sentence ready to show, plus a
`code` saying which case it is and `point` naming the place (`origin`, `destination`, or `stop`
with its 1-based `stop` number). The service area is a deliberate limit, so the wording says what
SafePath covers rather than that something failed:

| `code` | When | `detail` |
|---|---|---|
| `outside_area` | More than 400 m from the walk network, outside the `study_area` outline | "Your destination isn't in Kitchener, Waterloo or Cambridge." |
| `no_street_nearby` | More than 400 m from the walk network, inside the outline (a park, a field) | "Your start is too far from a mapped street or path. Pick a spot closer to a street." |
| `same_place` | Every place snaps to the same point | "Your start and destination are the same place." |

```json
{ "detail": "Stop 2 isn't in Kitchener, Waterloo or Cambridge.", "code": "outside_area", "point": "stop", "stop": 2 }
```

Other 422s (bad weights, too many stops, no connecting route) have only `detail`. Retrying these
three with the same places always gives the same answer, so the app shows them without "Try again".

## `POST /ask`

A spoken request that Gemini maps to checked planner and app-control fields
(#16). Available when `/config` says `ask.enabled` (the server has `GEMINI_API_KEY`). The app records
up to `max_seconds`, stopping after a pause.

```json
{ "audio": "<base64>", "audio_type": "audio/webm;codecs=opus", "session_id": "anon-uuid" }
```

`audio_type` is what `MediaRecorder` reports: WebM, OGG, MP4/M4A (Safari), AAC, MP3 or WAV, at most
1 MB. Instead of `audio`, `text` (1–200 characters) can be sent, e.g. for tests. Response:

```json
{
  "heard": "Get me home, avoid the bar strip",
  "intent": "walk",
  "emergency": false,
  "origin": null,
  "destination": { "kind": "home" },
  "stops": [],
  "departure": null,
  "weights": { "bars": 3 },
  "weight_adjustments": {},
  "route": null,
  "panel": null,
  "mode": null,
  "preference_scope": "trip",
  "cycling_preferences": {},
  "cycling_adjustments": {},
  "layers": {},
  "map_type": null,
  "theme": null,
  "trip_action": null
}
```

- `heard`: what the person said, as Gemini heard it (at most 200 characters; `""` if no one spoke). The
  app shows it so people can tell when they were misheard.
- `intent`: `walk` for a trip request, `control` for an app-only command, `other` for unsupported requests,
  or `unclear` when the request has no usable command.
- `emergency`: the person says they are in danger right now. The app then shows "call 911" first,
  whatever the intent.
- Places are `{ "kind": "current_location" }`, `{ "kind": "home" }` or `{ "kind": "place", "query": "..." }`,
  or `null` when not named. The app looks up `query` with Google Places; home lives only on the device,
  so the server never sees where it is. At most 5 `stops`.
- `departure`: `{ "mode": "now" }`, `{ "mode": "at", "date": "2026-11-13", "time": "23:00" }` (Toronto wall
  time, within the next 7 days) or `null`.
- `weights`: only the walking comfort factors the request asks about, 0–3. `preference_scope` is `trip` or
  `saved`; saved changes update the user's existing device/account preference storage.
- `weight_adjustments`: relative `increase`/`decrease` requests; the app changes one walking preference step,
  within its configured range.
- `route`: `fastest`, `balanced`, `comfort` or `null`.
- `panel`: a supported app panel/page (`preferences`, `buddy`, `avoid_places`, `home`, `account`, `about`, `layers`,
  `directions`, `route_details`, `study`, `planner`, `privacy`, `terms`) or `null`.
- `mode`: `walking`, `cycling` or `null`; cycling preference values are the existing 0/25/60/100 levels.
- `cycling_adjustments`: relative changes move a cycling setting by one existing UI level.
- `layers`: requested visibility changes for streetlights, businesses, police/hospitals and heatmap.
- `map_type` and `theme`: requested map style and app theme, or `null`.
- `trip_action`: `swap`, `clear` or `null`.

The model fills a fixed JSON schema and the server checks every field; apart from `heard`, the app
never shows model text. Recordings and text are never stored or logged. A request in an unsupported
format, too large or not base64 is refused (`422`) before Gemini and without counting toward the limits. Limits: 20 requests per `session_id` per hour and
`ASK_PER_DAY` (default 500) in all per day, reset at midnight and on restart → `429`. Not configured →
`503`; Gemini unavailable or no usable reply → `502`. Each error has a `detail` to show as is.

## `GET /layers/lighting`

```json
{
  "points": [[-80.49, 43.45], ...],
  "radius_m": 25,
  "counts": { "kitchener": 14000, "osm": 3000, "survey": 0 }
}
```

`points` are `[lng, lat]` light-pole positions. Draw each pole with a lit circle of `radius_m`
metres around it (the same radius routing uses). Places without poles get no special styling.

## `GET /layers/businesses?time=<iso>`

`{ "businesses": [Business], "time": "<iso>" }` — every POI in the study area with `open` evaluated at `time` (default now).

## `GET /layers/help?time=<iso>`

`{ "places": [Business], "time": "<iso>" }` — police stations (`category: "police"`) and hospitals
(`"hospital"`) in the service area, with `open` from OSM hours at `time` (default now; usually
`null`: few list hours, and police front counters are not open 24/7). The places don't depend on
`time`, so the app fetches them once. Places mis-tagged in OSM or not somewhere to go for help are
left out (`HELP_EXCLUDE` in `backend/safepath/config.py`), as are any outside the service area.
This is applied when the API loads the feature store too, so it takes effect without a rebuild.
The map shows them only when the user turns the layer on.

A route's `help_places` lists the ones within `help_near_m` (`/config`) of it, in the order you pass them, with
`passes_at` and `distance_m` (metres from the route). The app shows that list only while the
"Near police or hospital" preference is on.

## `POST /feedback/route`

```json
{ "request_id": "b2f1…", "route_kind": "comfort", "rating": 4, "comment": "optional", "session_id": "anon-uuid" }
```

→ `201 { "ok": true, "id": "…" }`. `rating` is 1–5.

## `POST /feedback/segment`

```json
{
  "segment_id": "123456-789012",
  "category": "poor_lighting",
  "observed_at": "2026-10-28T23:10:00-04:00",
  "comment": "optional",
  "session_id": "anon-uuid"
}
```

Send either `segment_id` (a street tapped on the map) or `location: {lat, lng}` (where the person
is, for reporting while walking). A `location` is matched to the nearest street within 50 m, or
422 if there's none; it is kept, rounded to about 10 m (4 decimal places), to group reports made
near each other (see [Recent reports](#recent-reports)).

→ `201 { "ok": true, "id": "…", "segment_id": "123456-789012", "name": "King Street North" }`
(the street the report was saved on; `name` is null for unnamed paths). Shared reports are never
shown individually. They affect routing in two ways:

- Long term: once 3 different sessions have reported a street, with a 30-day half-life.
- Short term ([Recent reports](#recent-reports)): once 2 different sessions report nearby within 2 hours.

### Recent reports

Reports from at least 2 different sessions within 150 m and 2 hours of each other make a *recent
area*, which lasts 6 hours after its latest report (and doesn't count before its first). A
session counts once however many reports it sends, so one report, or one session reporting twice,
changes nothing for anyone else. Sessions are anonymous ids chosen by the app, so this can't stop
someone deliberately sending reports under several ids; a limit on reports (#6) is the follow-up. A
report's time is `observed_at` (never later than when it was sent), so a report about last week
counts only towards the long-term rule. Map reports count at the middle of their street.

Streets within 75 m of an area's centre get a small `reports` penalty while the area lasts (judged
at the time the walker reaches them), so balanced and comfort keep away from it a little, and
routes that still pass it list it in `reported_areas`. Fastest never changes. The API reloads
reports at most once a minute (on the next `/route`), so a new report affects routes within about a
minute; if that fails, routing carries on with the reports it had. Before the location migration is
run, location reports are saved without their location. The numbers live in `backend/safepath/config.py` (`RECENT_REPORT_*`), and every
category currently counts the same (`RECENT_REPORT_CATEGORY_WEIGHT`).

## User study

- `GET /study/trips` → `{ "trips": [{ "id": "t01", "label": "DC → Uptown", "origin": {...}, "destination": {...}, "departure_time": "..." }] }`
- `POST /study/response`

```json
{
  "participant_id": "P07",
  "trip_id": "t01",
  "option_a": "comfort",
  "option_b": "fastest",
  "choice": "a",
  "reason": "Busier street",
  "request_id": "b2f1…"
}
```

→ `201 { "ok": true, "id": "…" }`.

## `GET /health`

`{ "ok": true, "segments": 41234, "pois": 1820, "lamps": 9120, "data_built_at": "..." }`


### Personal places to avoid

`POST /route` accepts optional `avoid_places: [{lat, lng}, ...]` (maximum 20).
These coordinates are request-scoped and are not stored in feedback or account data.
The fastest route ignores the list. Balanced and comfort exclude every street polyline within
200 metres of any listed point, with a 1 m numerical margin. This applies to every leg and to
both the original and snapped start, destination and waypoints. A spatial index checks full
street geometries; it is built once when the feature store loads and reused without mutating the shared graph.

If a compliant journey is impossible, the response retains fastest and omits the constrained
options rather than silently violating the buffer. `unavailable_routes` contains `{kind, reason}`
for each omitted option. `avoidance: {radius_m: 200, clearance_m: 201, places: [...]}` echoes the applied policy and request,
so clients can detect older backends that ignore avoidance. Successful `routes` remain ordered
fastest, balanced, comfort. Buffers are measured from the saved coordinate, not a building boundary.
The frontend keeps the list on this device, independently of account comfort-weight syncing.


### Areas to avoid on one trip

`POST /route` also accepts optional `avoid_areas: [{lat, lng}, ...]` (maximum 5): spots to keep
away from on this trip only, such as a reported area ("Reroute around it") or the spot someone just
reported. Unlike `avoid_places` they aren't forbidden: balanced and comfort count streets within
75 m as 5 times longer, so a route may start or end inside one (it leaves the shortest way) and goes
through only when there's no reasonable way round. Fastest ignores them. Clients can tell there was
no way round when the chosen route still lists the area in `reported_areas`.

`GET /config` supplies `avoidance: {radius_m, clearance_m, max_places, area_radius_m, max_areas}`. Routing, map circles,
mock routing and response validation use this policy; the current defaults are 200 m, a 201 m
conservative clearance, and 20 places. The constants live in `backend/safepath/config.py`.
The browser keeps one fallback policy for older configuration responses and offline mocks.
Saved list labels are user-entered text or "Avoided place", never copied from a search result.
Legacy unmarked labels are replaced with that generic label on load without losing coordinates.

Building-lock integration follows Enzo's `e7403cb` implementation: actual corridor entry/exit
times are checked and an all-outdoor route is attempted when retries run out. Personal exclusions
are applied inside `route_around_buildings`, including its outdoor and weighted indoor fallbacks.
The building fallback may relax uncertain building access but can never relax a personal exclusion.
Fastest follows the shared building-access rules while ignoring the personal list.

### Cycling alternatives

`POST /cycling/route` calls the existing cycling comfort engine. Example body:

```json
{
  "origin": {"lat": 43.472, "lng": -80.544},
  "destination": {"lat": 43.465, "lng": -80.522},
  "preferences": {
    "traffic_avoidance": 60,
    "infrastructure_preference": 75,
    "high_speed_avoidance": 60,
    "residential_preference": 50,
    "lighting": 60,
    "businesses": 25,
    "route_directness": 50
  },
  "departure_time": null,
  "waypoints": []
}
```

Preferences are integers from 0 to 100. The response contains `mode: "cycling"`,
`request_id`, the requested `departure_time`, and the engine's three `routes`
(`fastest`, `balanced`, `comfort`), including route coordinates, estimated times,
distances, segment comfort scores, infrastructure/traffic statistics, explanations,
warnings and `same_as` aliases. Walking streetlight and business metrics are absent.
Cycling uses the selected Toronto-local departure for civil daylight/twilight/darkness and
business hours at estimated pass times. Naive datetimes mean Toronto time (first occurrence
of an ambiguous fall-back hour); nonexistent spring-forward local times are rejected.
Offset-aware datetimes identify an exact instant. Elapsed riding time advances in UTC.
Riding remains estimated at 15 km/h; AADT and posted vehicle speeds are static evidence.
The frontend keeps `route_directness=50` internal; the six visible preferences use 0/25/60/100.

The frontend derives concise card comparisons from route statistics; the backend retains
the detailed `reason` without a duplicate summary builder. Each route adds `time_aware` statistics: departure/arrival,
dark/twilight/daylight shares, lighting evidence and unknown-coverage shares, distinct
expected-open and unknown-hours business counts, and limitations. Detailed `reason` and
warnings remain available. If attribution is unavailable, `time_aware` is null and warnings
explicitly say those factors were not scored. Streetlight proximity is not guaranteed
illumination; business proximity does not establish direct access. The shared opening-hours
model has 15-minute resolution and honors supported Ontario PH overrides.

Spatial attribution reuses the walking store, cached per exact cycling edge. Candidate
searches use bounded temporal refinement; final comparisons evaluate actual candidate
traversal times. This is an approximate candidate search, not guaranteed globally optimal
time-dependent routing. See [cycling comfort](CYCLING_COMFORT.md#time-aware-cycling-integration).

`avoid_places: [{lat, lng}, ...]` (maximum 20) works as for walking (see
[Personal places to avoid](#personal-places-to-avoid)): balanced and comfort leave out every cycling edge
whose geometry comes within 201 m of a place, and Fastest ignores the list. Their detour limits count
from the quickest route that keeps clear. The start and destination, as requested and as snapped, and
the unverified connectors between them must keep clear too; when they don't, or no route does, the
response has Fastest only, with `unavailable_routes` saying why. Every response echoes `avoidance`.
The frontend sends the field only when the list isn't empty.

Nonempty `waypoints` return 422 with a clear single-destination limitation; stops
are never silently dropped. Invalid input and unreachable trips also return 422. A start
or destination outside the cycling area, or too far from a cycling street, gets the same
`code`/`point` body and wording as walking ([Route errors](#route-errors)).
Initializing or unavailable cycling data returns 503. `GET /cycling/status` reports
`not_started`, `initializing`, `ready` or `unavailable`; `POST /cycling/retry` retries
a failed initialization without duplicating an active load. Walking remains on `/route`.
