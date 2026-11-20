# KWC cycling infrastructure audit

Captured: 2026-11-19T22:12:17.956574+00:00 (UTC).

Full source counts and object-ID sets were reconciled before and after retrieval.
Completeness means all published IDs were retrieved, not that every real-world facility is mapped.

## Waterloo

Source: https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/CyclingInfrastructure/FeatureServer/0

Available/fetched/unique IDs: **1024 / 1024 / 1024**.
Valid/rejected geometry: **1024 / 0**.
Missing/invalid municipal IDs: **0**; duplicate asset groups: **0**.

Duplicate fetched object-ID rows: **0**; repeated page rows: **0**.
Native CRS: `{'wkid': 4326, 'latestWkid': 4326}`; response EPSG codes: `[4326]`.
Response limit: **1000**; advertised pagination: **True**.

| Original category | Count |
|---|---:|
| Buffered Bike Lane | 64 |
| Conventional Bike Lane | 662 |
| Paved Shoulder | 16 |
| Raised Cycle Track | 57 |
| Separated Bike Lane | 38 |
| Signed Route with Mixed Traffi | 187 |

Original statuses: `{"Active": 1024}`.
Normalized statuses: `{"active": 1024}`.
Normalized categories: `{"bike_lane": 662, "buffered_bike_lane": 64, "paved_shoulder": 16, "raised_cycle_track": 57, "separated_bike_lane": 38, "signed_route": 187}`.
Geometry types: `{"LineString": 1024}`.
WGS 84 extent [west, south, east, north]: `[-80.616612705, 43.4371781070001, -80.4808761579999, 43.5262572350001]`.

| Missing attribute (NULL or empty string) | Count |
|---|---:|
| INSTALLDATE | 2 |
| STREET | 1 |

All other inspected attributes have zero missing values. Unknown numeric sentinels are not reinterpreted as NULL.

Full field-null counts, duplicate groups, rejected IDs/reasons, CRS and licence metadata are in the locally generated `backend/data/processed/CYCLING_AUDIT.json`.

## Kitchener

Source: https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Cycling_Infrastructure/FeatureServer/0

Available/fetched/unique IDs: **1629 / 1629 / 1629**.
Valid/rejected geometry: **1629 / 0**.
Missing/invalid municipal IDs: **0**; duplicate asset groups: **0**.

Duplicate fetched object-ID rows: **0**; repeated page rows: **0**.
Native CRS: `{'wkid': 26917, 'latestWkid': 26917}`; response EPSG codes: `[26917]`.
Response limit: **2000**; advertised pagination: **True**.

| Original category | Count |
|---|---:|
| BICYCLE LANE | 893 |
| BICYCLE LANE (CONTRAFLOW) | 9 |
| BICYCLE LANE (SEPARATED) | 135 |
| CROSSBIKE | 95 |
| CYCLE TRACK | 105 |
| LINK (PEDESTRIAN) | 1 |
| MARKED SHARED-USE | 70 |
| NEIGHBOURHOOD BIKEWAY | 57 |
| PAVED SHOULDER | 147 |
| SEPARATE CROSSRIDE | 1 |
| SIGNED ROUTE | 8 |
| TRANSITION TO BMUT | 108 |

Original statuses: `{"ACTIVE": 1629}`.
Normalized statuses: `{"active": 1629}`.
Normalized categories: `{"bike_lane": 893, "contraflow_bike_lane": 9, "crossbike": 95, "cycle_track": 105, "marked_shared_use": 70, "neighbourhood_bikeway": 57, "paved_shoulder": 147, "pedestrian_link": 1, "separate_crossride": 1, "separated_bike_lane": 135, "signed_route": 8, "transition_to_bmut": 108}`.
Geometry types: `{"LineString": 1629}`.
WGS 84 extent [west, south, east, north]: `[-80.560602921448, 43.3539670275112, -80.38941169960454, 43.49841917307075]`.

| Missing attribute (NULL or empty string) | Count |
|---|---:|
| ROUTE_NAME_1 | 1621 |
| ROUTE_NAME_2 | 1629 |
| ROUTE_NAME_PROPOSED | 1620 |
| WIDTH_M | 3 |
| GRADE | 9 |
| STREET | 2 |
| SOURCE | 6 |
| SOURCE_DATE | 14 |
| MAINTAINED_BY | 4 |
| INSTALLATION_YEAR | 1 |
| LAST_INSPECTION_YEAR | 785 |
| SURFACE_CONDITION | 79 |
| CONDITION_DATE | 1475 |
| CONDITION_SCORE | 1629 |
| PN_PROJECT_NO | 1543 |
| PN_MAP_CLASS | 605 |
| PN_OFFICIAL_PLAN_MAP | 605 |
| PN_REGION_CATEGORY | 635 |

All other inspected attributes have zero missing values. Unknown numeric sentinels are not reinterpreted as NULL.

Full field-null counts, duplicate groups, rejected IDs/reasons, CRS and licence metadata are in the locally generated `backend/data/processed/CYCLING_AUDIT.json`.

## Cambridge

Source: https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/2

Available/fetched/unique IDs: **1541 / 1541 / 1541**.
Valid/rejected geometry: **1541 / 0**.
Missing/invalid municipal IDs: **0**; duplicate asset groups: **0**.

Duplicate fetched object-ID rows: **0**; repeated page rows: **0**.
Native CRS: `{'wkid': 26917, 'latestWkid': 26917}`; response EPSG codes: `[26917]`.
Response limit: **10000**; advertised pagination: **True**.

| Original category | Count |
|---|---:|
| ACCESS | 7 |
| BIKE LANE | 266 |
| BOARDWALK STRUCTURE | 7 |
| BRIDGE | 28 |
| INFORMAL | 4 |
| MULTI-USE PRIMARY | 164 |
| MULTI-USE SECONDARY | 343 |
| None | 1 |
| PARK | 145 |
| PARK ROAD | 4 |
| PARKING LOT | 16 |
| PAVED SHOULDER | 63 |
| ROAD | 10 |
| SIGNED ROUTE | 323 |
| WALKWAY | 34 |
| WIDE SHARED LANE | 126 |

Original statuses: `{"IN SERVICE": 1541}`.
Normalized statuses: `{"active": 1541}`.
Normalized categories: `{"access_link": 7, "bike_lane": 266, "boardwalk": 7, "bridge": 28, "informal_trail": 4, "multi_use_path": 507, "park_road": 4, "park_trail": 145, "parking_lot_link": 16, "paved_shoulder": 63, "road_link": 10, "shared_lane": 126, "signed_route": 323, "unknown": 1, "walkway": 34}`.
Geometry types: `{"LineString": 1541}`.
WGS 84 extent [west, south, east, north]: `[-80.40877109575638, 43.33264819779087, -80.25875088642061, 43.47207590009144]`.

| Missing attribute (NULL or empty string) | Count |
|---|---:|
| TYPE | 1 |
| NAME | 976 |
| STREET_NAME | 763 |
| FROM_STREET | 788 |
| TO_STREET | 784 |
| SURFACE_MATERIAL | 47 |

All other inspected attributes have zero missing values. Unknown numeric sentinels are not reinterpreted as NULL.

Full field-null counts, duplicate groups, rejected IDs/reasons, CRS and licence metadata are in the locally generated `backend/data/processed/CYCLING_AUDIT.json`.

## Municipal overlap checks

EPSG:26917 distances; no features were removed or matched to road edges.
Near pairs can be legitimate parallel/bidirectional facilities. Pairwise overlap metres are not a deduplicated network length.

```json
{
  "waterloo/kitchener": {
    "pairs_within_5m": 42,
    "positive_length_intersection_pairs": 0,
    "pairwise_overlap_m": 0.0
  },
  "waterloo/cambridge": {
    "pairs_within_5m": 0,
    "positive_length_intersection_pairs": 0,
    "pairwise_overlap_m": 0
  },
  "kitchener/cambridge": {
    "pairs_within_5m": 1,
    "positive_length_intersection_pairs": 0,
    "pairwise_overlap_m": 0.0
  }
}
```

See `CYCLING_DATA.md` for regional coverage, licensing, schema decisions and Step 2B.2 readiness limitations.
