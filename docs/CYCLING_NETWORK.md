# KWC cycling network — Step 3A

Step 3B adds backend-only distance routing over this cache; see [CYCLING_ROUTING.md](CYCLING_ROUTING.md). The November 20 review adds **access policy 2**: local-access streets are retained separately from through roads. Walking acquisition/routing is unchanged.

## Current reviewed cache: access policy 2

The existing local OSM candidate snapshot was rebuilt without another download. The current graph has **188,569 nodes, 385,211 directed arcs, 38,951 OSM ways and 204,352 source segments**, totalling **4,540.0745 km** of source-segment length / **8,652.6827 km** of directed-arc length. Of these, **380,147 arcs remain through-accessible** and **5,064 are endpoint-only**. The additional streets are not usable as general through shortcuts.

Full topology has **428 weak / 894 strong components**, including restricted streets. Through-only connectivity remains **516 weak / 1,032 strong components**; component audits and cross-city probes explicitly exclude endpoint-only links when describing through access. A connection in full topology alone does not establish a permitted through route.

Current graph-content SHA-256: `d1a5c1f5eba9cc5c7afc5f11e70f5686d43d111ddd075c78e09986a7b19874f2`. Native GraphML save/reload validation passed. GraphML schema remains 1; graph metadata now records `access_policy_version=2`, and every arc records `access_scope`. The router rejects older caches that omitted local-access streets with an explicit rebuild instruction:

```bash
cd backend
uv run python -m pipeline.cycling_network build --rebuild
```

OSMnx is imported lazily only for acquisition and native graph I/O. Shared paths, projection, geometry and audit helpers can be imported by production routing without the optional pipeline extra. Base-dependency import, cache validation and routing were tested using `uv sync --frozen --no-dev` without OSMnx or GeoPandas installed.

This standalone preparation pipeline builds and validates a directed OpenStreetMap cycling graph. It adds no cycling routing, comfort weights, API, frontend, traffic ingestion or municipal-feature matching. It never opens a database connection or applies the pending SQL proposal. Walking acquisition, graph files, feature processing and SciPy routing remain unchanged.

## Architecture and sources

`backend/pipeline/cycling_network.py` follows the existing `pipeline.fetch` conventions: OSMnx acquisition, NetworkX MultiDiGraph, local GraphML, `safepath.config` raw/processed paths and EPSG:32617 metre-based buffers. It deliberately does not import `pipeline.fetch`, whose module-level OSMnx settings affect walking. `cycling_access.py` is a pure, separately tested riding-access policy. There was no existing cycling road graph; the Step 2A/2B municipal line exports and disposable-only PostGIS importer describe infrastructure, not navigable topology, and remain independent. No extra dependency is introduced; install the existing `pipeline` extra.

Validated against installed OSMnx **2.1.1**. The installed stock bike filter excludes footways even when bicycles are explicitly permitted; its normal direction builder does not inspect `oneway:bicycle`. Consequently we acquire broad highway candidates with `network_type="bike"`, custom filter `["highway"]["area"!~"yes"]`, `all_oneway=True`, `simplify=False`, `retain_all=True`, and `truncate_by_edge=True`. The custom filter overrides the stock filter. Cycling policy is then applied explicitly, rather than assuming that every candidate is legal for bicycles.

OSMnx's native HTTP client/cache is reused. A scoped wrapper rejects malformed, error or `remark` responses, including partial timeout results, before graph publication. It uses the installed private `_overpass_request` hook; an offline regression test checks the hook and settings restoration. Revalidate on OSMnx upgrades. Settings are restored on success/failure. This global-settings context is for sequential CLI use, not concurrent application requests. No application startup or ordinary test downloads this graph.

Primary references: [OSMnx API](https://osmnx.readthedocs.io/en/stable/user-reference.html), [OSM access hierarchy](https://wiki.openstreetmap.org/wiki/Key:access), [bicycle one-way exceptions](https://wiki.openstreetmap.org/wiki/Key:oneway:bicycle), [cycleway direction tags](https://wiki.openstreetmap.org/wiki/Key:cycleway:right:oneway).

Data attribution: **© OpenStreetMap contributors**, [Open Database Licence](https://www.openstreetmap.org/copyright). These are OSM-derived geometries and metadata, not municipal confirmation of legal access or infrastructure quality. Preserve attribution/licence requirements when distributing the graph. Nominatim supplies boundary relations; Overpass supplies road/path nodes and ways.

## Geographic coverage

One union of the actual municipal administrative relations:

| Municipality | OSM relation |
|---|---:|
| Kitchener, Ontario | 2062153 |
| Waterloo, Ontario | 2062154 |
| Cambridge, Ontario | 2062152 |

Full boundary geometry is cached without simplification in `backend/data/raw/cycling_network/municipal_boundaries.geojson`, including relation IDs, display names, source and UTC acquisition times. Explicit relation lookup disambiguates Cambridge, Ontario. The code validates all three geometries, relation identities and their plausible Ontario extents; a missing city is rejected. The boundaries are not replaced with a bounding rectangle.

The municipal union receives a **500 m** buffer in UTM17N (EPSG:32617), then returns to WGS84. We download a single coherent graph, not three city clips, so internal municipal seams do not sever edges. The buffer necessarily includes narrow adjacent-township strips, not the whole Region of Waterloo. OSMnx temporarily fetches a further internal 500 m safety buffer, then truncates to the requested buffered polygon. `truncate_by_edge=True` can retain an adjoining endpoint just outside that polygon. Source OSM node identity, not geographic proximity, establishes connectivity; grade-separated crossings and nearby parallel roads are never stitched together.

## Riding access and direction

- Mode-specific bicycle access overrides general vehicle/access restrictions. Direction-specific bicycle/vehicle/access permissions are evaluated separately; `motor_vehicle=no` alone does not prohibit a bicycle.
- `yes`, `designated`, `official` and `permissive` bicycle access are accepted; `discouraged` remains legal-access evidence, not a comfort recommendation. Explicit `no`, private, permit-required, agricultural/forestry-only, `use_sidepath` and `dismount` links remain excluded. Destination/customer/delivery restrictions are retained as **endpoint-only**, with their original tags and basis. They are unavailable to general through routing; Step 3B allows only an anchored restricted access prefix/suffix. Site conditions and customer/delivery purpose still apply. No walking/dismount legs are invented.
- Ordinary primary/secondary/tertiary/unclassified/residential/living/service roads use an explicitly recorded **public-road default assumption** when there is no prohibiting tag. An unsigned service road is flagged for review. Dedicated cycleways have their own recorded default. These defaults are assumptions, not legal certification; missing raw tags remain missing.
- Footways, pedestrian streets, paths, tracks and trunk roads need positive bicycle or vehicle permission. Generic pedestrian `access=yes` alone is insufficient. Ambiguous candidates remain in the raw cache and exclusion audit. Motorways, construction/proposed/abandoned ways, steps, corridors and other non-riding classes are excluded.
- `oneway:bicycle` (and the legacy `bicycle:oneway`) takes precedence over general `oneway`; roundabouts default to forward-only. `oneway:bicycle=no` enables legitimate reverse cycling. Legacy `opposite*` cycleway tags and supported side-specific cycle-lane `:oneway` values preserve contraflow. An explicit bicycle-oneway tag takes precedence over cycle-lane inference. Unknown/conflicting direction values are excluded, or flagged when only lane detail is unresolved and the ordinary road direction remains usable.
- Directions refer to the original OSM way-node order. OSMnx reverses general `oneway=-1/reverse/T` source ways even with `all_oneway=True`; the builder restores source order before applying bicycle rules. An installed-reader regression fixture tests this behaviour.
- Time-dependent restrictions and unsupported lane-specific access are excluded pending a real evaluator. Explicit node access prohibitions and blocking walls/fences also exclude incident links. Other tagged barriers without bicycle permission are retained with an ambiguity flag; a mapped gate does not prove passability. General one-way rules on paths are applied conservatively and flagged.

Every accepted arc carries `access_basis`, `cycling_direction`, raw `osm_tags`, ambiguity flags, source way/node IDs, a source-segment ID and a distinct directed-edge ID. Normalized boolean `oneway`/`reversed` describe the cycling arcs; the original one-way value remains in `osm_tags`. Parallel ways and repeated source segments retain distinct identities. No component is dropped merely because it is small. Nodes with no retained riding edge are removed and counted separately; they are not claimed as useful cycling connections.

## Geometry and cache

The unsimplified graph retains actual OSM intersections and intermediate shape/connection nodes. A segment without explicit OSMnx geometry receives a LineString through its consecutive source node coordinates; this reconstructs the source way segment, not a new road. Supplied line geometry is preserved, oriented from the directed start to end. Lengths are WGS84 ellipsoidal metres over that geometry, using `pyproj.Geod`; they are not distances in degrees or invented travel times. OSM way IDs, names, highway/access/bicycle/cycleway/surface/speed tags and selected node metadata survive serialization. Unknown source fields stay absent and are counted as unknown. Any retained OSMnx `street_count` is source metadata, not a recomputed cycling degree.

`directed_length_km` sums all riding arcs. `physical_length_km` sums source-segment IDs once, removing the duplicate length of opposite riding directions. It still counts distinct parallel ways and repeated source-segment occurrences separately; it is not a deduplicated geographic centreline measurement.

Local, Git-ignored artifacts:

| Path under `backend/` | Content |
|---|---|
| `data/raw/cycling_network/municipal_boundaries.geojson` | Actual three-city boundary snapshot |
| `data/raw/cycling_network/http_cache/` | Native OSMnx Overpass response cache |
| `data/raw/cycling_network/osm_candidates.graphml` | Unfiltered source-oriented highway graph |
| `data/processed/cycling_network/cycling_network.graphml` | Directed eligible cycling graph |
| `data/processed/cycling_network/audit.json` | Complete machine-readable audit/provenance |

Graph metadata records OSMnx version/configuration, boundary hash/relations/buffer, UTC preparation/acquisition times and Overpass OSM-base timestamps, source counts, exclusions and ambiguity reasons. The boundary snapshot has its own acquisition timestamps. A cached HTTP response may predate graph preparation; the OSM-base timestamp identifies the data snapshot. Incomplete/error responses are refused. No cached file means no implicit download in `build`/`audit`: use `download` explicitly first.

Files are replaced via temporary files. The final graph is fully validated before serialization and again from a temporary GraphML reload; content digest and the complete audit must agree before replacing an existing built cache. A failed build preserves the previous final graph. Audit JSON is replaced separately after success; if a write fails, rerun `audit` before treating graph/report files as a consistent set. Run one network pipeline command at a time. Reloading a large XML graph can take several minutes and substantial RAM; this unsimplified foundation favours provenance over cache size.

## Commands

Run from the repository root in bash (Windows PowerShell also accepts these individual commands). Install the pipeline extra once, or when dependencies change:

```bash
cd backend
uv sync --extra pipeline
```

Download boundaries and highway candidates, then build and inspect the cached network:

```bash
uv run python -m pipeline.cycling_network download
uv run python -m pipeline.cycling_network build
uv run python -m pipeline.cycling_network audit
```

`download` reuses a recognized candidate cache; `build` reuses a built graph unless explicitly rebuilt. Both `build` and `audit` validate caches with the same checks. Audit prints its JSON summary and writes the ignored report. Nothing here starts an API, performs a shortest-path query or connects to PostGIS/Supabase.

Rebuild policy/geometry from the same local OSM snapshot without network access:

```bash
uv run python -m pipeline.cycling_network build --rebuild
```

Explicitly acquire new OSM data and boundary snapshots, then rebuild:

```bash
uv run python -m pipeline.cycling_network download --rebuild --fresh-osm --refresh-boundaries
uv run python -m pipeline.cycling_network build --rebuild
```

Without `--fresh-osm`, a candidate re-download can reuse native HTTP responses. Public Overpass availability varies; retain the cache on interruption. If necessary choose another public endpoint explicitly, respecting its usage policy, without reducing the study area:

```bash
uv run python -m pipeline.cycling_network download --rebuild --endpoint https://overpass.kumi.systems/api
```

Offline checks:

```bash
uv run python -m pytest tests/test_cycling_network.py -q
uv run python -m pytest -q
uv run ruff check .
```

## Original Step 3A validation results (historical through-only cache)

The following counts/hash describe the original November 19 through-only cache, before access policy 2. Use the reviewed-cache section above and the current generated audit for current totals.

Live acquisition completed on **2026-11-19, America/Toronto**. Overpass reported an OSM base of **2026-11-20T03:49:20Z** (November 19, 22:49 EST). Graph preparation used that native cached response; it was not a second fresh download. The complete response contained 447,222 node/way elements before spatial truncation; the buffered candidate graph contained **354,394 nodes and 406,377 source segments**. The three actual municipal boundaries were fetched live as well.

| Validated graph metric | Result |
|---|---:|
| Nodes | 186,381 |
| Directed cycling arcs | 380,147 |
| Unique OSM ways | 38,372 |
| Eligible source segments | 201,763 |
| Directed-arc length | 8,536.9785 km |
| Source-segment length, opposite directions counted once | 4,481.5063 km |
| One-way cycling arcs | 23,379 |
| Arcs belonging to two-way cycling segments | 356,768 |
| Weak components | 516 |
| Largest weak component | 180,762 nodes / 96.9852% |
| Strong components | 1,032 |
| Largest strong component | 179,974 nodes / 96.5624% |
| Other weak components | 515, ranging from 2 to 313 nodes |
| Isolated retained nodes | 0 |
| Missing/invalid geometry | 0 |
| Missing/invalid/inconsistent length | 0 |
| Arcs with one or more ambiguity flags | 146,321 |

The broad candidate network had 283 weak components before access filtering. All eligible cycling components were retained. Policy excluded **204,614 source segments** and **168,013 nodes with no retained riding edge**; these are not arbitrarily dropped cycling components. The machine report preserves every exclusion-reason count and sample source way IDs.

Node coverage: Waterloo **56,536**, Kitchener **76,122**, Cambridge **48,351**, plus **5,375** outside the municipal union in the buffered/edge-retained fringe. Boundary nodes can belong to two city counts. Final WGS84 bounds [west, south, east, north]: **[-80.6323286, 43.3271196, -80.2448463, 43.5367623]**.

Directed-arc highway classifications (unsimplified arc counts, not counts of named streets):

| `highway` | Arcs |
|---|---:|
| service | 143,995 |
| residential | 123,823 |
| path | 32,625 |
| tertiary | 18,483 |
| secondary | 17,833 |
| cycleway | 16,957 |
| footway | 14,834 |
| unclassified | 8,637 |
| primary | 2,084 |
| secondary_link | 425 |
| track | 152 |
| living_street | 116 |
| primary_link | 110 |
| tertiary_link | 49 |
| pedestrian | 24 |

Raw bicycle tags on retained arcs: **designated 35,889; yes 30,936; permissive 218; missing/unknown 313,104**. General access: **missing 374,034; yes 4,054; permissive 1,839; no 200; private 12; designated 8**. The general `no/private` cases are allowed only where a more specific bicycle/vehicle permission overrides them; they are not evidence of ignoring access restrictions.

Other missing attributes: **surface 159,884; speed limit 266,996; name 191,368** directed arcs. These are source gaps; no surface, speed or name is invented. Retained ambiguity flags: **unsigned service access 141,922; barrier without bicycle permission 3,075; conservative path one-way interpretation 2,786**. Flag counts overlap, so their sum exceeds the distinct flagged-arc count. Most unsigned ordinary roads use a recorded road-access default even when no bicycle tag exists.

### Connectivity and gap investigation

The following probes use the geographically nearest retained node, without preferring the largest component. All snap distances were below 20 m. Same strongly connected component proves mutual directed reachability, without a shortest-path calculation.

| Probe pair | Same weak component | Mutual directed reachability |
|---|---|---|
| Uptown Waterloo ↔ UW campus | **No** | **No** |
| Kitchener City Hall ↔ Boardwalk | Yes | Yes |
| Cambridge City Hall ↔ Hespeler | Yes | Yes |
| Uptown Waterloo ↔ Kitchener City Hall | Yes | Yes |
| Kitchener City Hall ↔ Cambridge City Hall | Yes | Yes |

**The UW failure is real in this filtered graph and is not hidden.** Its nearest node, OSM **1976894076**, lies in a six-node component formed by footways **186940400** and **555509482**, both explicitly `bicycle=yes`. Inspection of the original Overpass node/way payload found that all six adjoining boundary ways (**555509484, 186940403, 555509483, 893860371, 555509485, 555509486**) are footways/sidewalks without positive bicycle permission. The source network connects there, but this pipeline conservatively excludes those adjoining ways. This is an access-tagging/policy uncertainty, not proof that UW has no physical cycling access, nor a municipal clipping or serialization error. No permission was invented to force the probe to pass. Step 3B needs component-aware endpoint handling and reviewed access evidence; automatically snapping a campus point to the nearest fragment will not suffice.

Across the full graph, **351 excluded single source segments directly join two otherwise retained weak components**: 201 lack positive bicycle permission; 25 have unresolved timed restrictions; 6 have unsupported lane access; 75 are customer/destination/private-only; 16 prohibit riding or require dismounting; 11 are construction; 17 are steps. This is a diagnostic of direct filtering gaps, not an exhaustive count of gaps involving chains of excluded segments. Examples retained in the audit include construction way **515343216**, unknown-permission footway **25634562**, conditional footway **28049751**, lane-access way **778461676**, and private service way **510580562**. Restricted links are deliberate exclusions; unspecified footway permissions and unsupported timed/lane rules remain unresolved. Other isolated candidate components may represent disconnected mapped facilities, missing topology, or real separation; these were not individually field-verified and must not all be attributed to infrastructure deficiencies.

### Cache and quality checks

The **372,953,345-byte GraphML** passed fresh integrity validation, temporary save/reload, and identical full audit/content-digest comparison before publication. No metadata, geometry, directions, source IDs, parallel arcs or component statistics changed in the round trip. Graph-content SHA-256:

```text
218a8bd6c2c098866ac2dde448bd32a863766096144468be52e7460b51ce7856
```

The cache-only `audit` command is also run against the final published file. Its report contains exact distributions, gap examples, boundary/configuration metadata and the content hash. The local build log and `build_validation.json` retain the original round-trip verification. These are generated, Git-ignored evidence, not repository fixtures.

Backend checks: **297 tests passed, 8 database-dependent tests skipped; Ruff passed**. The 51 cycling-network tests cover mode-specific access, bicycle one-way/contraflow handling, node barriers, unknown/conditional tags, parallel ways/repeated segments, coordinates/geometry/length validation, city boundary union/buffer, disconnected and one-way component analysis, partial-response rejection, OSMnx settings restoration and complete GraphML content equivalence. An offline XML fixture exercises the installed OSMnx reader itself. Live download/build/cache audit is explicit CLI validation; the test suite does not download KWC or depend on fixed live OSM counts. Existing pedestrian tests pass and no walking implementation/cache was modified.

## Next stage and limits

Step 3B should consume the validated cached MultiDiGraph, retain direction/parallel-edge identity when creating a routing representation, and explicitly handle unreachable endpoints and snap distances. Municipal infrastructure matching, speed/traffic evidence and comfort weighting remain separate future work. No assertion about safety follows from an eligible riding edge.

**Ready as a validated Step 3B development input, with documented gaps; not a fully connected or production-complete legal navigation service.** Both cross-city probe pairs have mutual connectivity, but the UW campus endpoint gap, missing access evidence and restriction handling remain explicit limitations. Step 3B has not been implemented.

OSM relations for turn restrictions (`no_*`, `only_*`, via-way/node restrictions, bicycle-specific `restriction:bicycle`, mode exceptions and timed restrictions) are not loaded/evaluated by this way/node foundation. Step 3B needs an explicit restriction strategy; ordinary edge-based Dijkstra alone cannot enforce turns. Conditional access, opening times, gate passability, destination-only access, data freshness and incomplete bicycle tagging require review before claiming production-complete legal cycling navigation. Missing map connections are never repaired by drawing artificial links.
