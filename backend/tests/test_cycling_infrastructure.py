import json
from io import BytesIO
from urllib.error import HTTPError

import pytest
from pyproj import Transformer

from pipeline import arcgis, cycling
from pipeline import cycling_infrastructure as infrastructure


def record(object_id, **attributes):
    return {
        "attributes": {"OBJECTID": object_id, **attributes},
        "geometry": {"paths": [[[-80.52, 43.47], [-80.53, 43.48]]]},
    }


def feature_page(features, **overrides):
    return {
        "geometryType": "esriGeometryPolyline",
        "spatialReference": {"wkid": 4326},
        "features": features,
        **overrides,
    }


def test_waterloo_preserves_id_raw_attributes_and_planned_status():
    item = record(18, ASSET_ID=830, ASSET_TYPE="Conventional Bike Lane", LIFECYCLESTATUS="Planned")
    features, stats = infrastructure.validate_records("waterloo", [(item, 4326)])
    feature = features[0]
    assert feature["properties"] == {
        "municipality": "waterloo",
        "source_key": "waterloo_cycling",
        "municipal_record_id": 830,
        "raw_category": "Conventional Bike Lane",
        "normalized_category": "bike_lane",
        "status": "Planned",
        "raw_attributes": item["attributes"],
        "arcgis_object_id": 18,
    }
    assert feature["geometry"] == {"type": "LineString", "coordinates": item["geometry"]["paths"][0]}
    assert stats["normalized"] == 1


def test_kitchener_projected_multipart_geometry_and_category():
    project = Transformer.from_crs(4326, 26917, always_xy=True)
    parts = [[[-80.50, 43.44], [-80.49, 43.45]], [[-80.46, 43.48], [-80.45, 43.49]]]
    item = record(8, ACTIVETRANSPORTID=880, CATEGORY="CYCLING", SUBCATEGORY="BICYCLE LANE (SEPARATED)",
                  FEATURE_TYPE="UNDERPASS", STATUS="ACTIVE")
    item["geometry"]["paths"] = [[list(project.transform(*point)) for point in part] for part in parts]
    features, stats = infrastructure.validate_records("kitchener", [(item, 26917)])
    geometry = features[0]["geometry"]
    assert geometry["type"] == "MultiLineString"
    for actual_part, expected_part in zip(geometry["coordinates"], parts, strict=True):
        for actual, expected in zip(actual_part, expected_part, strict=True):
            assert actual == pytest.approx(expected, abs=1e-7)
    assert features[0]["properties"]["normalized_category"] == "separated_bike_lane"
    assert features[0]["properties"]["municipal_record_id"] == 880
    assert stats["response_epsg"] == [26917]


def test_missing_and_unknown_attributes_keep_valid_features():
    items = [record(1), record(2, ASSET_ID=4, ASSET_TYPE="New City Label"), record(3, ASSET_ID=4)]
    features, stats = infrastructure.validate_records("waterloo", [(item, 4326) for item in items])
    assert [feature["properties"]["normalized_category"] for feature in features] == ["unknown"] * 3
    assert features[0]["properties"]["status"] is None
    assert stats["normalized"] == 0
    assert stats["missing_or_invalid_municipal_ids"] == 1
    assert stats["repeated_municipal_ids"] == [4]


@pytest.mark.parametrize(("geometry", "epsg"), [
    (None, 4326),
    ({"paths": []}, 4326),
    ({"paths": [[[-80.51, 43.45]]]}, 4326),
    ({"paths": [[[43.45, -80.51], [43.46, -80.5]]]}, 4326),
    ({"paths": [[[-80.51, 43.45], [-80.51, 43.45]]]}, 4326),
    ({"paths": [[[-80.51, 43.45], [-80.5, float("nan")]]]}, 4326),
    (record(1)["geometry"], 999999),
])
def test_invalid_geometry_is_counted_and_reported(geometry, epsg, caplog):
    item = {**record(1), "geometry": geometry}
    features, stats = infrastructure.validate_records("waterloo", [(item, epsg)])
    assert features == []
    assert stats["fetched"] == stats["invalid_geometries"] == 1
    assert "OBJECTID 1 rejected" in caplog.text


def test_fetch_caps_batches_and_deduplicates_ids(monkeypatch):
    monkeypatch.setattr(infrastructure, "check_layer", lambda *_: {"objectIdField": "OBJECTID",
                                                                  "maxRecordCount": 2})
    batches = []

    def query(url, **params):
        if params.get("returnIdsOnly"):
            return {"objectIdFieldName": "OBJECTID", "objectIds": [4, 2, 1, 2, 3]}
        assert params["returnGeometry"] == "true"
        assert params["outFields"] == "*"
        batches.append(params["objectIds"])
        ids = list(map(int, params["objectIds"].split(",")))
        return feature_page([record(value) for value in reversed(ids)] + [record(ids[0])])

    monkeypatch.setattr(infrastructure, "arcgis_json", query)
    records = infrastructure.fetch_records("waterloo", 3, page_size=10)
    assert batches == ["1,2", "3"]
    assert [item["attributes"]["OBJECTID"] for item, _ in records] == [1, 2, 3]


@pytest.mark.parametrize(("page", "message"), [
    (feature_page([record(1)], exceededTransferLimit=True), "Incomplete ArcGIS feature response"),
    (feature_page([]), "missing object IDs"),
    (feature_page([record(2)]), "Unexpected or missing"),
    (feature_page([{"attributes": {}}]), "Unexpected or missing"),
    (feature_page([record(1), record(1, ASSET_ID=2)]), "Conflicting"),
    (feature_page([record(1)], spatialReference=None), "missing a spatial reference"),
])
def test_incomplete_or_inconsistent_pages_fail(page, message):
    with pytest.raises(ValueError, match=message):
        infrastructure.read_page(page, "OBJECTID", {1})


def test_arcgis_request_retries_timeout(monkeypatch):
    attempts = []

    def open_request(request, timeout):
        attempts.append(timeout)
        if len(attempts) < 3:
            raise TimeoutError("timed out")
        return BytesIO(b'{"features":[]}')

    monkeypatch.setattr(cycling, "urlopen", open_request)
    monkeypatch.setattr(arcgis.time, "sleep", lambda _: None)
    assert cycling.arcgis_json("https://example.test/query") == {"features": []}
    assert attempts == [15, 15, 15]


def test_arcgis_does_not_retry_http_not_found(monkeypatch):
    def open_request(request, timeout):
        raise HTTPError(request.full_url, 404, "Not found", {}, None)

    def unexpected_retry(_):
        pytest.fail("Unexpected retry for HTTP 404")

    monkeypatch.setattr(cycling, "urlopen", open_request)
    monkeypatch.setattr(arcgis.time, "sleep", unexpected_retry)
    with pytest.raises(HTTPError, match="404"):
        cycling.arcgis_json("https://example.test/query")


def test_export_retains_previous_file_after_failed_request(monkeypatch, tmp_path):
    output = tmp_path / "pilot.geojson"
    monkeypatch.setattr(infrastructure, "fetch_records", lambda *_: [(record(1), 4326)])
    assert infrastructure.main(["--output", str(output)]) == 0
    original = output.read_bytes()
    assert len(json.loads(original)["features"]) == 2

    def fetch(city, *_):
        if city == "kitchener":
            raise TimeoutError("Service unavailable")
        return [(record(2), 4326)]

    monkeypatch.setattr(infrastructure, "fetch_records", fetch)
    assert infrastructure.main(["--output", str(output)]) == 1
    assert output.read_bytes() == original
