# Cycling comfort alternatives (Step 6)

Cycling alternatives use the existing graph, snapping, legal-access handling and exact edge reconstruction. The unified frontend and `/cycling/route` expose them. Walking and bicycle access rules remain unchanged; no Supabase changes are included.

## Profiles and preferences

Identifiers follow walking: `fastest`, `balanced`, `comfort`, with display labels **Fastest**, **Balanced**, **Most comfortable**. Responses declare `default_route_kinds=["fastest","comfort"]` and `optional_route_kinds=["balanced"]` in the unified directions UI.

| Preference | Default | Meaning at higher values |
|---|---:|---|
| `traffic_avoidance` | 60 | Stronger avoidance of reported traffic / disclosed class proxies |
| `infrastructure_preference` | 75 | Stronger preference for supported cycling facilities |
| `high_speed_avoidance` | 60 | Stronger avoidance of high posted vehicle speeds / class proxies |
| `residential_preference` | 50 | Stronger preference for residential/living streets |
| `lighting` | 60 | Prefer supported lighting evidence during dark portions |
| `businesses` | 25 | Prefer nearby businesses expected open at pass time |
| `route_directness` | 50 | Willingness to accept a larger bounded time detour |

Values must be **integers 0–100**. Booleans, strings, fractions, nulls, out-of-range values and unknown preference keys are rejected. Preferences do not change the Fastest path. Setting all six comfort factors to zero produces time-only routing.

Fastest minimizes **estimated** cycling time using a fixed **15 km/h** riding assumption. Incomplete surface/grade information and absent locally calibrated bicycle speeds do not justify a more detailed time model. Posted car speed limits are never used as bicycle speeds. Existing off-network distances are estimated separately at **1.4 m/s walking speed**, disclosed as unverified connectors. Identical requested coordinates have zero trip duration.

## Explicit comfort model

For each exact directed edge, let `t=length_m/(15/3.6)` and `w=preference/100`. The normalized preference-weighted stress is:

```text
S = 0.6 × max(w_traffic × T, w_speed × V, w_residential × R)
    + 0.4 × w_infrastructure × I
cost = t × (1 + λ × S)
```

Fastest uses `λ=0`, Balanced `λ=1`, Most comfortable `λ=3`. Correlated motor-road factors use a maximum rather than three additive penalties. All costs are finite and nonnegative. Original edge lengths/weights, topology, one-way rules, contraflow permissions and endpoint-only access are not overwritten.

`T=clamp(reported_AADT/20000,0,1)` only for finite nonnegative AADT identified as an official reported AADT by Step 4, with a source. This is not independent proof of a measured count. `V=clamp((posted_kmh-30)/50,0,1)` only when a normalized limit is known. Otherwise separately labelled class stress proxies apply:

| OSM class | Traffic proxy | Speed proxy |
|---|---:|---:|
| motorway / trunk | 1 / .95 | 1 / 1 |
| primary / secondary | .85 / .70 | .80 / .65 |
| tertiary / unclassified | .50 / .45 | .40 / .40 |
| residential / living_street | .25 / .10 | .25 / .05 |
| service / track | .30 / .25 | .20 / .20 |
| cycleway | .05 | .05 |
| path / footway / pedestrian | .10 | .05 |
| other / unknown | .60 | .60 |

These numbers are **stress proxies**, not invented counts or km/h limits. `R` is 0 for residential/living streets, .15 for service, .05 for supported OSM cycleways/paths, .4 for tertiary, .7 for major roads (motorway/trunk/primary/secondary), and .5 otherwise. Confirmed protected/dedicated coverage fraction `d` reduces these three motor-environment penalties by `1−.85d`; a separate cycleway is not classified as an adjacent arterial merely due to proximity.

Infrastructure quality is an explicit modeling policy, not a municipal safety rating:

| Confirmed type | Quality |
|---|---:|
| Protected bicycle lane | 1.00 |
| Cycle track | .95 |
| Multi-use pathway | .75 |
| Buffered bicycle lane | .65 |
| Painted bicycle lane | .45 |
| Other bicycle facility | .25 |
| Shared roadway / signed route | .15 |

Only high-confidence municipal intervals with explicit directional evidence contribute. Partial lengths are integrated proportionally, duplicate intervals are merged, and conflicting classifications contribute no confirmed benefit on their overlapping portions. Unconfirmed or absent coverage retains a conservative unknown penalty; it is not asserted to have no infrastructure. `I=1−integrated_quality`.

Separate OSM evidence supports quality .95 for `highway=cycleway`, or .75 for path/footway/pedestrian with explicit `bicycle=yes/designated/official`. On-road `cycleway`, `cycleway:both`, `cycleway:right` and `cycleway:left` tags also earn their applicable facility quality: painted lane .45, explicitly buffered lane .65, track .95, protected lane 1, shared lane/busway .15. Track/protected tags contribute protected/dedicated coverage; painted/buffered/shared lanes do not acquire physical-separation credit.

Roadside evidence is checked against the edge's original OSM-way direction using KWC's right-hand traffic rules, general one-way flow (including reverse one-way and roundabouts), and explicit cycleway direction overrides. Side-specific `no` or `separate` overrides generic tags; a separate mapped path is not credited to the road. Explicit bidirectional or contraflow facilities may serve the opposite direction; an ordinary right-side lane on a two-way road does not. See the [OSM cycleway definitions](https://wiki.openstreetmap.org/wiki/Key:cycleway) and [cycleway direction conventions](https://wiki.openstreetmap.org/wiki/Key:cycleway:right:oneway).

Legal riding direction remains governed by the existing graph. These are OSM-supported facilities, not fabricated municipal confirmations. Higher-quality confirmed municipal evidence can improve the relevant portion without double-counting existing OSM coverage. Lane credit does not turn a major road into a residential street.

**All current Step 5 municipal matches have unknown direction. Their confirmed directional benefit and confirmed municipal route coverage therefore remain zero.** Current real-route infrastructure shares below come from the separate OSM evidence. Ambiguous, unknown-direction and unmatched data remain disclosed. Missing AADT is not zero traffic; unknown posted speed remains unknown in reported metrics.

## Detour bounds and computation

Fastest is calculated first and its snaps are held fixed for every alternative. Let `F` be its total estimated duration and `d=route_directness/100`:

```text
Balanced allowed extra seconds = d × min(0.30 × F, 600)
Comfort allowed extra seconds  = d × min(0.60 × F, 900)
```

At defaults, these are at most 15% / 5 minutes and 30% / 7.5 minutes. At directness 0, no extra time is permitted. `CyclingComfortPolicy` validates and allows configuring speeds, profile weights, ratios and absolute caps.

At most five extra weighted SciPy Dijkstra searches use default scales `.25, .5, 1, 1.5, 3`, sharing one candidate pool with Fastest. Each profile selects its lowest-cost candidate **after explicit duration filtering**. If an aggressive candidate is too long, an intermediate candidate or Fastest is retained. This bounded candidate strategy guarantees the returned time caps, but does not exhaustively solve resource-constrained shortest paths or guarantee the globally best comfort route within a cap. Identical alternatives are returned honestly with `same_as`.

Numeric components and directed-pair/parallel-edge groups are compiled once from ordered SQLite scans. No SQL lookup, download, geometric rematching or graph loading occurs during Dijkstra. Component caching is invalidated by router identity and local graph/source/cache signatures; Step 4/5 readers verify snapshot identities during compilation. Request-local weighted router views reuse original geometry/access reconstruction and never mutate the shared router. Preload the engine before the demo to avoid cold loading on the first interaction.

## Backend invocation and response

```python
import json
from pipeline.cycling_route import LOCATIONS
from safepath.cycling_comfort import calculate_cycling_alternatives, get_cycling_comfort_router
from safepath.cycling_comfort_model import CyclingPreferences

engine = get_cycling_comfort_router()  # Explicit local prewarming; no downloads.
places = json.loads(LOCATIONS.read_text())["locations"]
response = calculate_cycling_alternatives(
    places["uw"], places["uptown"],
    CyclingPreferences(infrastructure_preference=90, route_directness=50), engine=engine,
)
```

Each route includes walking-compatible common names (`kind`, `same_as`, `geometry` coordinate array, `distance_m`, `duration_s`, `comfort_score`, `reason`, `main_streets`, `segments`). It also retains `geojson_geometry`, ordered exact `edges` with `(u,v,key)` and cycling IDs, node IDs, snaps, network/connector distances and estimated times, extra time/distance, explicit detour caps, modeled stress exposure and cycling-specific segment penalties. Cycling does not invent walking business/lighting metrics; Step 7 must use cycling-aware response types.

Coverage metrics use **network distance**, excluding unverified connectors. They distinguish combined OSM/confirmed-municipal infrastructure, confirmed municipal coverage, protected lanes/bicycle-permitted paths, major roads, unconfirmed municipal coverage, known road class/AADT/speed shares and proxy shares. Reported AADT means are distance-weighted over known observations only; no repeated road totals are summed into fictitious corridor traffic counts. Unknown means are `None`. Warnings preserve observation-method uncertainty, unknown infrastructure, source gaps, access/turn-restriction limitations and connector disclosure.

Reasons compare actual differences against Fastest, mentioning only meaningful extra time, additional supported protected lanes/paths or avoided major-road length, and keeping clear of places to avoid when Fastest doesn't. Identical routes say no better modeled option was found within the cap. Scores describe modeled comfort **for these preferences**, not objective safety.

Run from the repository root using bash (Steps 4/5 local caches must already exist):

```bash
cd backend
uv sync --frozen --extra pipeline
uv run python -m pipeline.cycling_alternatives --validate-kwc
uv run python -m pipeline.cycling_route --validate-kwc
uv run python -m pytest -q
uv run ruff check .
```

For a custom request use `--origin LAT LNG --destination LAT LNG`, optionally `--preferences path/to/preferences.json` and `--output path/to/result.json`. Validation uses cached verified public landmarks, not new geocoding. Full results, geometry, coverage, warnings and timing samples are saved in Git-ignored `backend/data/processed/cycling_comfort/validation.json`.

## Actual KWC validation

Validated 2026-11-21 with default preferences. Estimated times include walking-speed connector estimates. Infrastructure percentages are supported OSM coverage in this snapshot; confirmed directional municipal coverage is zero throughout.

| Journey | Profile | Network km | Est. min | Comfort (0–1) | Infrastructure | Extra seconds |
|---|---|---:|---:|---:|---:|---:|
| UW → Uptown | Fastest | 2.468 | 10.08 | 0.810 | 72.9% | 0.0 |
| UW → Uptown | Balanced | 2.503 | 10.22 | 0.875 | 80.8% | 8.5 |
| UW → Uptown | Most comfortable | 2.503 | 10.22 | 0.875 | 80.8% | 8.5 |
| Kitchener Hall → Victoria Park | Fastest | 1.072 | 4.82 | 0.714 | 67.5% | 0.0 |
| Kitchener Hall → Victoria Park | Balanced | 1.082 | 4.86 | 0.797 | 84.3% | 2.5 |
| Kitchener Hall → Victoria Park | Most comfortable | 1.090 | 4.89 | 0.804 | 85.1% | 4.2 |
| Galt → Preston Library | Fastest | 6.061 | 25.05 | 0.466 | 24.4% | 0.0 |
| Galt → Preston Library | Balanced | 6.239 | 25.76 | 0.526 | 28.1% | 42.6 |
| Galt → Preston Library | Most comfortable | 6.267 | 25.87 | 0.532 | 28.0% | 49.4 |
| Uptown → Kitchener Hall | Fastest | 3.351 | 13.89 | 0.912 | 87.1% | 0.0 |
| Uptown → Kitchener Hall | Balanced | 3.399 | 14.08 | 0.936 | 90.0% | 11.4 |
| Uptown → Kitchener Hall | Most comfortable | 3.399 | 14.08 | 0.936 | 90.0% | 11.4 |
| Kitchener → Galt | Fastest | 20.274 | 81.86 | 0.528 | 10.9% | 0.0 |
| Kitchener → Galt | Balanced | 20.769 | 83.84 | 0.677 | 46.6% | 118.8 |
| Kitchener → Galt | Most comfortable | 21.665 | 87.42 | 0.757 | 59.7% | 333.7 |
| UW fragment → Uptown | Fastest | 2.085 | 8.96 | 0.853 | 72.5% | 0.0 |
| UW fragment → Uptown | Balanced | 2.103 | 9.03 | 0.865 | 75.3% | 4.6 |
| UW fragment → Uptown | Most comfortable | 2.103 | 9.03 | 0.865 | 75.3% | 4.6 |

All 18 alternatives respected their detour caps. Balanced and Most comfortable share a path for UW/Uptown, Uptown/Kitchener Hall and the UW fragment trip; all three profiles differ on the other three trips. The existing fragment fallback is disclosed and reused across profiles.

Warm three-profile generation: median **268.4 ms** across trips, with trip medians **235.7–381.1 ms** (three repeats each). Cold graph and component compilation took **28.93 s** on this machine. These are local measurements, not production guarantees.

**596 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** The deterministic tests cover preferences, all factors, missing observations, unknown directions, partial and overlapping evidence, OSM/municipal overlays, parallel-edge choices, bounded intermediate candidates, one-way/contraflow/endpoint access, disconnected fragments, metrics, explanations, unchanged distance routing, bulk loading, cache reuse and imports without the optional pipeline packages. An additional 32 regression cases cover on-road OSM lane/track/buffer direction, explicit overrides, return-leg/hairpin geometry, conflicting local headings, and time rounding/singular/plural wording.

Existing six-trip shortest-distance validation retained identical distances, snaps, edge counts and complete exported GeoJSON against the Step 4/5 baseline. The authoritative graph content hash is unchanged. Walking tests remain green; no walking code was edited.

Every real trip has incomplete AADT and posted-speed coverage and unverified off-network connectors. Reported traffic collection methods are not verified as measured counts. Facility direction is missing from current municipal data; OSM evidence and class proxies therefore materially influence results. Fixed-speed estimates omit grades, signals, congestion, dismount delays and calibrated surface effects. Turn restrictions are still not enforced. Source completeness and heuristic municipal matching remain limitations. Cold loading needs prewarming; deployment still needs local graph/attribute artifacts and suitable memory.

The backend is ready for Step 7 integration with these explicit limitations. Step 7 UI work and public cycling endpoints have not been started.


## Time-aware cycling integration

Preferences now show six walking-style controls, followed by the existing Done/Reset
behavior. Off/A little/Some/A lot map to 0/25/60/100; UI defaults are 60/100/60/60/60/25.
The backend's original static defaults remain backward-compatible. Detour willingness
is hidden and fixed at `route_directness=50` by the UI. Departure controls are shared,
without a visible heading or obsolete time-independent disclaimer. Cards show a short
comparison; Details contains scores, useful route-specific reasons, timing and coverage.
Backend diagnostic arrays remain intact for developers and are not rendered in the UI.
Only approved access notices appear: check the start/end for a connector over 50 m or a
reachability fallback, and check permission when an endpoint-only access road is used.
Routine small offsets and general methodology warnings stay out of navigation results.

`CyclingTemporal` reuses the loaded walking snapshot, including Kitchener municipal
poles, OSM/survey lighting, OSM businesses and surveyed hours. Five samples of a cycling
edge must be within 3 m of the same walking segment to transfer evidence. This deliberately
leaves many parallel/separate paths unknown. Separate-path and carriageway classes
cannot transfer evidence to each other even inside that tolerance. Explicit OSM `lit=yes/no` is also evidence.
No matching changes the graph. Business associations reuse walking links, require proximity
within 20 m, and assign each POI to one physical cycling edge with its legal directions.
Each business is counted once when open, not once per overlapping buffer. Direct access
is not asserted. Missing/unsupported hours are never confirmed open.

For static stress S, lighting strength L=.25*lighting/100, business strength B=.20*businesses/100:

```text
S_time = (S + L * dark_fraction * lighting_penalty + B * business_penalty)
         / (1 + L * dark_fraction + B)
```

Lighting penalty for positive evidence is `0.5 * (1 - evidence_fraction)`, below
neutral 0.5 for unknown coverage. Explicit OSM `lit=no` remains 1;
no recorded poles is not known darkness. Business penalty is 1 minus min(open_count,3)/3.
Off removes its term. Costs remain `edge_seconds*(1+profile_scale*S_time)`, finite and
nonnegative. Lighting has no daytime contribution, and reported AADT is never interpreted
as hourly congestion. Existing profile scales and detour caps are retained.

An origin distance field supplies initial arrival estimates. Each of five existing cost
scales receives up to three refinements using actual candidate pass times. All candidates
are then scored at their own UTC elapsed times, including the origin connector. Selection
uses these actual-time scores and original detour limits. This bounded search may miss a
global optimum; it does not claim exact time-dependent shortest-path optimality.
Dawn/dusk overlap is integrated over whole edges; daylight and twilight are reported separately.
Business encounters use projected positions on edges and existing 15-minute Toronto weekly
hours with supported Ontario holiday overrides. UTC elapsed time handles midnight and DST.

Prepare/validate locally, from `backend`:

```bash
uv run python -m pipeline.cycling_time
uv run python -m pipeline.cycling_time --validate-kwc
uv run pytest
uv run ruff check .
```

From `frontend`: `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`.
The temporal NPZ cache and validation reports stay under gitignored `backend/data/processed`.
Cache identity includes code, cycling graph content and walking geometry/evidence/POIs.
Stale or corrupt derivatives rebuild locally; routing never fetches data. The API prewarms
this cache with the existing walking store, avoiding a second feature-store load.

Validation on the existing snapshot covered 40 cases across five representative KWC trips
(day, evening, after dark, late night, and lighting/business Off/high). Warm median was
about 473 ms. Cambridge showed a day/night and lighting-dependent path change;
Kitchener–Galt changed with both lighting and business settings. Other trips may retain
the same geometry. About 74% of UW–Uptown and 67% of Kitchener–Galt comfort-route length
had unknown lighting evidence in these checks. These are gaps, not proof of unlit streets.
All 40 cases respected detour limits. Synthetic tests cover opening/closing, unknown hours,
civil daylight transitions, midnight, both DST changes, PH overrides and cache reuse.
Native Google Maps appearance and touch layout still need manual browser confirmation.
