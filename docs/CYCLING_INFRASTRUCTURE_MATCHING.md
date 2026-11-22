# Municipal cycling infrastructure matching (Step 5)

This offline pipeline associates municipal facilities with exact directed `(u, v, key)` cycling edges. It adds a separate SQLite cache alongside [Step 4 road attributes](CYCLING_TRAFFIC.md). It does not change graph geometry, topology, access, weights or route selection. No frontend, public endpoints, Supabase operations or comfort scoring are included.

## Sources and classification

Full acquisition reuses `cycling_audit.capture`, including ID-index pagination, duplicate reconciliation, before/after source checks and original ArcGIS geometries/CRS. A pilot or incomplete capture cannot become a matching snapshot. All raw attributes, category, municipal asset ID, true object ID, source URL, description and normalized WGS84 geometry are retained. ArcGIS object IDs, qualified by city, identify features; repeated asset IDs do not erase distinct geometries. Source metadata and licence evidence remain in the ignored capture and normalized file; attribution requirements are documented in [CYCLING_DATA.md](CYCLING_DATA.md).

| Municipality / dataset | Explicit source categories → normalized types |
|---|---|
| [Waterloo CyclingInfrastructure](https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/CyclingInfrastructure/FeatureServer/0) | Conventional Bike Lane → painted; Buffered Bike Lane → buffered; Separated Bike Lane → protected; Raised Cycle Track → cycle track; Signed Route with Mixed Traffi → shared roadway; Paved Shoulder → other bicycle facility |
| [Kitchener Cycling Infrastructure](https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Cycling_Infrastructure/FeatureServer/0) | Bicycle Lane / Bicycle Lane (Contraflow) → painted; Bicycle Lane (Separated) → protected; Cycle Track → cycle track; Marked Shared-use / Neighbourhood Bikeway / Signed Route → shared roadway; shoulder / crossbike / separate crossride / transition to BMUT → other bicycle facility |
| [Cambridge OpenData3/2](https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/2) | Bike Lane → painted; Wide Shared Lane / Signed Route → shared roadway; Multi-use Primary / Secondary → multi-use path; Paved Shoulder → other bicycle facility |

Other labels stay `unknown`. Kitchener's pedestrian link and Cambridge park, walkway, bridge, boardwalk and similar structural labels do not by themselves prove bicycle permission. Only active/in-service facilities contribute matches; other statuses and their records remain available. Nothing infers physical protection from a shared-road designation.

The current capture contains LineStrings throughout: Waterloo responds in EPSG:4326; Kitchener and Cambridge respond in EPSG:26917. Normalized geometries use EPSG:4326, with matching in the routing pipeline's metre-based UTM 17N CRS. MultiLineStrings are supported and covered by synthetic tests, despite not occurring in this capture.

## Matching and coverage

The spatial index uses UTM 17N projected metres. LineString and MultiLineString parts are compared using local segment headings within 20 degrees and actual intersection with a 5 m flat-ended corridor. At least 5 m of aligned overlap is normally required (short edges require 80%, with an absolute 1 m minimum). Flat ends prevent extending a facility around an intersection or beyond its endpoints. This is a geometric association, never an inferred graph connection.

Context checks separate paths/cycle tracks from motor roadways. Protected facilities require a path edge or explicit OSM track/protected-lane evidence on the road. Conflicting available road names, overlapping eligible parallel graph segments and unverified bridge/tunnel/level geometry remain ambiguous. No nearest-edge-only assignment is used. Ambiguous candidates retain source IDs and reasons but do not contribute matched coverage.

Kitchener's explicit municipal `FEATURE_TYPE` bridge, underpass and overpass records are also withheld when their level cannot be verified against the graph. Virtual links are not claimed as physical infrastructure.

Each relationship retains its disjoint `[start_m, end_m]` intervals along the directed edge. Interval unions prevent double counting duplicate/overlapping records. Different categories on separate portions are retained separately; overlapping contradictory categories are flagged rather than ranked by comfort. The current conservative implementation withholds the entire conflicting relationship, including any uncontested portion. Fractions are clamped to 0–1; lengths use projected geometry rather than replacing the router's existing geodesic distance.

**Direction is a separate uncertainty.** Current municipal fields do not establish travel direction relative to OSM geometry. Digitization direction, Kitchener's `ROADSEGMENT_SIDE`, and the word “contraflow” cannot establish that mapping. These associations retain `directional_applicability=unknown`, with **zero confirmed directional coverage**. Opposite directed edges can reference the same spatial facility without either being claimed as directionally verified. Explicit forward/reverse/bidirectional evidence is supported by the matcher and tested. Existing contraflow/access restrictions and raw OSM cycling tags are preserved separately.

When a source explicitly establishes forward/reverse travel, matching checks the local heading of each overlapping source/edge segment. It does not use the facility's overall endpoint bearing, which can point the wrong way on a hairpin. Only correctly directed partial intervals contribute; portions with contradictory self-retracing headings are withheld. Multipart source direction remains ambiguous unless its applicability can be established.

Edge status distinguishes `matched`, `ambiguous`, `no_match`, and `unavailable_or_outside_coverage`. No match is not evidence that infrastructure does not exist. Boundary/buffer edges without applicable municipal coverage are distinguished from in-city unmatched edges.

## Commands and interface

Run from the repository root using bash:

```bash
cd backend
uv sync --frozen --extra pipeline
uv run python -m pipeline.cycling_matching build --refresh
uv run python -m pipeline.cycling_matching report
uv run python -m pipeline.cycling_matching validate
uv run python -m pipeline.cycling_route --validate-kwc
uv run python -m pytest -q
uv run ruff check .
```

`build --refresh` performs a fresh complete three-city capture and builds the cache. `build --rebuild` rebuilds from the last complete local audit without API requests. Plain `build` reuses a compatible cache. `validate` records nearby matched/ambiguous examples for the six already verified KWC landmarks without geocoding. Source files, SQLite cache, coverage report, location examples and route validation artifacts stay under Git-ignored `backend/data/raw/` and `backend/data/processed/`.

```python
from safepath.cycling_router import get_cycling_router
from safepath.cycling_attributes import CyclingRoadAttributes
from safepath.cycling_facilities import CyclingInfrastructureAttributes

router = get_cycling_router()
edge = router.edges[0]
with CyclingRoadAttributes(router) as roads, CyclingInfrastructureAttributes(router) as facilities:
    road = roads.get(edge.u, edge.v, edge.key)
    infrastructure = facilities.get(edge.u, edge.v, edge.key)
    # categories: per-type matched_length_m and coverage_fraction
    # matches / ambiguous: source_id, intervals, direction, confidence/reason
    # confirmed_directional_coverage_fraction excludes unknown direction
    for match in infrastructure['matches']:
        original = facilities.feature(match['source_id'])
```

Both readers are explicit and read-only; use one per thread. Normal startup/lookup performs neither municipal requests nor geometric rematching. Cache publication is atomic and identities bind the graph content, boundaries, normalized source snapshot, schema and relevant matching code. Incompatible/missing caches fail with the rebuild command. Step 4's cache is not replaced or regenerated.

## Validation results

Fresh three-city capture and full graph build on 2026-11-21; all 4,194 geometries were valid, with no rejected or duplicate source IDs. Feature totals below are by publisher; edge totals are by actual geometry midpoint within municipal boundaries. A “matched feature” has at least one confident partial association, not necessarily its entire length matched. Features with no confident association but at least one uncertain candidate are counted as ambiguous; these three feature groups are disjoint. The report additionally counts matched features that also have ambiguous candidates elsewhere.

| Area | Fetched / valid features | Matched features | Ambiguous-only | Unmatched | Matched directed edges | Edge share | Matched directed km |
|---|---:|---:|---:|---:|---:|---:|---:|
| Waterloo | 1,024 / 1,024 | 809 | 12 | 203 | 4,453 | 3.885% | 146.340 |
| Kitchener | 1,629 / 1,629 | 890 | 80 | 659 | 3,375 | 2.121% | 127.569 |
| Cambridge | 1,541 / 1,541 | 1,055 | 116 | 370 | 12,043 | 11.894% | 352.756 |
| Entire buffered KWC graph | 4,194 / 4,194 | 2,754 | 208 | 1,232 | 20,208 | 5.246% | 657.991 |

The overall denominator is all **385,211 directed edges**. The buffer contributes another **337 matched edges / 31.326 directed km** beyond the three city rows. Overall there are **1,735 ambiguous edges**, **353,445 in-city unmatched edges**, and **9,823 unavailable/outside-coverage edges**. Edges with a confident match may also retain uncertain candidates. Source-unclassified records (257) remain present and do not generate confirmed facility types.

Directed kilometres count permitted graph travel directions separately. Merging coverage once per original OSM source segment gives **373.264 km**; a planar geometric union on a 1 cm reporting grid also gives approximately **373.265 km**, removing coincident copies across sources. These are geometric associations, not surveyed unique municipal corridor lengths. Neither measure sums overlapping municipal features twice within an edge.

| Infrastructure type | Matched directed km |
|---|---:|
| Painted bike lane | 261.225 |
| Shared roadway / signed route | 162.076 |
| Multi-use path | 102.004 |
| Other bicycle facility | 94.339 |
| Cycle track | 15.804 |
| Protected bike lane | 12.382 |
| Buffered bike lane | 10.160 |

The final matching/cache build took **69.607 seconds**, excluding graph loading and acquisition. Its local SQLite file is approximately **164 MiB**. Runtime cache reads require no API requests or spatial matching.

Geometric examples inspected within 750 m of the six cached verified landmarks include Westmount Road North near UW (painted lane), King Street South near Uptown (cycle track), King Street West near Kitchener City Hall (marked shared-use), Jubilee Drive near Victoria Park (marked shared-use), Mill Creek Trail in Galt (multi-use primary), and King Street East near Preston Library (painted lane). Ambiguous examples include name conflicts at Water Street/King Street and Park Street/Jubilee Drive, and a Preston path with unverified grade separation. The saved city-wide examples also include Waterloo's ambiguous associations. This is source/graph geometry inspection, not satellite imagery review, an on-street survey, or certification that every association is correct.

**487 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** The tests include 37 new deterministic checks for classifications/provenance, projections, multipart geometry, parallel paths/roads, local alignment, grade separation from both publishers and OSM, direction, partial overlaps, duplicate/conflicting records, unavailable data, cache reuse/invalidation and unchanged routes. All six real route checks retained identical network/total distances, snaps, edge counts and complete exported GeoJSON against the Step 4 baseline. Their network distances remain **2,467.718 m**, **1,071.822 m**, **6,061.331 m**, **3,351.322 m**, **20,274.222 m** and **2,084.506 m** respectively (UW fragment fallback last). The authoritative graph content hash remains unchanged.

A further integrity run checked all **385,211 cached rows** for exact keys, finite bounded coverage and unknown-direction semantics, opened road and infrastructure attributes together for the real route edges, and confirmed identical complete route responses before/after reads and an unchanged SciPy routing matrix. Cache reuse took **0.046 s**, excluding graph loading, without matching. The existing Step 4 derivative had pre-existing stale code fingerprints; it was regenerated with its existing command from saved traffic observations, with no new traffic requests or road-attribute code changes.

The attributes are available as inputs for Step 6, which has not been implemented. Step 6 must distinguish spatial association from **unknown directional applicability**, ambiguous candidates and absent data; it must not turn those into confirmed directional protection. Conservative matching intentionally leaves some legitimate facilities unassigned, particularly offset lanes, conflicting names, structures, indistinguishable parallel geometry and unknown municipal categories. Survey accuracy, source completeness, missing grade/direction fields and heuristic geometric thresholds remain limitations.
