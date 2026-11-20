"""Fetch and validate municipal cycling infrastructure; full audit is in cycling_audit."""

import argparse
import json
import logging
import math
from collections import Counter
from pathlib import Path
from tempfile import NamedTemporaryFile

from pyproj import Transformer
from pyproj.exceptions import ProjError
from shapely.geometry import LineString

from pipeline.cycling import LAYERS, arcgis_json, check_layer, object_id_field
from safepath.config import PROCESSED_DIR

logger = logging.getLogger(__name__)
OUTPUT = PROCESSED_DIR / "cycling_infrastructure_pilot.geojson"
MUNICIPALITIES = {
    "waterloo": ("ASSET_ID", "ASSET_TYPE", "LIFECYCLESTATUS"),
    "kitchener": ("ACTIVETRANSPORTID", "SUBCATEGORY", "STATUS"),
    "cambridge": ("ASSSET_ID", "TYPE", "STATUS"),
}
CLASSIFICATIONS = {
    "waterloo": {
        "buffered bike lane": "buffered_bike_lane",
        "conventional bike lane": "bike_lane",
        "paved shoulder": "paved_shoulder",
        "raised cycle track": "raised_cycle_track",
        "separated bike lane": "separated_bike_lane",
        "signed route with mixed traffi": "signed_route",
    },
    "kitchener": {
        "bicycle lane": "bike_lane",
        "bicycle lane (contraflow)": "contraflow_bike_lane",
        "bicycle lane (separated)": "separated_bike_lane",
        "crossbike": "crossbike",
        "cycle track": "cycle_track",
        "link (pedestrian)": "pedestrian_link",
        "marked shared-use": "marked_shared_use",
        "neighbourhood bikeway": "neighbourhood_bikeway",
        "paved shoulder": "paved_shoulder",
        "separate crossride": "separate_crossride",
        "signed route": "signed_route",
        "transition to bmut": "transition_to_bmut",
    },
    "cambridge": {
        "bike lane": "bike_lane", "wide shared lane": "shared_lane",
        "paved shoulder": "paved_shoulder", "signed route": "signed_route",
        "multi-use primary": "multi_use_path", "multi-use secondary": "multi_use_path",
        "park": "park_trail", "access": "access_link", "parking lot": "parking_lot_link",
        "walkway": "walkway", "bridge": "bridge", "park road": "park_road",
        "boardwalk structure": "boardwalk", "road": "road_link", "informal": "informal_trail",
    },
}


def fetch_records(municipality: str, max_records: int, page_size: int = 100,
                  diagnostics: dict | None = None) -> list[tuple[dict, int]]:
    """Fetch a bounded, ordered snapshot of layer object IDs and reconcile each batch."""
    if max_records < 1 or page_size < 1:
        raise ValueError("Record limit and page size must be positive")
    url, required_fields = LAYERS[f"{municipality}_cycling"]
    metadata = check_layer(url, required_fields)
    oid = object_id_field(metadata) if "fields" in metadata else metadata["objectIdField"]
    expected_oid = "OBJECTID_1" if municipality == "cambridge" else "OBJECTID"
    if oid != expected_oid:
        raise ValueError(f"Unexpected object ID field for {municipality}: {oid}")
    query = f"{url}/query"
    index = arcgis_json(query, where="1=1", returnIdsOnly="true")
    ids = index.get("objectIds")
    if (index.get("objectIdFieldName") != oid or index.get("exceededTransferLimit")
            or not isinstance(ids, list) or any(type(value) is not int for value in ids)):
        raise ValueError("Invalid or incomplete ArcGIS object ID response")
    selected = sorted(set(ids))[:max_records]
    if len(set(ids)) != len(ids):
        logger.warning("%s: duplicate IDs in the ArcGIS index", municipality)
    if diagnostics is not None:
        diagnostics["duplicate_index_rows"] = len(ids) - len(set(ids))
        diagnostics["duplicate_feature_rows"] = []
    records = []
    batch_size = min(page_size, metadata["maxRecordCount"], 100)
    for offset in range(0, len(selected), batch_size):
        batch = selected[offset:offset + batch_size]
        page = arcgis_json(query, objectIds=",".join(map(str, batch)), outFields="*",
                           returnGeometry="true", returnZ="false", returnM="false")
        by_id, epsg = read_page(page, oid, set(batch), diagnostics)
        records.extend((by_id[value], epsg) for value in batch)
    return records


def spatial_reference(reference: dict) -> int:
    if not isinstance(reference, dict):
        raise ValueError("ArcGIS geometry response is missing a spatial reference")
    epsg = reference.get("latestWkid", reference.get("wkid"))
    if type(epsg) is not int or epsg <= 0:
        raise ValueError("ArcGIS spatial reference has no valid WKID")
    return epsg


def read_page(page: dict, oid: str, expected: set[int], diagnostics: dict | None = None) -> tuple[dict, int]:
    features = page.get("features")
    if page.get("exceededTransferLimit") or not isinstance(features, list):
        raise ValueError("Incomplete ArcGIS feature response")
    if page.get("geometryType") != "esriGeometryPolyline":
        raise ValueError("ArcGIS feature response is not a polyline layer")
    epsg = spatial_reference(page.get("spatialReference"))
    by_id = {}
    for feature in features:
        attributes = feature.get("attributes") if isinstance(feature, dict) else None
        value = attributes.get(oid) if isinstance(attributes, dict) else None
        if type(value) is not int or value not in expected:
            raise ValueError(f"Unexpected or missing ArcGIS object ID: {value}")
        if value in by_id:
            if by_id[value] != feature:
                raise ValueError(f"Conflicting ArcGIS records for object ID {value}")
            logger.warning("Ignoring repeated ArcGIS object ID %s in feature page", value)
            if diagnostics is not None:
                diagnostics.setdefault("duplicate_feature_rows", []).append(value)
        by_id[value] = feature
    if expected != by_id.keys():
        raise ValueError(f"Incomplete ArcGIS batch, missing object IDs: {sorted(expected - by_id.keys())}")
    return by_id, epsg


def wgs84_geometry(geometry: dict | None, epsg: int) -> dict:
    paths = geometry.get("paths") if isinstance(geometry, dict) else None
    if not isinstance(paths, list) or not paths:
        raise ValueError("Missing or empty polyline paths")
    if "spatialReference" in geometry:
        epsg = spatial_reference(geometry["spatialReference"])
    transformer = Transformer.from_crs(epsg, 4326, always_xy=True)
    lines = []
    for path in paths:
        if not isinstance(path, list) or len(path) < 2:
            raise ValueError("Polyline part needs at least two vertices")
        coords = []
        for vertex in path:
            if (not isinstance(vertex, list) or len(vertex) != 2
                    or any(type(axis) not in (float, int) or not math.isfinite(axis) for axis in vertex)):
                raise ValueError("Invalid two-dimensional polyline vertex")
            lon, lat = transformer.transform(*vertex, errcheck=True)
            if not (-80.8 <= lon <= -80.15 and 43.2 <= lat <= 43.7):
                raise ValueError(f"Coordinate outside broad KWC validation bounds: {lon}, {lat}")
            coords.append([lon, lat])
        if not LineString(coords).is_valid:
            raise ValueError("Invalid polyline part")
        lines.append(coords)
    if len(lines) == 1:
        return {"type": "LineString", "coordinates": lines[0]}
    return {"type": "MultiLineString", "coordinates": lines}


def classify(municipality: str, attributes: dict) -> dict:
    id_field, category_field, status_field = MUNICIPALITIES[municipality]
    raw_category = attributes.get(category_field)
    category_key = raw_category.strip().casefold() if isinstance(raw_category, str) else ""
    return {
        "municipality": municipality,
        "source_key": f"{municipality}_cycling",
        "municipal_record_id": attributes.get(id_field),
        "raw_category": raw_category,
        "normalized_category": CLASSIFICATIONS[municipality].get(category_key, "unknown"),
        "status": attributes.get(status_field),
        "raw_attributes": attributes,
    }


def validate_records(municipality: str, records: list[tuple[dict, int]]) -> tuple[list[dict], dict]:
    features = []
    raw_categories = Counter()
    normalized = Counter()
    crs = set()
    municipal_ids = Counter()
    for record, epsg in records:
        attributes = record["attributes"]
        # Cambridge's true OID is OBJECTID_1; OBJECTID is only a double-valued attribute.
        object_id = attributes["OBJECTID_1" if municipality == "cambridge" else "OBJECTID"]
        properties = classify(municipality, attributes)
        properties["arcgis_object_id"] = object_id
        raw_categories[str(properties["raw_category"])] += 1
        municipal_id = properties["municipal_record_id"]
        valid_id = ((type(municipal_id) is int and municipal_id >= 0)
                    or (isinstance(municipal_id, str) and bool(municipal_id.strip())))
        municipal_ids[municipal_id if valid_id else None] += 1
        crs.add(epsg)
        try:
            geometry = wgs84_geometry(record.get("geometry"), epsg)
        except (ValueError, ProjError, OverflowError) as exc:
            logger.warning("%s OBJECTID %s rejected: %s", municipality, object_id, exc)
            continue
        normalized[properties["normalized_category"]] += 1
        features.append({"type": "Feature", "id": f"{municipality}:{object_id}",
                         "properties": properties, "geometry": geometry})
    return features, {
        "fetched": len(records),
        "valid_geometries": len(features),
        "invalid_geometries": len(records) - len(features),
        "normalized": len(features) - normalized["unknown"],
        "normalized_categories": dict(normalized),
        "raw_categories": dict(raw_categories),
        "response_epsg": sorted(crs),
        "missing_or_invalid_municipal_ids": municipal_ids[None],
        "repeated_municipal_ids": sorted((key for key, count in municipal_ids.items()
                                         if key is not None and count > 1), key=str),
    }


def write_geojson(output: Path, features: list[dict]) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        with temp.open("w", encoding="utf-8") as handle:
            json.dump({"type": "FeatureCollection", "features": features}, handle, allow_nan=False)
            handle.write("\n")
        temp.replace(output)
    finally:
        temp.unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--max-records", type=int, default=30, help="Maximum records per municipality")
    parser.add_argument("--page-size", type=int, default=100, help="Maximum records per HTTP batch")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--municipalities", nargs="+", choices=list(MUNICIPALITIES), default=["waterloo", "kitchener"])
    args = parser.parse_args(argv)
    features = []
    try:
        for municipality in args.municipalities:
            city_features, stats = validate_records(
                municipality, fetch_records(municipality, args.max_records, args.page_size),
            )
            logger.info("%s %s", municipality, json.dumps(stats, sort_keys=True))
            features.extend(city_features)
        if not features:
            raise ValueError("No valid cycling features to export")
        write_geojson(args.output, features)
    except (OSError, ValueError) as exc:
        logger.error("Cycling export failed: %s", exc)
        return 1
    logger.info("Wrote %d features to %s", len(features), args.output)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
