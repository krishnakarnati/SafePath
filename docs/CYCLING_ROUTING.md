# Basic cycling routing — Step 3B

This backend-only module calculates minimum-distance routes on the real Step 3A Kitchener–Waterloo–Cambridge cycling graph. It adds no public endpoint, frontend, comfort weights, traffic data, municipal-infrastructure matching or database operations. Pedestrian routing is unchanged.

## Implementation and prerequisites

Files added:

- `backend/safepath/cycling_router.py`: coordinate validation, graph validation/indexing, snapping, directed distance queries, route reconstruction and process-local cache reuse.
- `backend/safepath/cycling_cache.py`: streaming reader for the existing Step 3A OSMnx GraphML format. It avoids materializing the entire XML tree, preserves attributes and edge keys, and rejects unsupported/default/nested structures, duplicate IDs, undirected graphs and dangling edges.
- `backend/pipeline/cycling_route.py`: single-route CLI, explicit location verification and real KWC validation/performance runner.
- `backend/tests/test_cycling_router.py`: offline deterministic tests, including comparison with independent NetworkX distance results.

Step 3A was verified against the actual cache, not assumed complete. The input contains **186,381 nodes and 380,147 directed arcs**. Shared Step 3A validation checks source access/direction rules, IDs, geometry, geodesic lengths, boundaries and connectivity once per load. The full graph-content hash from the new streaming reader matches the previously validated native OSMnx reader exactly:

```text
218a8bd6c2c098866ac2dde448bd32a863766096144468be52e7460b51ce7856
```

See [CYCLING_NETWORK.md](CYCLING_NETWORK.md) for acquisition, access assumptions, the 500 m municipal-union buffer, source attribution and retained disconnected components. The graph is usable for basic routing but has known access-data gaps; none was repaired by inventing a connection or granting missing bicycle permission.

The walking router uses SciPy Dijkstra over its feature store. Its store is symmetric and its reconstruction assumes one segment per pair, so reusing that wrapper would lose cycling direction/parallel-edge semantics. Cycling reuses SciPy, the project's WGS84/UTM17N conventions, and Step 3A loading/validation utilities, with a separate directed index. No walking refactor was needed.

## Algorithm and exact edge identity

1. Validate the graph once, retain all directed Edge records and compact them into reusable routing arrays/records. Repeated raw way tags share storage. The temporary NetworkX loader graph is released after compilation.
2. Assign node rows in sorted OSM-ID order. For each **ordered** node pair select the shortest permitted edge, breaking equal-edge ties by stable cycling ID/key. Construct a directed SciPy CSR matrix with one entry per pair, preventing CSR duplicate summation from adding parallel-edge lengths together.
3. Run [`scipy.sparse.csgraph.dijkstra`](https://docs.scipy.org/doc/scipy/reference/generated/scipy.sparse.csgraph.dijkstra.html) with `directed=True`, positive distance weights and a single origin. Reconstruct predecessor nodes, then resolve each hop to the exact selected `(u, v, key, cycling_edge_id)` record.
4. Recheck the selected edges against Step 3A bicycle-access rules. Assemble their actual geometry, checking orientation and exact endpoint continuity. Preserve curves and intermediate vertices, removing only consecutive duplicate positions. Never draw a replacement chord for a curved edge or insert a segment across a gap.

All parallel records remain available even when the distance-only CSR chooses a minimum. Bicycle contraflow is usable only when Step 3A contains the corresponding permitted reverse arc. A general one-way road is never automatically made bidirectional. Invalid/missing/nonpositive/nonfinite/inconsistent lengths fail validation rather than being clamped into apparently usable weights.

Results are deterministic for unchanged input and the tested Python/library environment. SciPy does not promise the same equal-cost *whole path* across library versions; engine versions and graph provenance are returned. No travel time, elevation, traffic or comfort score is invented.

## Coordinate formats and node snapping

Python input is **`(latitude, longitude)`**, `Coordinate(lat, lng)`, or **`{"lat": ..., "lng": ...}`**. OSM node x/y and GeoJSON are **longitude, latitude**. Values must be finite real numbers in geographic ranges; booleans, strings, missing fields and malformed pairs are rejected. Coverage is the actual three-city union plus its documented 500 m buffer, not a rectangular approximation.

This is an explicitly **node-based baseline**, matching the existing walking architecture. Step 3A retains intermediate OSM shape nodes, so candidates are more frequent than intersections alone. Edge snapping would require virtual directed-edge splitting, partial curved geometries and direction-aware same-edge cases; it is deferred rather than approximated with illegal links.

- A reusable UTM17N KD-tree selects the nearest retained OSM node. Reported snap distances are WGS84 geodesic metres.
- The default maximum is **150 m**, configurable per call via `max_snap_m` and via CLI `--max-snap-m`. The actual nearest node is retained; exceeding the limit is an explicit error.
- Report up to four nearby node candidates within 5 m of the nearest projected distance, from the eight nearest nodes examined. Their weak-component labels expose possible ambiguity. This is diagnostic, not an assertion that any alternative is accessible from the input.
- No automatic snap to the largest component or a farther reachable road. A nearby disconnected trail, opposite carriageway or grade-separated path is never connected by proximity. Weak components distinguish disconnection from failure to find a route in the requested direction.
- Node snapping can miss a long edge whose endpoints are far away, select the wrong road side/level, add a detour, or choose a tiny disconnected fragment. A suitable connected node does not establish a legal way to reach it from a building entrance or across a river/fence.

**Connector distances are unverified distances, not cycling infrastructure.** `network_distance_m` is the sum of traversed graph-edge lengths. `connector_distance_m` is the sum of origin/destination straight-line geodesic snap distances; `distance_m` is their sum. Only the network portion appears in route geometry. The objective minimizes network distance between these fixed snaps; this is not a claim of the shortest legal route between arbitrary exact building points.

Identical requested coordinates produce no trip: zero network/connector/total distance, no edges, and a GeoJSON Point at the snapped node; actual snap diagnostics are still returned. Distinct requested coordinates that snap to the same node also return a Point and no network edges, but include both unverified connector distances. No invalid zero-length LineString is returned.

## Python interface and result

```python
from safepath.cycling_router import calculate_cycling_route, get_cycling_router

# Load and validate once, preferably before accepting future interactive requests.
router = get_cycling_router()
route = calculate_cycling_route(
    {"lat": 43.4641863, "lng": -80.5228034},
    {"lat": 43.4516223, "lng": -80.4921882},
    router=router,
    max_snap_m=150,
)
```

Supplying `router` explicitly reuses that instance; omitting it uses the process-local cache. The first load is serialized to avoid duplicate expensive concurrent initialization. Subsequent calls check graph/boundary file sizes and nanosecond mtimes before reusing the instance. Replacing either file invalidates it, and a file change during loading fails instead of caching inconsistent data. Cache format/schema/permissions/geometry are fully checked on each new load. There is no download or walking fallback. Separate server workers would each load their own instance; this step adds no server lifecycle hook.

The response is JSON-compatible and includes:

| Field | Meaning |
|---|---|
| `origin`, `destination` | Original latitude/longitude objects |
| `snapped_origin`, `snapped_destination` | Node IDs, coordinates, snap distances, method, nearby candidates, unverified-connector flag |
| `network_distance_m` | Actual traversed edge-length sum |
| `connector_distance_m`, `distance_m` | Unverified connector estimates and combined reported total |
| `node_ids` | Ordered actual OSM node IDs |
| `edges` | Ordered u/v/key, cycling ID, source-segment ID, OSM way ID, distance, name/highway, access basis/ambiguities and actual edge GeoJSON |
| `geometry` | Continuous GeoJSON LineString, or Point when no network movement is needed |
| `edge_count`, `highway_distance_m` | Traversed arc count and distance distribution |
| `graph` | Content hash, original acquisition/configuration metadata, cache identity and engine versions |
| `limitations` | Node-snap/connectors/access/turn-restriction limitations |

## Explicit failures

All domain failures derive from `CyclingError`, with a stable `.code`, message and optional `.details`.

| Code | Meaning |
|---|---|
| `invalid_coordinates` | Invalid coordinate format/range or snapping-limit configuration |
| `cycling_data_unavailable` | Graph/boundary files missing or unreadable; includes explicit build commands |
| `cycling_cache_invalid` | Corrupt/incompatible schema, failed access/length/geometry validation, dangling data, or discontinuous geometry |
| `outside_cycling_area` | Origin or destination outside the supported buffered polygon |
| `snap_too_far` | Nearest node exceeds the configured maximum |
| `disconnected_cycling_network` | Snaps belong to different weak components |
| `no_directed_cycling_route` | Same weak component but no directed path in the requested direction |

Connectivity failures include both successful snap records so a future caller can explain the selected endpoints. The CLI emits an error JSON object on stderr and exits nonzero for a failed single-route request. The multi-trip validator records each failure alongside successes; it does not invent substitute routes. A supported cache schema does not imply fresh OSM data: provenance timestamps remain visible, and data refresh is explicit.

## Commands

Run from the repository root in bash; individual commands also work in PowerShell:

```bash
cd backend
uv sync --frozen --extra pipeline
```

If the Step 3A graph is absent, build it explicitly:

```bash
uv run python -m pipeline.cycling_network download
uv run python -m pipeline.cycling_network build --rebuild
```

A single route with the verified Uptown/Kitchener coordinates:

```bash
uv run python -m pipeline.cycling_route --origin 43.4641863 -80.5228034 --destination 43.4516223 -80.4921882
```

Optionally write the complete response to an ignored local output:

```bash
uv run python -m pipeline.cycling_route --origin 43.4641863 -80.5228034 --destination 43.4516223 -80.4921882 --output data/processed/cycling_network/example_route.json
```

Explicitly verify the representative trip locations through Nominatim once; this is a separate network operation, never part of a route request/test suite:

```bash
uv run python -m pipeline.cycling_route --verify-locations
uv run python -m pipeline.cycling_route --validate-kwc
```

The second command uses locally cached location verification, loads the graph once, runs all representative trips and five repeat calculations per successful trip, checks deterministic responses, and records timings/memory. It also tests the Step 3A UW fragment node if that node remains in the snapshot. Raw geocoding cache, `routing_locations.json`, `routing_validation.json`, route GeoJSON exports and optional CLI outputs stay under existing Git-ignored raw/processed data directories. No generated records need committing.

```bash
uv run python -m pytest tests/test_cycling_router.py -q
uv run python -m pytest -q
uv run ruff check .
```

## Verified real locations and routing results

Nominatim verification on **2026-11-20** saved the exact queries, returned OSM identities, display names and coordinates. These are representative place points, not surveyed cycling entrances. The Uptown result identifies the Waterloo Public Square **station**; the university result is its campus point, not the disconnected Davis Centre-area point used in Step 3A.

| Location | Latitude | Longitude | OSM identity |
|---|---:|---:|---|
| University of Waterloo campus point | 43.4701994 | -80.5452429 | [relation 11680616](https://www.openstreetmap.org/relation/11680616) |
| Uptown / Waterloo Public Square station | 43.4641863 | -80.5228034 | [node 6538626461](https://www.openstreetmap.org/node/6538626461) |
| Kitchener City Hall | 43.4516223 | -80.4921882 | [way 138175760](https://www.openstreetmap.org/way/138175760) |
| Victoria Park | 43.4464181 | -80.4982743 | [way 154791390](https://www.openstreetmap.org/way/154791390) |
| Cambridge City Hall, Galt | 43.3604348 | -80.3122401 | [way 429085526](https://www.openstreetmap.org/way/429085526) |
| Preston Library | 43.3977987 | -80.3614478 | [way 92428171](https://www.openstreetmap.org/way/92428171) |

Distances were calculated, not hardcoded expectations:

| Trip | Network distance | Including connector estimates | Arcs | Origin/destination snap |
|---|---:|---:|---:|---:|
| UW campus → Uptown | 2,467.718 m | 2,485.193 m | 193 | 5.52 / 11.96 m |
| Kitchener City Hall → Victoria Park | 1,071.822 m | 1,116.511 m | 54 | 28.70 / 15.99 m |
| Galt City Hall → Preston Library | 6,061.331 m | 6,128.566 m | 195 | 35.23 / 32.01 m |
| Uptown → Kitchener City Hall | 3,351.322 m | 3,391.974 m | 195 | 11.96 / 28.70 m |
| Kitchener City Hall → Galt City Hall | 20,274.222 m | 20,338.145 m | 546 | 28.70 / 35.23 m |

Every successful trip passed available bicycle-access checks and geometry continuity checks, and five repeat calculations produced identical complete route responses. The validated graph-content hash remains identical to Step 3A. These are minimum-distance results on the available directed graph, not comfort recommendations or proof that every real-world turn/connector is legal.

Independent checks of the exported GeoJSON also found valid line geometry and geodesic length sums matching the reported network distances within **0.000001 m**. Network/straight-line distance ratios between snapped endpoints were **1.277, 1.341, 1.055, 1.172 and 1.145**, respectively. No extreme geometric detour appeared in these five samples; these ratios do not establish access-data completeness.

**Known failure retained:** the Step 3A UW fragment [node 1976894076](https://www.openstreetmap.org/node/1976894076), at 43.4728674 / -80.541882, still returns `disconnected_cycling_network` when routed to Uptown. Its origin snap distance is **0 m**, and the destination snap is **11.96 m**; no network distance or edge sequence is fabricated. Its coordinates come from the actual current graph. It sits on the six-node bicycle-permitted footway island surrounded by footways with unknown bicycle permission. No broader permission, alternate snap or invented link was introduced. The successful university trip starts at a different verified campus point; it does not prove every UW endpoint is connected.

## Performance and quality

Live performance measurements and limitations are recorded with the validation snapshot. This is a cold graph load followed by warm calculations in the same process, not a claim about public API latency. Each standalone CLI invocation starts a new process and must load/validate again. Future FastAPI integration should initialize one reusable router before accepting interactive cycling requests.

Final measured snapshot: **2026-11-20T17:27:55Z**, Windows, Python **3.12.16**, SciPy **1.18.1**, NetworkX **3.7**, and Step 3A OSMnx **2.1.1** metadata.

| Cold-load measurement | Result |
|---|---:|
| GraphML streaming load | 43.707 s |
| Complete shared Step 3A audit | 53.278 s |
| Routing index compilation | 3.069 s |
| Total initialization, including cleanup | 100.620 s |
| OS-reported peak resident memory | 993.20 MiB |
| OS-reported resident memory after loading/queries | 915.93 MiB |
| Same default router instance reused | Yes |

| Trip | First calculation | Median of 5 warm calculations | Warm range |
|---|---:|---:|---:|
| UW campus → Uptown | 18.80 ms | 19.62 ms | 18.08–20.41 ms |
| Kitchener City Hall → Victoria Park | 20.25 ms | 17.46 ms | 16.77–18.97 ms |
| Galt City Hall → Preston Library | 79.37 ms | 18.23 ms | 17.49–19.80 ms |
| Uptown → Kitchener City Hall | 20.27 ms | 20.07 ms | 18.58–23.50 ms |
| Kitchener City Hall → Galt City Hall | 28.57 ms | 27.33 ms | 26.58–27.95 ms |

These timings include input/snapping, the directed search, permission rechecks and response/geometry construction, excluding JSON printing and disk exports. They vary with CPU contention and machine state. The generic OSMnx/NetworkX XML load initially retained roughly **5 GiB**; the schema-specific streaming reader preserves the same graph digest at the measured lower memory footprint. Full integrity validation remains the main startup cost; no validation is skipped merely to improve timings. A later compact, validated runtime cache could reduce cold-start cost, but no additional cache format or infrastructure is introduced here.

**347 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** The **50 new routing tests** use small synthetic graphs and local temporary files; they never download KWC or connect to a database. Coverage includes one-way/contraflow permissions, exact parallel-edge selection, an independent NetworkX distance oracle, curved/reverse geometry, discontinuities, same-position/zero-edge responses, connector accounting, coordinate validation, nearby parallel components, distance thresholds, unavailable/corrupt/incompatible caches, file replacement/invalidation and CLI validation success/failure reporting. Streaming/native OSMnx reader audits agree in synthetic round-trip tests and on the full real cache's content hash.

## Readiness and remaining limits

**Ready as the basic distance-routing foundation for Step 4 development.** Existing walking, frontend, API and Supabase functionality remain unchanged; Step 4 has not been implemented. Cold-start cost, node-based endpoint uncertainty and the known UW fragment remain explicit practical limitations before interactive production use.

Step 3A access defaults still apply: many ordinary roads/services lack explicit bicycle tags, barriers may be uncertain, and timed/lane-specific permissions are conservatively excluded. This module does not add a turn-restriction engine (`no_*`, `only_*`, via-way/node, bicycle exceptions or timed turns). Routes are not guaranteed legal under every unmapped or unimplemented restriction. Geographic proximity never substitutes for mapped connectivity.

Future comfort weighting must calculate costs on **all retained parallel Edge records**, then reselect the minimum-cost edge for each ordered node pair and rebuild the directed search index. Reusing the current distance-only pair selection could discard a longer, more comfortable parallel option. Exact edge/way/source-segment identities and full geometry are preserved to support that work, without adding any comfort calculation now.
