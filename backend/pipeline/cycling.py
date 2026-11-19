"""Check municipal cycling layer metadata without querying features."""

import json
import logging
from urllib.request import Request, urlopen

LAYERS = {
    "waterloo_cycling": (
        "https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/"
        "CyclingInfrastructure/FeatureServer/0",
        {"ASSET_ID", "ASSET_TYPE", "LIFECYCLESTATUS"},
    ),
    "kitchener_cycling": (
        "https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/"
        "Cycling_Infrastructure/FeatureServer/0",
        {"ACTIVETRANSPORTID", "CATEGORY", "SUBCATEGORY", "FEATURE_TYPE", "STATUS"},
    ),
    "kitchener_traffic": (
        "https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/"
        "Traffic_Volumes/FeatureServer/0",
        {"ROADSEGMENTID", "AADT", "AADT_YEAR", "CARTO_CLASS"},
    ),
}

logger = logging.getLogger(__name__)


def check_layer(url: str, required_fields: set[str]) -> dict:
    request = Request(f"{url}?f=json", headers={"User-Agent": "SafePath cycling metadata check"})
    with urlopen(request, timeout=15) as response:
        metadata = json.load(response)

    if not isinstance(metadata, dict) or "error" in metadata:
        raise ValueError("Invalid ArcGIS layer metadata or ArcGIS returned an error")
    if metadata.get("geometryType") != "esriGeometryPolyline":
        raise ValueError("Expected a polyline layer")
    fields = metadata.get("fields")
    if not isinstance(fields, list):
        raise ValueError("Missing field definitions")
    field_types = {field["name"]: field.get("type") for field in fields
                   if isinstance(field, dict) and isinstance(field.get("name"), str)}
    oid = metadata.get("objectIdField")
    if not isinstance(oid, str) or field_types.get(oid) != "esriFieldTypeOID":
        raise ValueError("Missing object ID field")
    missing = required_fields - field_types.keys()
    if missing:
        raise ValueError(f"Missing fields: {', '.join(sorted(missing))}")
    page_size = metadata.get("maxRecordCount")
    if type(page_size) is not int or page_size <= 0:
        raise ValueError("Missing or invalid record limit")
    return metadata


def main() -> int:
    failed = False
    for name, (url, required_fields) in LAYERS.items():
        try:
            layer = check_layer(url, required_fields)
        except (OSError, ValueError) as exc:
            logger.error("%s: %s", name, exc)
            failed = True
        else:
            logger.info("%s: polyline, ID %s, up to %d records per response",
                        name, layer["objectIdField"], layer["maxRecordCount"])
    return int(failed)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
