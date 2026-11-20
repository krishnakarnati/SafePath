from unittest.mock import Mock

import pytest

from pipeline import arcgis


@pytest.mark.parametrize("succeeds", [True, False])
def test_walking_arcgis_retains_request_and_retry_contract(monkeypatch, succeeds):
    pytest.importorskip("osmnx")
    from pipeline import fetch

    url = "https://example.test/FeatureServer/0/query"
    params = {"f": "json", "resultOffset": 2000}
    response = Mock()
    page = {"features": [{"attributes": {"OBJECTID": 1}}]}
    failed = {"error": {"code": 503}}
    response.json.side_effect = [failed, page] if succeeds else [failed] * 6
    get = Mock(return_value=response)
    monkeypatch.setattr(fetch.requests, "get", get)
    delays = []
    monkeypatch.setattr(arcgis.time, "sleep", delays.append)

    if succeeds:
        assert fetch._fetch_arcgis_page(url, params) == page
        assert delays == [5]
    else:
        with pytest.raises(RuntimeError, match="All ArcGIS attempts failed"):
            fetch._fetch_arcgis_page(url, params)
        assert delays == [5, 10, 20, 40, 80, 160]

    get.assert_called_with(url, params=params, headers={"User-Agent": fetch.USER_AGENT}, timeout=120)
    assert get.call_count == response.raise_for_status.call_count == (2 if succeeds else 6)
