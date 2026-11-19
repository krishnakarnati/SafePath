import io
import json

import pytest

from pipeline import arcgis, cycling

LAYER = {
    "geometryType": "esriGeometryPolyline",
    "objectIdField": "OBJECTID",
    "maxRecordCount": 1000,
    "fields": [
        {"name": "OBJECTID", "type": "esriFieldTypeOID"},
        {"name": "AADT", "type": "esriFieldTypeInteger"},
    ],
}


def test_check_layer_reads_only_metadata(monkeypatch):
    def open_metadata(request, timeout):
        assert request.full_url == "https://example.test/FeatureServer/0?f=json"
        assert timeout > 0
        return io.BytesIO(json.dumps(LAYER).encode())

    monkeypatch.setattr(cycling, "urlopen", open_metadata)
    assert cycling.check_layer("https://example.test/FeatureServer/0", {"AADT"}) == LAYER


@pytest.mark.parametrize("payload, message", [
    ({"error": {"code": 500}}, "returned an error"),
    ({**LAYER, "geometryType": "esriGeometryPoint"}, "polyline"),
    ({**LAYER, "objectIdField": "unknown"}, "object ID"),
    ({**LAYER, "fields": LAYER["fields"][:1]}, "Missing fields: AADT"),
    ({**LAYER, "maxRecordCount": 0}, "record limit"),
])
def test_check_layer_rejects_invalid_metadata(monkeypatch, payload, message):
    monkeypatch.setattr(arcgis.time, "sleep", lambda _: None)
    monkeypatch.setattr(cycling, "urlopen", lambda *a, **kw: io.BytesIO(json.dumps(payload).encode()))
    with pytest.raises((OSError, ValueError), match=message):
        cycling.check_layer("https://example.test/FeatureServer/0", {"AADT"})


def test_main_checks_other_layers_after_outage(monkeypatch):
    checked = []

    def check(url, fields):
        checked.append(url)
        if len(checked) == 1:
            raise TimeoutError("Service unavailable")
        return LAYER

    monkeypatch.setattr(cycling, "check_layer", check)
    assert cycling.main() == 1
    assert checked == [url for url, _ in cycling.LAYERS.values()]
