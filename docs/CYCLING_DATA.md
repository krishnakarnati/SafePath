# Cycling data foundation

Step 1 adds storage and an ArcGIS metadata check. Step 2A adds a local GeoJSON pilot for the Waterloo and Kitchener cycling infrastructure layers.

## Existing architecture

FastAPI starts at `safepath.api:app`. Its lifespan loads a feature store and the API exposes routing, map layers, feedback, study, buddy, and spoken requests. The pedestrian router snaps locations with SciPy's spatial index and uses SciPy sparse-graph Dijkstra for fastest, balanced, and comfort routes. It handles departure-dependent penalties for conditions such as lighting and opening hours. The frontend and prototype consume walking data or mock it. The bike shop category in the frontend refers to a place type.

`pipeline.fetch` uses OSMnx to build a walking NetworkX multigraph and caches it as GraphML. It also uses Overpass for POIs, lamps and named roads and ArcGIS for municipal lamps. `pipeline.build` reduces walking edges to one undirected segment per node pair, spatially matches features in projected coordinates and writes the NPZ and compressed JSON feature store. `safepath.store` loads those files or PostgreSQL into NumPy arrays and a SciPy graph. The weekly refresh workflow runs the pedestrian fetch, build and PostGIS loader.

Supabase supplies PostgreSQL/PostGIS through psycopg. Existing migrations define the walk graph, feature metadata, POIs and their segment links, streetlights, surveys, feedback, accounts and historical segment ID mappings. Existing settings include `SAFEPATH_DATA_DIR`, `SAFEPATH_DATA_SOURCE` (defaults to `file`), `DATABASE_URL` and `CORS_ORIGINS`. The project uses uv and puts OSMnx, GeoPandas and Requests in the optional `pipeline` extra. The metadata check uses Python's standard library and needs no credentials or environment settings.

## Source metadata

All municipal sources expose layer 0, ArcGIS polyline geometry, an integer `OBJECTID` and no GlobalID in the current layer metadata. Their query formats include Esri JSON, GeoJSON and PBF, and all advertise offset pagination.

| Layer | Native CRS / response cap | Fields to retain and validate |
| --- | --- | --- |
| [Waterloo Cycling Infrastructure](https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/CyclingInfrastructure/FeatureServer/0?f=pjson) | EPSG:4326 / 1,000 | `ASSET_ID`, `ASSET_TYPE`, `LIFECYCLESTATUS`, `STREET`, `INSTALLDATE`. The layer describes bicycle lanes, bicycle boulevards, paved shoulders and signed routes. |
| [Kitchener Cycling Infrastructure](https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Cycling_Infrastructure/FeatureServer/0?f=pjson) | EPSG:26917 / 2,000 | `ACTIVETRANSPORTID`, `CATEGORY`, `SUBCATEGORY`, `FEATURE_TYPE`, `STATUS`, `ROADSEGMENTID`, `ROADSEGMENT_SIDE`, `UPDATE_DATE`. The service describes bicycle lanes, signed bicycle routes and pathways. |
| [Kitchener Traffic Volumes](https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Traffic_Volumes/FeatureServer/0?f=pjson) | EPSG:26917 / 2,000 | Integer `AADT` (annual average daily traffic), text `AADT_YEAR`, `ROADSEGMENTID`, `CARTO_CLASS`, `FLOW_DIRECTION`, `SOURCE` and `SOURCE_DATE`. Retain the original year and direction semantics. |

For the pilot, query the two municipal layers as published. First obtain the object IDs, then fetch bounded batches by ID. The fetcher checks transfer-limit flags and reconciles all returned IDs before publishing the local export. A future database import can retain the Esri JSON feature and source CRS and promote single lines to MultiLineString. Use a projected CRS for distance and overlap checks. [Esri layer query documentation](https://developers.arcgis.com/rest/services-reference/enterprise/query-feature-service-layer/)

Use OSMnx with `network_type="bike"`, `simplify=False` and `retain_all=True` as the starting point for the directed cycling network. Validate the filter and direction handling against local access, one-way and bicycle contraflow examples. Preserve OSM node and way IDs and extend the way tag list for bicycle access and infrastructure, including applicable `cycleway:*` and `oneway:bicycle` keys. Use `highway` for OSM road classification. Signed route relations may require an explicit OSM relation query if the street graph lacks route membership. [OSMnx user reference](https://osmnx.readthedocs.io/en/stable/user-reference.html)

### Coverage and licences

- The supplied traffic layer is from Kitchener. Waterloo AADT coverage, record completeness and count years remain unmeasured. The published cycling fields have no authoritative protection flag in these schemas. Validate category values, operational statuses, identifier uniqueness and directional volume semantics before normalizing any of them. Leave unknown values as SQL NULL. [Kitchener traffic field metadata](https://app2.kitchener.ca/appdocs/GISImages/GIS_Web_External/GIS_Metadata_Open_Data/Traffic_Volumes.html)
- Both Kitchener ArcGIS items specify the city's Open Government Licence, which permits reuse and makes attribution optional. It excludes certain third-party rights and implied endorsement. [Kitchener open data licence](https://www.kitchener.ca/council-and-city-administration/data-and-maps/open-data-licence/)
- Waterloo's portal refers to its Open Data Licence. The cycling item's ArcGIS licence and attribution fields are blank. Confirm the terms applicable to that item before redistribution. [Waterloo open data portal](https://data.waterloo.ca/) · [Waterloo cycling item](https://www.arcgis.com/home/item.html?id=416741dbcb40451899b84ca7e10a80ee)
- OSM data is licensed under ODbL. Preserve attribution and assess share-alike obligations before publicly distributing or using an OSM-derived database. [OpenStreetMap copyright and licence](https://www.openstreetmap.org/copyright)

## Storage and refresh

The migration creates a private `cycling` schema with PostGIS geometry, GiST indexes and row-level security. The existing backend database owner can write to it.

| Table | Role and identity |
| --- | --- |
| `sources` | Stable source key, publisher, dataset kind, URLs, layer metadata, and check timestamp. |
| `municipal_features` | Raw infrastructure and traffic payload keyed by source and record ID, with a nullable normalized line geometry and source/import timestamps. |
| `nodes` | OSM node ID and point. |
| `edges` | Stable directed edge ID, endpoints, OSM way ID, road class, tags, and geometry. |
| `edge_matches` | Many-to-many link between edges and municipal records, with match method, timestamp, and nullable AADT, year, infrastructure type and protection. |

Choose a verified durable municipal identifier per layer. Check `ASSET_ID` and `ACTIVETRANSPORTID` for uniqueness and stability and retain `OBJECTID` in the raw payload. Treat `OBJECTID` as layer-scoped and reconcile service republishes before accepting it as a persistent fallback. `ROADSEGMENTID` is a potential municipal join key whose cardinality needs validation. It is separate from OSM IDs. For graph edges, derive identity from way ID, directed endpoint IDs and a repeatable discriminator if the way repeats the same node pair. OSMnx edge keys are scoped to a graph build. Genuine topology edits can change edge IDs and may require rematching.

Stage and validate a complete source capture before transactional upserts on the declared primary keys. Set the import timestamps on updates and retain multiple observations where supported by source identity. Handle missing records only after a verified complete run so a failed fetch cannot remove data. Build municipal-to-OSM matches from distance, direction, overlap and supporting attributes. An edge can match several municipal records and one municipal feature can span several edges. Keep source geometry and source observations available for inspection.

## Verify and apply

From the repository root in PowerShell, verify municipal metadata and run the backend suite.

```powershell
Set-Location backend
uv run --locked python -m pipeline.cycling
uv run --locked pytest -q
Set-Location ..
```

On a linked Supabase development project with the earlier migrations applied, preview and apply pending migrations from the repository root.

```powershell
supabase db push --dry-run
supabase db push
```

In that project's SQL editor, verify the schema.

```sql
select tablename, rowsecurity
from pg_tables
where schemaname = 'cycling'
order by tablename;
```

Expect five tables with row security enabled. The repository uses forward migrations. If rollback is needed, use a reviewed forward migration after confirming whether cycling records need to be retained.

## Local infrastructure pilot

From the repository root in PowerShell:

```powershell
Set-Location backend
uv run --locked python -m pipeline.cycling_infrastructure --max-records 30 --page-size 10
```

The record limit is per municipality. The pilot chooses the lowest ArcGIS object IDs in each layer, so it is reproducible against an unchanged publication and may miss uncommon categories. The default export is `backend/data/processed/cycling_infrastructure_pilot.geojson` from the repository root. The directory is Git-ignored. Use `--output` to select a different local path.

Each exported feature preserves the municipal asset ID, the layer-scoped ArcGIS object ID, all raw attributes, the original category and lifecycle/status. The exporter maps known labels, retains unknown labels as `unknown`, and includes any status when its geometry is valid. Kitchener's `SUBCATEGORY` describes the facility while `FEATURE_TYPE` describes the structure or link. Waterloo's published `Signed Route with Mixed Traffi` is retained verbatim. Separation labels are preserved as a category without assigning a physical protection flag.

Each feature page identifies the response CRS. The exporter converts its line parts to WGS 84 in longitude/latitude order and checks each vertex against broad regional bounds. Geometry failures are logged with the source and ArcGIS ID. The per-city summary reports fetched, valid, invalid and normalized counts. The export is replaced only after both sources have returned complete fetch responses. Municipal asset ID uniqueness and durability still need checking across the full layers before database insertion.
