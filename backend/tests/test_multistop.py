from datetime import datetime, timedelta

import pytest

from safepath import router
from safepath.config import TZ, WALK_SPEED_MPS

from .conftest import A, B, C, make_store
from .test_api import client as client

WHEN = datetime(2026, 11, 13, 22, 55, tzinfo=TZ)
ZERO = {"lighting": 0, "businesses": 0, "police": 0, "bars": 0}


def test_visits_waypoints_and_aggregates_metrics(store):
    result = router.plan(store, A, B, WHEN, ZERO, [C])
    assert result["snapped"]["waypoints"] == [{"lat": C[0], "lng": C[1]}]
    for route in result["routes"]:
        for actual, point in zip(route["geometry"], [A, C, B], strict=True):
            assert actual == pytest.approx([point[1], point[0]])
        assert route["distance_m"] == 700
        assert route["open_businesses"] == 16
        assert route["lit_share"] == 1
        assert [leg["segment_start"] for leg in route["legs"]] == [0, 1]
        assert [leg["segment_end"] for leg in route["legs"]] == [1, 2]
        assert route["legs"][1]["departure_time"] == route["legs"][0]["arrival_time"]
        assert len(route["same_as"]) == 2


def test_order_changes_journey_and_preserves_backtracking(store):
    first = router.plan(store, A, B, WHEN, ZERO, [C, A])["routes"][0]
    second = router.plan(store, A, B, WHEN, ZERO, [A, C])["routes"][0]
    assert first["distance_m"] == 900
    assert second["distance_m"] == 700
    assert first["segments"][0]["id"] == first["segments"][1]["id"]
    assert first["segments"][0]["coords"] == first["segments"][1]["coords"][::-1]
    assert first["open_businesses"] == 8  # Same shops passed twice count once.


def test_round_trip_and_adjacent_duplicate_stops(store):
    trip = router.plan(store, A, A, WHEN, ZERO, [A, C, C])["routes"][0]
    assert trip["distance_m"] == 700
    assert [leg["duration_s"] for leg in trip["legs"]][::2] == [0, 0]
    assert trip["geometry"][0] == trip["geometry"][-1]
    with pytest.raises(router.OutsideStudyArea, match="same place"):
        router.plan(store, A, A, WHEN, ZERO, [A])


def test_later_business_hours_include_previous_legs():
    store = make_store(hours={k: "Mo-Su 08:00-23:00" for k in range(8, 16)})
    route = router.plan(store, A, B, WHEN, ZERO, [C])["routes"][0]
    assert route["open_businesses"] == 8
    assert {b["name"] for b in route["businesses"]} == {f"Shop {k}" for k in range(8)}


def test_each_kind_uses_its_own_arrival_time(store):
    weights = {**ZERO, "lighting": 2, "businesses": 1}
    result = router.plan(store, A, C, WHEN, weights, [B])
    fast, _, comfort = result["routes"]
    assert datetime.fromisoformat(comfort["legs"][1]["departure_time"]) > datetime.fromisoformat(fast["legs"][1]["departure_time"])
    expected = (WHEN + timedelta(seconds=700 / WALK_SPEED_MPS)).replace(microsecond=0)
    assert datetime.fromisoformat(comfort["legs"][1]["departure_time"]) == expected


def test_invalid_waypoint_names_the_stop(store):
    with pytest.raises(router.OutsideStudyArea, match="stop 1"):
        router.plan(store, A, B, WHEN, ZERO, [(43.7, -80.3)])
    with pytest.raises(ValueError, match="at most 5"):
        router.plan(store, A, B, WHEN, ZERO, [C] * 6)


def test_api_waypoints(client):
    from .test_api import route_body

    body = route_body(waypoints=[{"lat": C[0], "lng": C[1]}])
    result = client.post("/route", json=body)
    assert result.status_code == 200
    data = result.json()
    assert len(data["routes"][0]["legs"]) == 2
    assert data["routes"][0]["distance_m"] == 700
    assert client.post("/route", json={**body, "waypoints": body["waypoints"] * 6}).status_code == 422
    assert client.post("/route", json={**body, "waypoints": [{"lat": 100, "lng": 0}]}).status_code == 422
    feedback = client.post("/feedback/route", json={"request_id": data["request_id"], "route_kind": "fastest", "rating": 5, "session_id": "multi"})
    assert feedback.status_code == 201
