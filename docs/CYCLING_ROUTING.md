# Basic cycling routing — Step 3B

This backend-only module calculates minimum-distance routes on the real Step 3A Kitchener–Waterloo–Cambridge cycling graph. It adds no public endpoint, frontend, comfort weights, traffic data, municipal-infrastructure matching or database operations. Pedestrian routing is unchanged.

## Implementation and prerequisites

Files added:

- `backend/safepath/cycling_router.py`: coordinate validation, graph validation/indexing, snapping, directed distance queries, route reconstruction and process-local cache reuse.
- `backend/safepath/cycling_cache.py`: streaming reader for the existing Step 3A OSMnx GraphML format. It avoids materializing the entire XML tree, preserves attributes and edge keys, and rejects unsupported/default/nested structures, duplicate IDs, undirected graphs and dangling edges.
- `backend/pipeline/cycling_route.py`: single-route CLI, explicit location verification and real KWC validation/performance runner.
- `backend/tests/test_cycling_router.py`: offline deterministic tests, including comparison with independent NetworkX distance results.

Step 3A was verified against the actual cache, not assumed complete. After review, **access policy 2** retains local-access streets separately: the current input has **188,569 nodes and 385,211 directed arcs**, of which **380,147 are through-accessible and 5,064 endpoint-only**. Shared validation checks access/direction/scope, IDs, geometry, geodesic lengths, boundaries and through-only connectivity once per load. Current graph-content hash:

```text
d1a5c1f5eba9cc5c7afc5f11e70f5686d43d111ddd075c78e09986a7b19874f2
```

See [CYCLING_NETWORK.md](CYCLING_NETWORK.md) for acquisition, access assumptions, the 500 m municipal-union buffer, source attribution and retained disconnected components. The graph is usable for basic routing but has known access-data gaps; none was repaired by inventing a connection or granting missing bicycle permission.

The walking router uses SciPy Dijkstra over its feature store. Its store is symmetric and its reconstruction assumes one segment per pair, so reusing that wrapper would lose cycling direction/parallel-edge semantics. Cycling reuses SciPy, the project's WGS84/UTM17N conventions, and Step 3A loading/validation utilities, with a separate directed index. No walking refactor was needed.

Shared network helpers no longer import OSMnx at module import time. Optional imports are local to acquisition/native graph I/O. Production can import and run `safepath.cycling_router` with core dependencies only: a separate `uv sync --frozen --no-dev` environment, without OSMnx or GeoPandas, passed import, cached-graph validation and route calculation. Acquisition/rebuilding still uses the pipeline extra. Old caches that omitted restricted streets are rejected with an explicit `build --rebuild` instruction; they cannot silently supply incomplete endpoint routing.

Review changes also update `pipeline/cycling_access.py` to distinguish endpoint permission, `pipeline/cycling_network.py` to retain/audit scope and import OSMnx lazily, and both cycling test modules. The CLI validation report records endpoint-access use, fallback flags and selected snap records.

## Algorithm and exact edge identity

1. Validate the graph once, retain all directed Edge records and compact them into reusable routing arrays/records. Repeated raw way tags share storage. The temporary NetworkX loader graph is released after compilation.
2. Assign node rows in sorted OSM-ID order. For each **ordered** node pair select the shortest edge separately for through and endpoint-only access, breaking equal-edge ties by stable cycling ID/key. Build directed CSR indexes without summing parallel-edge lengths. Through routing never includes endpoint-only arcs.
3. Select reachable endpoint candidates using a strongly-connected-component condensation graph, including directionality. Two nearest representatives per SCC bound the distinct-node comparisons. For fallback refinement, run [`scipy.sparse.csgraph.dijkstra`](https://docs.scipy.org/doc/scipy/reference/generated/scipy.sparse.csgraph.dijkstra.html) at most once per candidate source, requesting distances and predecessors together. Reuse the selected source's result for reconstruction; an ordinary nearest-pair route requires one search. Resolve physical hops to the exact selected `(u, v, key, cycling_edge_id)` records. Search results stay local to the request.
4. Recheck the selected edges against Step 3A bicycle-access rules. Assemble their actual geometry, checking orientation and exact endpoint continuity. Preserve curves and intermediate vertices, removing only consecutive duplicate positions. Never draw a replacement chord for a curved edge or insert a segment across a gap.

All parallel records remain available even when the distance-only CSR chooses a minimum. Bicycle contraflow is usable only when Step 3A contains the corresponding permitted reverse arc. A general one-way road is never automatically made bidirectional. Invalid/missing/nonpositive/nonfinite/inconsistent lengths fail validation rather than being clamped into apparently usable weights.

Results are deterministic for unchanged input and the tested Python/library environment. SciPy does not promise the same equal-cost *whole path* across library versions; engine versions and graph provenance are returned. No travel time, elevation, traffic or comfort score is invented.

### Endpoint-only streets

Destination/customer/delivery tags are retained as `access_scope="endpoint"`, rather than being deleted or made generally public. A connected restricted zone is eligible only when anchored at an original nearest origin/destination node with **no incoming or outgoing public edges**. A junction with a public street never grants restricted access, including when its public edge is one-way in the other direction. A fallback candidate on a public junction also uses the through layer, even if its original nearest node was restricted-only. Query-specific travel states allow a **restricted prefix → public through travel → restricted suffix** for eligible interior endpoints. A trip wholly inside one eligible restricted zone also works. Once public travel begins it cannot re-enter the origin access layer; after entering destination access it cannot leave for another public shortcut. Private/prohibited/unknown bicycle access remains blocked, including node restrictions and conditional rules.

Zero-cost transitions change travel state at the **same OSM node**; they add no geographic road, geometry or distance. Every physical edge still has a positive validated length and preserves its direction/key. Access basis and scope remain visible in the response. Customer/delivery eligibility depends on trip purpose and site conditions; routing to an endpoint does not certify those conditions. The system does not infer untagged property boundaries from a gate or grant broad access to unrelated nearby sites.

Through-arc rows/columns/weights are cached as read-only NumPy arrays during initialization; restricted-zone arcs and portal rows are also precomputed. Eligible endpoint queries concatenate array chunks instead of converting the entire through matrix to Python lists. If both endpoints are public, the existing through search graph is reused without assembling an endpoint matrix.

## Coordinate formats and node snapping

Python input is **`(latitude, longitude)`**, `Coordinate(lat, lng)`, or **`{"lat": ..., "lng": ...}`**. OSM node x/y and GeoJSON are **longitude, latitude**. Values must be finite real numbers in geographic ranges; booleans, strings, missing fields and malformed pairs are rejected. Coverage is the actual three-city union plus its documented 500 m buffer, not a rectangular approximation.

This remains explicitly **node-based**, matching the existing walking architecture. Step 3A retains intermediate OSM shape nodes, so candidates are more frequent than intersections alone. Step 3C uses the permitted node-based fallback: reliable edge snapping would require virtual directed-edge splitting, partial curved geometries, direction-aware same-edge cases, and preservation of the restricted prefix/suffix states. That is a substantial routing change and is deferred rather than approximated through arbitrary edge endpoints. Partial-edge traversal and midpoint snapping are not implemented.

- A reusable UTM17N KD-tree finds candidates inside a slightly expanded radius; final eligibility/ranking uses WGS84 geodesic metres.
- The maximum is **150 m**, configurable per call via `max_snap_m` or CLI `--max-snap-m`. Only candidates actually within that limit are eligible. If the nearest pair is reachable it remains selected.
- When the nearest pair is disconnected or fails in the requested direction, first identify reachable alternatives using the permitted directed graph. Prefer pairs retaining at least one nearest endpoint, and choose the smallest-snap baseline among them. Keep each nearest endpoint retained by that baseline fixed while comparing fallback alternatives: a disconnected destination must not move an otherwise usable origin onto a shorter parallel road, or vice versa. Both endpoints may change only when neither nearest endpoint can participate in an eligible pair. Among up to eight closest eligible pairs, compare network distance plus snap estimates, allowing at most 25 m additional combined snapping beyond that baseline. Stable tie breaks preserve deterministic results. Initial distinct snaps cannot be collapsed onto one node or merely swapped to make a failed trip appear successful. Two representatives per strong component bound candidate comparisons; this is a bounded heuristic, not a global optimization over every possible snap.
- Snap records disclose `fallback_used`, original `nearest_node_id`/distance, chosen node/distance, candidate count and up to four nearby candidates. Their weak-component labels refer to the through index and are local diagnostics, not persistent component identities or proof of a legal connector.
- Reachability checks use mapped directed paths; geographically close roads are never stitched together. Node snapping can still select the wrong carriageway/level or require an inaccessible connector. A reachable alternative does not establish a legal way to reach it from a building entrance or across a river/fence.

**Connector distances are unverified distances, not cycling infrastructure.** `network_distance_m` sums traversed physical edges. `connector_distance_m` sums the chosen origin/destination geodesic snap distances; `distance_m` is their sum. Only network geometry is drawn. Dijkstra minimizes network distance for the selected pair and its access context. The bounded fallback comparison does not globally minimize total distance over all possible snaps or certify connectors as legal cycling links.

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

Supplying `router` explicitly reuses that instance; omitting it uses the process-local cache. The first load is serialized to avoid duplicate expensive concurrent initialization. Subsequent calls check graph/boundary file sizes and nanosecond mtimes before reusing the instance. Replacing either file invalidates it, and a file change during loading fails instead of caching inconsistent data. There is no download or walking fallback. Separate server workers would each load their own instance; this step adds no server lifecycle hook.

For a fresh process, an audited GraphML cache now produces a disposable `.runtime.jsonl` plus `.runtime.manifest.json` beside the graph, under ignored `backend/data/processed/`. This avoids repeatedly decoding GraphML literals and running the expensive full audit. SHA-256 checks bind the derivative to the complete GraphML and boundary bytes, the validation/runtime code, and the payload. A mismatch, corrupt derivative or changed code causes a fresh GraphML load and full audit; a missing/corrupt authoritative source still fails. No pickle is used. Failed writes on a read-only filesystem are disclosed in `statistics.runtime_cache_write_warning` and do not prevent routing. These checks detect stale/corrupt local files, not malicious replacement of both cache and manifest; keep generated data locally trusted.

Normal loading rebuilds the KD-tree, sparse matrices and component indexes once per router, then reuses them across queries. Full integrity/connectivity/geometry audits run when preparing a new derivative or explicitly with `--full-audit`, not on every normal startup. GraphML schema/access policy stay compatible. After building or changing validation code, prepare the derivative before the demo:

```bash
cd backend
uv run python -m pipeline.cycling_route --validate-kwc --full-audit
# A fresh process now uses the validated derivative:
uv run python -m pipeline.cycling_route --validate-kwc
```

The response is JSON-compatible and includes:

| Field | Meaning |
|---|---|
| `origin`, `destination` | Original latitude/longitude objects |
| `snapped_origin`, `snapped_destination` | Node IDs, coordinates, snap distances, method, nearby candidates, unverified-connector flag |
| `snapping_fallback_used` | Whether connectivity/direction required a different endpoint node |
| `endpoint_access_used` | Whether a physical restricted access leg was traversed |
| `network_distance_m` | Actual traversed edge-length sum |
| `connector_distance_m`, `distance_m` | Unverified connector estimates and combined reported total |
| `node_ids` | Ordered actual OSM node IDs |
| `edges` | Ordered u/v/key, cycling ID, source-segment ID, OSM way ID, distance, name/highway, access basis/scope/ambiguities and actual edge GeoJSON |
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
| `disconnected_cycling_network` | No eligible candidate pair within the limit connects through the permitted network |
| `no_directed_cycling_route` | Candidate weak connectivity exists but no eligible directed route exists |

Connectivity failures include both successful snap records so a future caller can explain the selected endpoints. The CLI emits an error JSON object on stderr and exits nonzero for a failed single-route request. The multi-trip validator records each failure alongside successes; it does not invent substitute routes. A supported cache schema does not imply fresh OSM data: provenance timestamps remain visible, and data refresh is explicit.

## Commands

Run from the repository root in bash; individual commands also work in PowerShell:

```bash
cd backend
uv sync --frozen --extra pipeline
```

If the Step 3A graph is absent, download and build it explicitly. If an existing cache predates access policy 2, only `build --rebuild` is needed, using the already downloaded candidate snapshot:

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

The second command uses locally cached location verification, loads the graph once, runs all representative trips and five repeat calculations per successful trip, checks deterministic responses, and records timings/memory. It independently checks exact directed edge identities, exported geometry continuity, geodesic edge lengths, summed network distance and endpoint snap distances. It also tests the Step 3A UW fragment node if that node remains in the snapshot. Raw geocoding cache, `routing_locations.json`, `routing_validation.json`, route GeoJSON exports and optional CLI outputs stay under existing Git-ignored raw/processed data directories. No generated records need committing.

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

Every successful trip passed available bicycle-access checks and geometry continuity checks, and five repeat calculations produced identical complete route responses. All five original representative routes retain their previous node/edge distances after the review fixes. The new cache hash changes because endpoint-access streets/scopes are now retained. These are minimum-distance results on the available directed graph, not comfort recommendations or proof that every real-world turn/connector is legal.

Independent checks of the exported GeoJSON also found valid line geometry and geodesic length sums matching the reported network distances within **0.000001 m**. Network/straight-line distance ratios between snapped endpoints were **1.277, 1.341, 1.055, 1.172 and 1.145**, respectively. No extreme geometric detour appeared in these five samples; these ratios do not establish access-data completeness.

**UW fragment fallback now succeeds:** the request at [node 1976894076](https://www.openstreetmap.org/node/1976894076), 43.4728674 / -80.541882, selects reachable node **1606967779** about **40.03 m** away and arrives at Uptown with an **11.96 m** destination snap. Network distance is **2,084.506 m**, combined reported distance **2,136.494 m**, over **144 physical arcs**. The response explicitly flags the fallback. The six-node island and its unknown-permission adjoining footways are unchanged; no missing road or bicycle permission was invented. The 40 m connector remains unverified and is not drawn as cycling infrastructure. Tightening the radius to exclude reachable alternatives still produces a clear failure.

## Performance and quality

Live performance measurements and limitations are recorded with the validation snapshot. This is a cold graph load followed by warm calculations in the same process, not a claim about public API latency. Each standalone CLI invocation starts a new process and must load/validate again. Future FastAPI integration should initialize one reusable router before accepting interactive cycling requests.

The following timing table records the **pre-review baseline**, 2026-11-20T17:27:55Z. Current reviewed-cache measurements are recorded in the generated validation report; Windows/Python **3.12.16**, SciPy **1.18.1**, NetworkX **3.7** and source OSMnx **2.1.1** were used. Runtime imports do not require OSMnx.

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

These historical timings include input/snapping, the directed search, permission rechecks and response/geometry construction, excluding JSON printing and disk exports. They vary with CPU contention and machine state. The generic OSMnx/NetworkX XML load initially retained roughly **5 GiB**; the schema-specific streaming reader preserves the same graph digest at the measured lower memory footprint. Step 3C adds the checksummed local derivative described above to reuse that full validation across process restarts.

**383 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** Regression coverage includes production import/routing with optional packages blocked, legacy-policy cache rejection, reachable fragment/one-way origin and destination alternatives, strict snap limits, endpoint arrival/departure for all three restriction types, fully restricted trips, restricted one-way direction, and prevention of restricted through shortcuts or re-entry after public travel. Tests also cover public junction starts/ends for all three access types, incoming-only/outgoing-only public edges, public fallback candidates, separate parallel-edge selection by scope, request-local grants, and NumPy arc reuse without base-matrix reconversion. Audit tests distinguish full topology from through-only connectivity. Existing distance/parallel-edge/geometry/cache tests and pedestrian tests also pass. A separate actual base-only installation was validated with `uv sync --frozen --no-dev`; neither OSMnx nor GeoPandas was installed there.

The junction correction was checked against the real cache at **2026-11-20T18:46:00Z**: all five representative KWC trips and the UW-fragment fallback still succeed with unchanged network distances. A synthetic **190,000-node / 379,998-through-arc** benchmark compared the prior Python-list matrix assembly with cached NumPy assembly over 12 runs each. Matrices were identical (indptr, indices and weights); median assembly time fell from **100.99 ms to 7.14 ms** on this machine. These are matrix-assembly timings only, excluding SCC analysis and route search; no timing threshold is imposed on CI. The generated benchmark is Git-ignored at `data/processed/cycling_network/junction_matrix_benchmark.json`. Existing graph caches need no rebuild for this runtime-only correction.

### Reviewed-cache live validation

The policy-2 snapshot was revalidated at **2026-11-20T18:21:16Z**. The five original KWC trips remain successful with unchanged network distances. Median warm times were **20.69, 17.97, 23.19, 23.03 and 29.98 ms** in table order; the UW-fragment fallback took **19.54 ms** median. Cold initialization was **117.71 s** (55.41 s streaming load, 57.72 s full audit, 3.94 s compilation plus cleanup); peak/resident memory were **979.89 / 903.34 MiB**. These are measured single-process results, not guaranteed service latencies.

Additional probes used exact node coordinates from the same cached OSM graph, with `max_snap_m=0` for the restricted access legs:

| Probe | Actual source | Result |
|---|---|---|
| Destination-only entry → interior | Way **99354367**, nodes **24942091 → 12457794678** | **6.503 m**, endpoint scope used |
| Customer-only entry → interior | Way **775869717**, nodes **300707133 → 9454709368** | **8.899 m**, endpoint scope used |
| One-way sink → Kitchener City Hall | Node **15062379** | Reachable fallback node **10795848526**, **34.80 m** snap, **7,324.195 m** network distance |

The sink is also in a small through component; synthetic same-component one-way cases independently verify `NoDirectedCyclingRoute` recovery. No suitable delivery-only public-entry/interior pair was found by this snapshot probe; delivery arrival/departure and directionality were validated synthetically, not claimed as a successful live example. Extra probe inputs, selected edge IDs and outcomes are in ignored `review_access_validation.json`; current scope/component metrics are in `audit.json`.

## Readiness and remaining limits

### Step 3C results — 2026-11-20

- All six real journeys passed independent edge/geometry/distance checks and deterministic repeat runs. The five representative network distances in the table above are unchanged. The UW fragment still chooses a reachable alternative about **40.03 m** away and returns **2,084.506 m** of actual network route. This fixes the route request, not the mapped island or its unknown bicycle permissions. A separate real-cache probe with a **5 m** radius and an exact mapped destination returned `disconnected_cycling_network`, confirming that the fragment is not artificially joined.
- Fresh-process initialization using the derivative took **9.35 s**: **6.22 s** loading/checksums, **0.008 s** boundary setup/prior-audit reuse, **2.73 s** index compilation, plus cleanup. The historical baseline was **100.62 s**. An explicit full GraphML audit and derivative preparation on the same current machine took **86.61 s**, including **43.36 s** auditing. These are single-run measurements with filesystem caching, not guaranteed deployment times; import/interpreter startup is excluded.
- Median of five warm routes, in table order: **18.38, 16.05, 20.86, 19.12, 27.41 ms**; UW fallback **45.55 ms**, including its bounded alternative-route comparisons. Reusing the default router returned the same instance. Spatial indexes and matrices are not rebuilt per route.
- Runtime-cache peak/resident memory was **1,129.66 / 1,056.20 MiB**. Startup is much faster but memory has not improved; the runtime is still too large to assume it fits a small hosting instance. Keep one preloaded router per demo process and provision enough memory.
- **394 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** Added regressions cover destination fragments, route-distance-aware bounded fallback, exact parallel-edge/endpoint route equivalence after runtime reload, prior-audit reuse, corrupt derivatives/sources, same-size/mtime source corruption, validation-code changes, explicit audits, read-only cache writes and independent exported-distance checks. Existing pedestrian, directionality, geometry, radius and cache-reuse tests remain intact.

Generated measurements stay in ignored `backend/data/processed/cycling_network/step3c_*.json`; no new report files belong in Git. Existing walking, frontend, public API and Supabase functionality remain unchanged. No traffic-volume integration, comfort penalties or frontend integration was started. For a live demo, prepare the runtime derivative once with `--full-audit`, then preload one router before accepting interactive queries. The UW request no longer forces failure when a reachable alternative exists within the configured radius; unverified node-snap connectors remain a practical limitation.

Step 3A access defaults still apply: many ordinary roads/services lack explicit bicycle tags, barriers may be uncertain, and timed/lane-specific permissions are conservatively excluded. This module does not add a turn-restriction engine (`no_*`, `only_*`, via-way/node, bicycle exceptions or timed turns). Routes are not guaranteed legal under every unmapped or unimplemented restriction. Geographic proximity never substitutes for mapped connectivity.

Future comfort weighting must calculate costs on **all retained parallel Edge records**, then reselect the minimum-cost edge for each ordered node pair and access scope and rebuild the directed search index. It must preserve the restricted prefix/suffix state rules. Reusing distance-only pair selection could discard a longer, more comfortable parallel option. Exact edge/way/source-segment identities and full geometry remain available, without adding comfort calculation now.
