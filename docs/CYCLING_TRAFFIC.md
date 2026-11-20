# KWC cycling road attributes (Step 4)

This offline pipeline adds a **separate local SQLite attribute cache**, not routing costs or graph edits. All retained directed/parallel cycling edges receive a record, including edges with unknown traffic data. Walking, public APIs, frontend, PostGIS and Supabase are unchanged.

## Sources and data meaning

Official sources checked and captured on 2026-11-20:

| Source | Layer | Captured records | Numeric AADT-field values |
|---|---|---:|---:|
| Kitchener | [Traffic Volumes](https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Traffic_Volumes/FeatureServer/0) | 5,429 | 5,418 |
| Waterloo | [Roads](https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/Roads/FeatureServer/0) | 3,475 | 0 |
| Cambridge | [Traffic Counts](https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/3) | 3,862 | 3,719 |
| Region of Waterloo | [Roads](https://utility.arcgis.com/usrsvcs/servers/ab85e142e5de445aa75a678b049048dd/rest/services/OpenData/OpenData/MapServer/2) | 20,187 | 3,364 |

The regional layer explicitly aliases its AADT field **AADT_2022**. Kitchener provides per-record `AADT_YEAR`; Cambridge provides no observation year or flow-direction field. Waterloo exposes AADT/date/source fields, but they were all empty in this capture. The normalized regional snapshot has 20,105 usable geometries; 82 outside the broad KWC coordinate-validation bounds were rejected with IDs/reasons, with original records retained in the raw capture. Regional coverage extends beyond these three cities; source origin never determines the municipality of an enriched edge.

**Reported AADT is not proof of a measured count.** [Kitchener's road metadata](https://app2.kitchener.ca/appdocs/GISImages/GIS_Web_External/GIS_Metadata_Open_Data/Roads.html) allows estimated AADT and other collection types, but the published traffic layer does not expose `AADT_TYPE`. The current four layers do not establish collection methods per count. Consequently the pipeline preserves official reported values, verifies their AADT field/type, and sets `measurement_status=method_unknown`; it does not label them as verified measured observations. Measured coverage requires an explicit observed-count method and is reported separately. No missing count, year or speed is estimated. An explicitly supplied estimate or non-AADT count remains separate and cannot populate verified AADT.

Flow-direction fields describe road flow; they are not independent observation-direction surveys. Known two-way roads retain their whole-road total on each eligible directed cycling edge, labelled `bidirectional_road_total`. These repeated values must **not be summed** into corridor counts. Forward/reverse road-flow records require consistent geometry direction. Cambridge counts with unknown flow remain available as observations but do not produce a confident directed-edge AADT assignment. Regional observations can provide coverage in Cambridge where they pass all checks.

Municipal speed fields are retained raw in observations but are not substituted for OSM limits: current published field definitions/units have not been verified consistently across the four sources. OSM explicit `maxspeed` values provide the normalized speed layer for every city. The older [Waterloo Main Roads layer](https://gis.waterloo.ca/maps/rest/services/Public/Public_Base/MapServer/9) and Cambridge Roads Centrelines were examined; the selected layers above avoid duplicate acquisition and supply the relevant fields. The supplied [regional 2024 PDF URL](https://www.regionofwaterloo.ca/en/doing-business/resources/AADT_Volume-Report2024.pdf) returned HTTP 404; the verified machine-readable regional layer is used instead.

Reuse terms were checked through Kitchener's captured ArcGIS item licence, [Waterloo's user licence](https://data.waterloo.ca/pages/open-data-licence), [Cambridge's licence](https://maps.cambridge.ca/images/opendata/Open%20data%20licence.pdf) and the [Region's current licence page](https://www.regionofwaterloo.ca/government-and-council/transparency-and-accountability/open-data/). Contains information licensed under the Open Government Licence – City of Cambridge; contains information provided by the Cities of Waterloo and Kitchener and the Regional Municipality of Waterloo under their respective licences. OSM attribution/provenance remains in the existing graph. Data is supplied as-is, without endorsement.

## Acquisition, matching and caching

Run from the repository root (bash):

```bash
cd backend
uv sync --frozen --extra pipeline
uv run python -m pipeline.cycling_traffic --refresh
uv run python -m pipeline.cycling_enrichment build
uv run python -m pipeline.cycling_enrichment report
```

Acquisition uses the existing ArcGIS retry, ID-index reconciliation, duplicate validation and coordinate-transform utilities. Batches are capped at 100 IDs to avoid proxy URL limits. Counts, ID sets and available layer revisions are checked before/after capture; this is not an atomic server snapshot. Individual unavailable sources are recorded rather than replaced with invented data. Run acquisition without `--refresh` to re-normalize saved captures without API requests. If a source changes during capture, retry acquisition; failed captures are not published as complete.

The matcher uses UTM 17N spatial indexes, normalized road names, compatible road classifications, local heading (within 20 degrees), and at least 85% overlap in an 8 m source corridor. A nearest-road lookup alone never suffices. It excludes separate trails, short intersection geometry, source endpoints, uncertain bridges/tunnels/levels, unallocated divided-road totals, competing parallel OSM roads and ambiguous same-source segments. Known one-way motor carriageways cannot receive a bidirectional centreline total. Unknown or conflicting cases remain unmatched/ambiguous with reasons and source IDs. Among unambiguous eligible sources, the latest known year takes precedence; same-year conflicting values stay ambiguous. Counts are never added together. Geometric matching confidence is heuristic, not a surveyed or manually certified association; absent OSM level tags cannot establish real-world grade separation.

Raw captures are in `backend/data/raw/cycling_traffic/`. Normalized observations, edge SQLite cache and `coverage.json` are in `backend/data/processed/cycling_traffic/`. All are covered by existing Git-ignore rules. Each observation retains source IDs, raw attributes/counts, dates, geometry, CRS and quality flags. Cache publication is atomic. The cache identity binds the graph content hash, complete normalized-source file hash, schema and relevant normalization/matching code. A stale cache must be rebuilt explicitly; normal reads never call municipal services or repeat matching.

```bash
uv run python -m pipeline.cycling_enrichment build --rebuild
uv run python -m pytest tests/test_cycling_enrichment.py -q
uv run python -m pytest -q
uv run ruff check .
uv run python -m pipeline.cycling_route --validate-kwc
```

## Python interface

```python
from safepath.cycling_router import get_cycling_router
from safepath.cycling_attributes import CyclingRoadAttributes

router = get_cycling_router()
with CyclingRoadAttributes(router) as attributes:
    edge = router.edges[0]
    road = attributes.get(edge.u, edge.v, edge.key)
    # road_classification: raw, category, values, status, source
    # speed_limit: raw, kmh, values_kmh, conditional_raw, status, source
    # aadt/year/source/source_id/scope; aadt_type_verified vs aadt_measurement_verified
    # traffic_match: status, confidence, reason, source_ids, rejected candidates
    # availability: road_class, speed, reported_aadt, measured_aadt
    if road['aadt_source_id']:
        observation = attributes.observation(road['aadt_source_id'])
```

The reader is explicit, local and read-only. Use one reader per thread or open it for a calculation batch. Unknown values remain `None`; raw OSM classifications are retained, `_link` classes normalize to their parent, unusual values are `other`, conflicting list classes stay ambiguous. Numeric/km/h/mph speeds are supported; conflicting multiple values, symbolic limits and conditional values remain unknown. The current graph snapshot did not retain every possible conditional/directional speed tag; the pipeline cannot reconstruct omitted tags. Future comfort routing can use classification/speed without AADT and must consider provenance, method uncertainty and missingness. No comfort scoring is implemented here.

## Geographic coverage and route validation

Coverage uses the midpoint of each actual edge geometry against the three cached municipal polygons. Shared-boundary midpoints and the existing 500 m network buffer are reported separately; overall coverage includes the **entire** graph. Directed counts include both travel directions and parallel edges, not unique kilometres. `coverage.json` contains per-city counts/percentages, unmatched/ambiguous/rejected counts, source status and observation totals.

Full-cache results on 2026-11-20:

| Geography | Directed edges | Road classification | Normalized OSM speed | Matched reported AADT | Verified measured AADT |
|---|---:|---:|---:|---:|---:|
| Waterloo | 114,632 | 114,632 (100%) | 28,379 (24.76%) | 1,858 (1.62%) | 0 (0%) |
| Kitchener | 159,158 | 159,158 (100%) | 73,182 (45.98%) | 47,918 (30.11%) | 0 (0%) |
| Cambridge | 101,253 | 101,253 (100%) | 10,023 (9.90%) | 2,822 (2.79%) | 0 (0%) |
| Complete KWC graph, including buffer | 385,211 | 385,211 (100%) | 113,201 (29.39%) | 53,178 (13.81%) | 0 (0%) |

An additional **10,168 edges** lie in the existing network buffer outside the city polygons, with 580 reported-AADT associations; no midpoint was assigned to the shared-boundary group. Thus the three city totals do not add to the buffered graph total. Every edge is missing **verified measured** AADT; this is a provenance gap, not an assertion that no counts were collected. Reported AADT is missing on **112,774 Waterloo**, **111,240 Kitchener**, **98,431 Cambridge** and **332,033 overall** edges. Ambiguous/rejected edge matches respectively: **1,229 / 33,653**, **2,386 / 45,776**, **1,094 / 16,935**, and **4,751 / 98,044 overall**. Rejected totals include separate paths and other intentionally ineligible motor-traffic associations, not acquisition failures.

The cache includes **32,871 normalized source records**, **12,501 valid numeric traffic values**, **22,449 geometrically associated source records** (including road records without counts), and **5,437 distinct source observations used for AADT associations**. Classifying source geometries against the actual city polygons gives **517 numeric observations in Waterloo**, **6,446 in Kitchener**, **4,494 in Cambridge** and **1,044 outside those cities**. These combine all four publishers, rather than assuming a source's publisher determines its geographic coverage; regional observations extend beyond the graph's buffer. A source road observation can cover multiple short OSM edges and both permitted cycling directions; these counts are not additive traffic measurements. The final matching/coverage/SQLite build took **76.72 seconds** after graph loading on this machine (initial run: 109.57 s). The resulting local SQLite cache is about **685 MiB**; source/derived artifacts stay ignored and are not needed in Git.

**447 backend tests passed, 8 database-dependent tests skipped; Ruff passed.** Tests also verify that source changes during a build cannot publish a cache labelled with the wrong source version. All six existing real KWC checks, including the UW fragment fallback, passed and retained the exact Step 3C network/connector distances, edge counts and snaps. A further check verified exact attribute identity/provenance for 1,183 real route edges and unchanged full route responses after opening the attribute cache. Cache reuse completed in 0.31 seconds without matching in the initial real-cache check (graph load excluded). The authoritative graph content hash stayed unchanged. Unknown measured traffic, low speed-limit coverage in Cambridge, incomplete conditional speed tags, heuristic geometric associations and absent turn-restriction enforcement remain limitations for future comfort routing. No Step 5 or Step 6 functionality was started.
