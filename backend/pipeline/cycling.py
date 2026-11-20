"""Check municipal cycling layer metadata without querying features."""

import json
import logging
from http.client import IncompleteRead
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from pipeline.arcgis import fetch_json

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
    "cambridge_cycling": (
        "https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/2",
        {"ASSSET_ID", "ASSET_TYPE", "TYPE", "STATUS"},
    ),
    "kitchener_traffic": (
        "https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/"
        "Traffic_Volumes/FeatureServer/0",
        {"ROADSEGMENTID", "AADT", "AADT_YEAR", "CARTO_CLASS"},
    ),
}

logger = logging.getLogger(__name__)


def arcgis_json(url: str, **params) -> dict:
    request = Request(f"{url}?{urlencode({'f': 'json', **params})}",
                      headers={"User-Agent": "SafePath cycling data pipeline"})

    def load() -> dict:
        with urlopen(request, timeout=15) as response:
            payload = json.load(response)
        if not isinstance(payload, dict):
            raise ValueError("Invalid ArcGIS JSON object")
        return payload

    try:
        return fetch_json(url, load, error=_service_error, delays=(1, 2, None), retryable=_retryable)
    except IncompleteRead as exc:
        raise OSError("Incomplete ArcGIS HTTP response") from exc


def _service_error(error: object) -> Exception:
    message = f"ArcGIS returned an error: {error}"
    if isinstance(error, dict) and error.get("code") in (429, 500, 502, 503, 504):
        return OSError(message)
    return ValueError(message)


def _retryable(exc: Exception) -> bool:
    if isinstance(exc, HTTPError):
        return exc.code >= 500 or exc.code == 429
    return isinstance(exc, (OSError, IncompleteRead, json.JSONDecodeError, UnicodeError))


def object_id_field(metadata: dict) -> str:
    """MapServer layers may declare their OID only in the field definitions."""
    oid_fields = [f["name"] for f in metadata.get("fields", [])
                  if isinstance(f, dict) and f.get("type") == "esriFieldTypeOID" and isinstance(f.get("name"), str)]
    declared = metadata.get("objectIdField")
    if declared is not None:
        if declared not in oid_fields:
            raise ValueError("Missing object ID field")
        return declared
    if len(oid_fields) != 1:
        raise ValueError("Missing or ambiguous object ID field")
    return oid_fields[0]


def check_layer(url: str, required_fields: set[str]) -> dict:
    metadata = arcgis_json(url)
    if metadata.get("geometryType") != "esriGeometryPolyline":
        raise ValueError("Expected a polyline layer")
    fields = metadata.get("fields")
    if not isinstance(fields, list):
        raise ValueError("Missing field definitions")
    field_types = {field["name"]: field.get("type") for field in fields
                   if isinstance(field, dict) and isinstance(field.get("name"), str)}
    object_id_field(metadata)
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
                        name, object_id_field(layer), layer["maxRecordCount"])
    return int(failed)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())