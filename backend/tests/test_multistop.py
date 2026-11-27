from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from safepath import opening_hours as oh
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


def test_business_closed_on_first_pass_counts_when_open_on_return():
    store = make_store(hours={k: "Mo-Su 23:00-24:00" for k in range(8)})
    route = router.plan(store, A, A, WHEN, ZERO, [C])["routes"][0]
    assert [s["open_businesses"] for s in route["segments"]] == [0, 8]
    assert route["open_businesses"] == len(route["businesses"]) == 8
    assert all(b["passes_at"] == "2026-11-13T23:01-05:00" for b in route["businesses"])


@pytest.mark.parametrize("when", [datetime(2026, 11, 1, 1, 58, tzinfo=TZ),
                                  datetime(2026, 3, 8, 1, 58, tzinfo=TZ)])
def test_dst_leg_times_are_elapsed_time(store, when):
    result = router.plan(store, A, B, when, ZERO, [C])
    for route in result["routes"]:
        previous = when.astimezone(UTC)
        for leg in route["legs"]:
            departure = datetime.fromisoformat(leg["departure_time"]).astimezone(UTC)
            arrival = datetime.fromisoformat(leg["arrival_time"]).astimezone(UTC)
            assert departure == previous
            assert (arrival - departure).total_seconds() == pytest.approx(leg["duration_s"], abs=1)
            previous = arrival
    arrivals = [b["passes_at"] for b in result["routes"][0]["businesses"]]
    assert any(("T01:04" in at and at.endswith("-05:00")) if when.month == 11
               else ("T03:04" in at and at.endswith("-04:00")) for at in arrivals)


@pytest.mark.parametrize("when", [datetime(2026, 11, 1, 1, 58, tzinfo=TZ),
                                  datetime(2026, 3, 8, 1, 58, tzinfo=TZ)])
def test_dst_week_slots_and_darkness_follow_real_instants(when):
    eta = np.array([0, 60, 150, 900, 1800, 6 * 3600, 24 * 3600], dtype=float)
    slots, night = router.moments(router.departure_info(when), eta)
    instants = [router.at_elapsed(when, float(seconds)) for seconds in eta]
    assert slots.tolist() == [oh.slot_of(t) for t in instants]
    assert night.tolist() == [router.is_dark(t)[0] for t in instants]


def test_each_kind_uses_its_own_arrival_time(store):
    weights = {**ZERO, "lighting": 2, "businesses": 1}
    result = router.plan(store, A, C, WHEN, weights, [B])
    fast, _, comfort = result["routes"]
    assert datetime.fromisoformat(comfort["legs"][1]["departure_time"]) > datetime.fromisoformat(fast["legs"][1]["departure_time"])
    expected = (WHEN + timedelta(seconds=700 / WALK_SPEED_MPS)).replace(microsecond=0)
    assert datetime.fromisoformat(comfort["legs"][1]["departure_time"]) == expected


def test_invalid_waypoint_names_the_stop(store):
    with pytest.raises(router.OutsideStudyArea, match="Stop 1") as err:
        router.plan(store, A, B, WHEN, ZERO, [(43.7, -80.3)])
    assert (err.value.code, err.value.point, err.value.stop) == ("outside_area", "stop", 1)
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
