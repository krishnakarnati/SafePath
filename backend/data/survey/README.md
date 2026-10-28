# Field survey data

`observations.csv` is read by `python -m pipeline.build` (rows override OSM where noted).
One row per observation, each with local time and GPS:

| column         | meaning |
|----------------|---------|
| `observed_at`  | ISO time with offset, e.g. `2026-11-13T23:10:00-05:00` |
| `surveyor`     | initials |
| `lat`, `lng`   | WGS84 position |
| `kind`         | see below |
| `rating`       | 1–5 using the rubric below (where the kind needs one) |
| `poi_osm_id`   | e.g. `node/123456` — for business rows (see `checklist.csv`) |
| `opening_hours`| posted hours in OSM syntax, from the storefront or the business's own site only — never copied from Google Maps |
| `notes`        | free text |

`kind` values and how the build uses them:

- `lighting` — rate the stretch of street you're standing on (rating required). Overrides the segment's lighting score.
- `dark_spot` — a specific dark place (treated as lighting rating 1).
- `streetlight` — a lamp missing from municipal/OSM data (added to the lamp layer).
- `business_hours` — posted hours for `poi_osm_id` (overrides OSM hours).
- `business_open` — was `poi_osm_id` actually open at `observed_at`? (`notes`: `open`/`closed`; used to measure OSM accuracy).
- `activity`, `sidewalk`, `winter` — rating 1–5; stored for validation, not yet used in routing.

Also enter daytime business/hours checks directly into OSM with StreetComplete or Every Door.

## Lighting rubric (draft — agree as a team before the pilot corridor)

| rating | definition |
|--------|------------|
| 5 | Continuous light; you can read a phone screen and see faces 20 m away anywhere on the stretch |
| 4 | Lamps on both sides or closely spaced; only brief, small shadows |
| 3 | Lamps present but gaps between pools of light; faces visible only near lamps |
| 2 | Few lamps, long dark gaps; you rely on light from buildings or traffic |
| 1 | Effectively unlit |

Reference for the night-walk method: METRAC community safety audit.

Licensing: City of Waterloo datasets and StreetLight pedestrian counts from the UW Geospatial
Centre are for UW academic use only — use them to validate, never in this file or the public app.
