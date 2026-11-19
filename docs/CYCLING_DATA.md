# Cycling data foundation

The ArcGIS metadata check and local GeoJSON pilot cover the Waterloo and Kitchener cycling infrastructure sources. Database ingestion and its migration are planned for Step 2B.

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

## Proposed Step 2B storage and refresh

Use a private `cycling` schema with WGS 84 PostGIS geometry, GiST indexes on spatial columns, and row-level security on each table. Restrict schema access to backend roles and use the existing backend owner connection for ingestion.

| Table | Role and identity |
| --- | --- |
| `sources` | Stable text source key as primary key, publisher, dataset kind, source and optional licence URLs, JSONB layer metadata, and check timestamp. |
| `municipal_features` | Primary key on source key and record ID. Store raw infrastructure and traffic payloads as JSONB, a nullable WGS 84 MultiLineString, and source update and import timestamps. |
| `nodes` | OSM node ID as primary key, source foreign key, WGS 84 Point, and import timestamp. |
| `edges` | Stable directed edge ID as primary key, source and endpoint foreign keys, OSM way ID, nullable road class, JSONB tags, WGS 84 LineString, and import timestamp. |
| `edge_matches` | Primary key on edge ID, source key, and record ID. Foreign keys link the edge and municipal feature. Store match method and timestamp, with nullable AADT, positive count year, infrastructure type, and protection flag. |

Choose a verified durable municipal identifier per layer. Check `ASSET_ID` and `ACTIVETRANSPORTID` for uniqueness and stability and retain `OBJECTID` in the raw payload. Treat `OBJECTID` as layer-scoped and reconcile service republishes before accepting it as a persistent fallback. `ROADSEGMENTID` is a potential municipal join key whose cardinality needs validation. It is separate from OSM IDs. For graph edges, derive identity from way ID, directed endpoint IDs and a repeatable discriminator if the way repeats the same node pair. OSMnx edge keys are scoped to a graph build. Genuine topology edits can change edge IDs and may require rematching.

Index edge endpoints, OSM way IDs, and the municipal side of the match table. Require nonnegative AADT when known. Stage and validate a complete source capture before transactional upserts on the declared primary keys. Set the import timestamps on updates and retain multiple observations where supported by source identity. Handle missing records only after a verified complete run so a failed fetch cannot remove data. Build municipal-to-OSM matches from distance, direction, overlap and supporting attributes. An edge can match several municipal records and one municipal feature can span several edges. Keep source geometry and source observations available for inspection.

## Verify and run the local pilot

From the repository root:

```bash
cd backend
uv run --locked python -m pipeline.cycling
uv run --locked python -m pipeline.cycling_infrastructure --max-records 30 --page-size 10
uv run --locked pytest -q
uv run --locked ruff check .
```

The record limit is per municipality. The pilot chooses the lowest ArcGIS object IDs in each layer, so it is reproducible against an unchanged publication and may miss uncommon categories. The default export is `backend/data/processed/cycling_infrastructure_pilot.geojson` from the repository root. The directory is Git-ignored. Use `--output` to select a different local path.

Each exported feature preserves the municipal asset ID, the layer-scoped ArcGIS object ID, all raw attributes, the original category and lifecycle/status. The exporter maps known labels, retains unknown labels as `unknown`, and includes any status when its geometry is valid. Kitchener's `SUBCATEGORY` describes the facility while `FEATURE_TYPE` describes the structure or link. Waterloo's published `Signed Route with Mixed Traffi` is retained verbatim. Separation labels are preserved as a category without assigning a physical protection flag.

Each feature page identifies the response CRS. The exporter converts its line parts to WGS 84 in longitude/latitude order and checks each vertex against broad regional bounds. Geometry failures are logged with the source and ArcGIS ID. The per-city summary reports fetched, valid, invalid and normalized counts. The export is replaced only after both sources have returned complete fetch responses. Municipal asset ID uniqueness and durability still need checking across the full layers before database insertion.
