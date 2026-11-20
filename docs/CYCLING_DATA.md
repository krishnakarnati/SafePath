# Cycling data foundation — Step 2B.1

This step captures and audits the published Waterloo, Kitchener and **Cambridge, Ontario** cycling layers and prepares a private PostGIS schema. It does not connect to Supabase, load database records, construct a graph, match facilities to road edges, change walking routes, or add cycling scoring/UI.

Step 2B.2 now adds a **disposable-local-only importer**; see [CYCLING_IMPORT.md](CYCLING_IMPORT.md) for its architecture, safety checks, commands and validation. The audit command remains read-only and independent of the importer. No Supabase deployment has occurred.

## Verified full capture

The **2026-11-19** capture retrieved **4,194 records**. [CYCLING_AUDIT.md](CYCLING_AUDIT.md) contains every original category/count, statuses, missing fields, geometry results and extents. [CYCLING_AUDIT.json](CYCLING_AUDIT.json) also records field definitions, duplicate groups, rejected IDs/reasons, source metadata, reconciliation evidence and ID-set hashes.

| Municipality | Available / fetched / unique OIDs | Valid / rejected geometry | Missing/invalid municipal IDs | Duplicate asset groups / OID rows |
|---|---:|---:|---:|---:|
| Waterloo | 1,024 / 1,024 / 1,024 | 1,024 / 0 | 0 | 0 / 0 |
| Kitchener | 1,629 / 1,629 / 1,629 | 1,629 / 0 | 0 | 0 / 0 |
| Cambridge | 1,541 / 1,541 / 1,541 | 1,541 / 0 | 0 | 0 / 0 |

No duplicate ID-index rows or repeated feature-page rows were observed. Identical repeated page rows are detected/reported; conflicting duplicates fail retrieval. Duplicate civic IDs never cause a record to be discarded. Municipal identifiers are complete and unique **in this capture**; stability across updates is not proven.

All observed statuses normalize to `active`: Waterloo `Active` **1,024**, Kitchener `ACTIVE` **1,629**, Cambridge `IN SERVICE` **1,541**. Planned, proposed, under-construction, retired, removed, inactive and unknown statuses remain distinguishable in code/storage and are retained in the audit. Cambridge has one missing `TYPE`, retained as `unknown`.

Every current geometry is a LineString. Multipart conversion is supported and tested, even though none occurred in this capture. No geometry was simplified or clipped to city boundaries. Zero rejections is a measured result, not a guarantee about future publications.

## Sources and identifiers

| Source | True OID / municipal ID | Native CRS | Response cap / pagination |
|---|---|---|---|
| [Waterloo Cycling Infrastructure](https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/CyclingInfrastructure/FeatureServer/0?f=pjson) | `OBJECTID` / integer `ASSET_ID` | EPSG:4326 | 1,000 / advertised |
| [Kitchener Cycling Infrastructure](https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Cycling_Infrastructure/FeatureServer/0?f=pjson) | `OBJECTID` / integer `ACTIVETRANSPORTID` | EPSG:26917 | 2,000 / advertised |
| [Cambridge Bikeway Network](https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/2?f=pjson) | `OBJECTID_1` / string `ASSSET_ID` | EPSG:26917 | 10,000 / advertised |

Cambridge was verified using the [supplied Ontario GeoHub dataset](https://geohub.cambridge.ca/datasets/423bf24abf76441cad8a1f4b8b982ede/explore), its [ArcGIS item metadata](https://www.arcgis.com/sharing/rest/content/items/423bf24abf76441cad8a1f4b8b982ede?f=pjson), owner **`cambridge.ca`**, and the declared MapServer URL. The published `OBJECTID` is a double-valued attribute, **not the OID**. `ASSSET_ID` is the actual published spelling. `ASSET_TYPE` distinguishes `BIKE_ON_ROAD` **779** and `TRAIL` **762**; `TYPE` describes the facility. A trail/walkway/parking-lot category alone establishes neither bicycle access nor independent routability.

Waterloo's item is `416741dbcb40451899b84ca7e10a80ee`, owner `OpenData_Waterloo`; Kitchener's is `18817096d9ee49cca89f6a0d6092c2e7`, owner `KitchenerGIS`. None of these three layer schemas supplies a GlobalID.

Use stable source keys (`waterloo_cycling`, `kitchener_cycling`, `cambridge_cycling`) alongside a text record ID. In Step 2B.2, use audited municipal IDs only after confirming the provider's update contract. For missing/duplicate IDs, preserve distinct records using an explicitly source/publication-scoped OID fallback and flag reconciliation needs. Reconcile service republishes before upserts: changing an OID does not establish a new physical asset. `ROADSEGMENTID` is a municipal road reference, separate from asset and OSM IDs; its cardinality needs validation before joining.

## Capture and validation behaviour

`pipeline.cycling_audit` reuses the existing cycling client and shared `pipeline.arcgis.fetch_json` retries. There is no second HTTP client. It reads the full count and ID index, fetches sorted batches limited by both the service cap and a conservative 100 records, validates transfer flags and every requested ID, then rechecks counts, ID sets, field definitions and any advertised edit revision. Failed network/incomplete retrieval cannot publish a newly complete report/export.

An interrupted run may leave a timestamped **partial raw** directory. Only a successful final report/export marks completion. There is no resumable download cache: rerunning retrieves anew. Completeness means all published IDs, **not all real-world facilities** or a transactional server snapshot. Attribute/geometry edits without changing IDs may evade detection when no revision is exposed; Cambridge supplies no `editingInfo` revision. Raw capture files preserve native geometry, raw attributes, response EPSG, layer metadata and item metadata.

Every original label is retained. Known normalized categories distinguish conventional, buffered, separated and contraflow bike lanes, raised and generic cycle tracks, shoulders, signed/shared routes, multi-use paths, crossings, connectors and Cambridge trail/link types. Waterloo `Raised Cycle Track` becomes `raised_cycle_track`, distinct from Kitchener `CYCLE TRACK`. Waterloo's truncated `Signed Route with Mixed Traffi` remains verbatim in raw attributes. Unknown labels stay `unknown`; unusual connectors are not excluded. **Physical protection remains NULL for every feature**: category labels alone are insufficient evidence. JSON distinguishes normalized counts for all records from counts with accepted geometry.

Response CRS is required, with geometry-specific CRS taking precedence. `pyproj` transforms to WGS 84 with `always_xy=True`, preserving line parts and vertices in longitude/latitude order. Validation rejects empty/malformed/invalid lines, nonfinite/swapped coordinates and invalid CRS. The broad plausibility envelope is longitude **[-80.8, -80.15]**, latitude **[43.2, 43.7]**, including eastern Cambridge and municipal boundaries. It is not a city clip; a legitimate future outlier requires review. Rejected features remain in the raw capture and audit with their IDs/reasons, outside the valid GeoJSON export.

Git-ignored local artifacts:

- `backend/data/raw/cycling_audit/<UTC run>/{waterloo,kitchener,cambridge}.json`: full raw data and verification evidence.
- `backend/data/processed/cycling_infrastructure_kwc.geojson`: 4,194 accepted WGS 84 features.

Only small reports/source metadata are tracked. Final output files are individually replaced, not one atomic multi-file transaction; a disk/write failure requires checking timestamps and rerunning before consuming artifacts as a consistent set.

## Cross-municipal and regional coverage

EPSG:26917 municipal comparisons found **42 Waterloo/Kitchener feature pairs within 5 m**, **one Kitchener/Cambridge pair**, and zero Waterloo/Cambridge pairs. No pair had an exact line intersection longer than 1 m. Different digitization can hide coincident facilities from exact intersection checks. Proximity does not establish duplicates: parallel/bidirectional lanes and crossings may coexist. No records were removed. Pairwise intersection metres are not a deduplicated network length.

The authoritative [Region of Waterloo Cycling item](https://www.arcgis.com/home/item.html?id=dd32c6cf59f948a6befee1253dbc84a8), owner **`RegionOfWaterloo`**, describes regional facilities. Its [public ArcGIS proxy](https://utility.arcgis.com/usrsvcs/servers/dd32c6cf59f948a6befee1253dbc84a8/rest/services/OpenData/OpenData/MapServer/20?f=pjson) works; the declared origin requires a token (499). Metadata advertises polyline geometry, EPSG:26917, cap 1,000, pagination and OID `OBJECTID`.

Read-only aggregate queries found **1,568 regional records**, all `In Service`:

| Municipality attribute | Regional records |
|---|---:|
| Cambridge | 310 |
| Kitchener | 302 |
| Waterloo | 307 |
| North Dumfries | 152 |
| Wellesley | 101 |
| Wilmot | 185 |
| Woolwich | 211 |

Observed `OTM_FacilityType`: Conventional Bicycle Lane **859**, Paved Shoulder **610**, Cycle Track **65**, Physically Separated Bicycle Lane **34**. Additional separation attributes include pavement markings, curbs and rolled-curb/bollard labels, plus NULLs. They provide potential evidence for later review; no protection flags were assigned here. [CYCLING_REGIONAL_SOURCE.json](CYCLING_REGIONAL_SOURCE.json) preserves provenance, actual aggregates and permitted-value domains; domains are not observed counts.

There are **649 regional records in the four townships**, and the regional published extent extends beyond the three municipal extents. This is a candidate for rural/regional coverage. It is **not 1,568 guaranteed new facilities**: Kitchener already reports **546** municipal records with `OWNERSHIP=REGION`, Cambridge **155**. Kitchener also includes **16** `OWNERSHIP=WATERLOO` records. Ownership suggests overlap but is not a geometric match.

The exact regional-only gap count remains **unmeasured**: no regional infrastructure import or regional/municipal geometry comparison occurred. City inventories alone do not prove full township coverage or a connected network. Waterloo has no dedicated multi-use-path category in its published classification list; off-road completeness needs separate verification. Cambridge's trail/link categories likewise need bicycle-access validation. These inventories do not prove legal access, directionality, connectivity or safe passage.

## Licences and missing information

- **Cambridge:** the item links its [Open Data Licence PDF](https://maps.cambridge.ca/images/opendata/Open%20data%20licence.pdf), version 2.0, with required credit: **“Contains information licensed under the Open Government Licence – City of Cambridge.”** Reuse is subject to its terms, third-party-rights exclusions, non-endorsement and no warranty. Preserve attribution when later publishing the data. The item also disclaims fitness for other uses.
- **Kitchener:** its item states the [City's Open Government Licence](https://www.kitchener.ca/council-and-city-administration/data-and-maps/open-data-licence/); attribution is optional under that text. Preserve provider/licence metadata regardless. Third-party rights/endorsement are excluded and accuracy is not warranted.
- **Waterloo:** the [portal](https://data.waterloo.ca/) refers to an open-data licence, but this item's licence/attribution fields are blank. Confirm applicable item-specific terms before redistribution; unrestricted reuse is not assumed.
- **Region:** the item's licence link, `https://www.regionofwaterloo.ca/en/regional-government/open-data.aspx#Open-Data-Licence`, returned **404**. Verify current authoritative licence/credit before importing or redistributing regional data. Public query access alone is insufficient. No regional infrastructure was imported.
- **Future OSM:** [ODbL and attribution](https://www.openstreetmap.org/copyright) remain relevant; no OSM cycling download/graph was performed.

Missing values are measured field by field. Notable: Cambridge `TYPE` **1**, `SURFACE_MATERIAL` **47**, `STREET_NAME` **763**; Waterloo `INSTALLDATE` **2**, `STREET` **1**; Kitchener `WIDTH_M` **3**, `GRADE` **9**, plus many absent inspection/condition values. Complete tables are in the audit. Missing means NULL/empty string; nonempty values and numeric sentinels were not assumed correct. Current condition/access and long-term identifier reliability remain unverified.

## Prepared PostGIS schema

[`20261119000000_cycling_foundation.sql`](../supabase/migrations/20261119000000_cycling_foundation.sql) is **prepared only for deployment**. It has been applied only to disposable local test databases, which were removed afterward; no persistent local or remote application database was modified. Do not run `supabase db push` in Step 2B.1; it would include this pending migration.

| Private table | Purpose / identity |
|---|---|
| `cycling.sources` | Source metadata, publisher, municipality, native SRID/fields, licence/attribution, revision and verification/update times. |
| `cycling.import_runs` | Source-linked capture counts, hash and completion evidence; inconsistent counts cannot be marked complete. |
| `cycling.infrastructure_features` | `(source_key, source_record_id)` primary key; source-scoped OID uniqueness; deliberately nonunique municipal asset IDs. Raw attributes/geometry/CRS, classifications/lifecycle, nullable protection/road reference, source/import/update times, nullable MultiLineString4326 with validation state/reason. |
| `cycling.network_builds` | Future graph-build provenance, separate from municipal raw records. |
| `cycling.nodes` | `(network_id, osm_node_id)` key, Point4326. |
| `cycling.edges` | `(network_id, edge_id)` key, directed endpoint foreign keys within the build, OSM way IDs/tags, road class, length, LineString4326. |
| `cycling.edge_infrastructure_matches` | Many-to-many edge/feature evidence with method, distance, overlap, confidence and timestamp. |
| `cycling.traffic_observations` | Future source/observation key, nullable nonnegative AADT, year, direction, road reference/class, raw payload; separate years/directions stay separate. **No ingestion implemented.** |
| `cycling.edge_traffic_matches` | Future many-to-many edge/traffic links. |

Spatial fields have GiST indexes, with indexes on endpoints, OSM way IDs, source/import/asset/road references and category/status. Future ingestion should promote accepted single lines using `ST_Multi`. Missing/rejected geometry can remain raw with NULL normalized geometry, never falsely marked valid. Unknown values are nullable rather than fabricated false/zero values.

All nine tables enable RLS. Schema/table privileges are revoked from `PUBLIC`, `anon` and `authenticated`; backend owner access and explicitly granted `service_role` access are supported. No browser policy or PostgREST schema exposure is introduced. Existing public walking/account/feedback tables remain untouched.

Future stable directed edge IDs should encode way/endpoints/repeatable discriminators inside a build, not just OSMnx's build-local edge key. Topology edits can change IDs and require rematching. No graph building or matching is implemented here.

## Migration history and validation limits

Repository history shows the older `20261118000000_cycling_foundation.sql` proposal in `31c021f`, removed/deferred by `ddd1832`. It is absent from the current migration set. No previous migration was rewritten; the new proposal has a new timestamp. Whether the old proposal was manually installed in **any** developer/staging/production database is **unknown**: repository history cannot establish remote applied state, and no remote database was contacted.

The new migration initially passed PostgreSQL syntax parsing (**31 statements**). After Docker became available, it and the expanded [disposable SQL checks](../supabase/tests/cycling_foundation.sql) **passed on PostgreSQL 16.9 / PostGIS 3.5.2**, both with a fresh PostGIS installation in `public` and with PostGIS preinstalled in `extensions`. Execution verified 9 tables, 25 indexes, 9 RLS policies, spatial queries, constraints, repeated upserts and actual backend/browser-role behaviour. No migration fixes were required. See [the validation report](CYCLING_MIGRATION_VALIDATION.md) for exact versions, isolation, results, fixture correction and cleanup. This local validation does not establish remote Supabase applied state or role/extension configuration.

## Exact rerun commands

From the repository root, following the backend README convention:

```powershell
cd backend
uv sync --extra pipeline
uv run --locked python -m pipeline.cycling
uv run --locked python -m pipeline.cycling_audit --page-size 100
uv run --locked pytest -q
uv run --locked ruff check .
```

The metadata CLI also checks existing Kitchener traffic metadata without fetching traffic records. The audit always captures all three municipal layers, with no pilot record limit. `--raw-dir`, `--output`, `--report` and `--markdown` can select different artifacts. Live counts may change later.

The old bounded pilot remains available, defaulting to the original two cities for compatibility. To include Cambridge explicitly:

```powershell
uv run --locked python -m pipeline.cycling_infrastructure --municipalities waterloo kitchener cambridge --max-records 30 --page-size 10
```

**Validation:** 206 backend tests passed, including 60 focused cycling tests; Ruff passed. The live capture reconciled every municipal ID. Tests cover Cambridge field semantics, multipart/eastern-Cambridge geometry, unknown labels/statuses, duplicate assets/IDs, missing fields, changed indexes, raw geometry preservation, report generation, failed-page publication safety and existing walking/API behaviour. No frontend or walking source changed.

## Step 2B.2 preflight — no deployment yet

Acquisition/audit code is ready for the next step. Database deployment is conditional on the remaining checks:

1. Confirm Waterloo's applicable licence and municipal identifier/update contracts. Resolve the Region's licence before considering that additional source.
2. Ask each database owner to inspect `supabase_migrations.schema_migrations` for versions `20261118000000`/`20261119000000`; read `select to_regnamespace('cycling');` and inspect any existing cycling tables/policies. If an earlier schema exists, compare it and prepare an additive reconciliation. Do not drop/reset it or relabel a migration as applied.
3. **Local disposable validation completed successfully**; repeat it if the migration changes or when checking a different database environment. From the repository root, the following commands run the same SQL checks with synthetic Supabase roles:

   ```powershell
   docker run --name safepath-cycling-check -e POSTGRES_PASSWORD=local-test-only -d postgis/postgis:16-3.5
   docker exec safepath-cycling-check pg_isready -U postgres
   # Wait for accepting connections before continuing.
   docker exec safepath-cycling-check psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;'
   docker cp supabase/migrations/20261119000000_cycling_foundation.sql safepath-cycling-check:/tmp/migration.sql
   docker cp supabase/tests/cycling_foundation.sql safepath-cycling-check:/tmp/check.sql
   docker exec safepath-cycling-check psql -U postgres -v ON_ERROR_STOP=1 -f /tmp/migration.sql
   docker exec safepath-cycling-check psql -U postgres -v ON_ERROR_STOP=1 -f /tmp/check.sql
   docker rm -f safepath-cycling-check
   ```

   This is a dedicated test container with no host port, existing volumes or production credentials; the removal command affects only that named test container. Never substitute a production Supabase URL.

4. Review extension placement/roles in staging and obtain Step 2B.2 deployment authorization before applying anything. The new SQL supports PostGIS in `public` or `extensions` and deliberately fails if `cycling` already exists rather than masking an incompatible schema.
5. The Step 2B.2 [local importer](CYCLING_IMPORT.md) implements transactional upserts, raw-record retention, identity checks and import/source timestamps. It refuses Supabase and other unverified targets. Review a separately authorized deployment policy before using it outside disposable testing. Missing-record retirement remains unimplemented; partial imports never delete data.

Regional merging, traffic acquisition, OSM cycling graph/access validation, edge matching and comfort scoring remain later work. Step 2B.1 stops here.
