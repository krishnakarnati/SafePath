"""Personal exclusions apply to whole route geometries and never alter fastest."""
from dataclasses import replace
from datetime import datetime

import numpy as np
import pytest
from pyproj import Transformer

from safepath import router
from safepath.config import TZ
from safepath.store import _to_utm

from .conftest import A, make_store

ZERO = dict(lighting=0, businesses=0, police=0, bars=0)
WHEN = datetime(2026, 11, 13, 13, tzinfo=TZ)


def graph():
    x, y = _to_utm(A[1], A[0])
    xy = np.array([[x, y], [x + 1000, y], [x + 500, y + 600]])
    back = Transformer.from_crs(32617, 4326, always_xy=True)
    lng, lat = back.transform(xy[:, 0], xy[:, 1])
    points = list(zip(lat, lng))
    coords = np.array([[lng[i], lat[i]] for i in [0, 1, 0, 2, 1, 2]])
    store = replace(make_store(), node_lat=lat, node_lng=lng, coords=coords,
                    length=np.array([1000., np.hypot(500, 600), np.hypot(500, 600)]))
    def place(dx, dy):
        lo, la = back.transform(x + dx, y + dy)
        return la, lo
    return store, points, place


def test_full_segment_geometry_is_excluded_and_fastest_is_identical():
    store, (a, b, _), place = graph()
    before = router.plan(store, a, b, WHEN, ZERO)
    avoid = [place(500, 0)]  # Both endpoints are 500 m away; the line itself crosses the place.
    after = router.plan(store, a, b, WHEN, ZERO, avoid_places=avoid)
    assert {k: v for k, v in after["routes"][0].items() if k != "same_as"} == {
        k: v for k, v in before["routes"][0].items() if k != "same_as"}
    assert after["avoidance"]["radius_m"] == 200
    assert not after["unavailable_routes"]
    for route in after["routes"][1:]:
        assert route["distance_m"] == pytest.approx(1562.0, abs=.1)
        for seg in route["segments"]:
            assert not store.avoided_segments(avoid, 200)[0][store.seg_index[seg["id"]]]
    cleared = router.plan(store, a, b, WHEN, ZERO)
    assert cleared["routes"] == before["routes"]  # No per-user mutation of the shared graph.


@pytest.mark.parametrize("reverse", [False, True])
def test_each_leg_including_return_trips_obeys_the_list(reverse):
    store, (a, b, _), place = graph()
    if reverse:
        a, b = b, a
    result = router.plan(store, a, a, WHEN, ZERO, [a, b], [place(500, 0)])
    assert len(result["routes"]) == 3
    for route in result["routes"][1:]:
        assert route["distance_m"] == pytest.approx(3124.1, abs=.1)
        assert route["legs"][0]["duration_s"] == 0
        assert all(seg["id"] != store.seg_id[0] for seg in route["segments"])


@pytest.mark.parametrize("endpoint", [0, 1, 2])
def test_blocked_start_end_or_waypoint_omits_only_constrained_options(endpoint):
    store, (a, b, c), _ = graph()
    result = router.plan(store, a, b, WHEN, ZERO, [c], [[a, b, c][endpoint]])
    assert [r["kind"] for r in result["routes"]] == ["fastest"]
    assert [r["kind"] for r in result["unavailable_routes"]] == ["balanced", "comfort"]


def test_disconnected_exclusions_do_not_remove_fastest():
    store, (a, b, _), place = graph()
    avoids = [place(500, 0), place(250, 300), place(750, 300)]
    result = router.plan(store, a, b, WHEN, ZERO, avoid_places=avoids)
    assert [r["kind"] for r in result["routes"]] == ["fastest"]
    assert len(result["unavailable_routes"]) == 2


def test_bent_segment_is_checked_between_every_vertex():
    store, _, place = graph()
    p = place(250, 300)
    bend = np.array([p[1], p[0]])
    store = replace(store, coords=np.vstack([store.coords[0], bend, store.coords[1:]]),
                    coord_offsets=np.array([0, 3, 5, 7]))
    assert store.avoided_segments([p], 201)[0][0]



def test_boundary_uses_a_conservative_margin():
    store, _, place = graph()
    assert store.avoided_segments([place(500, -200)], 201)[0][0]
    assert not store.avoided_segments([place(500, -205)], 201)[0][0]


def test_spatial_index_is_ready_before_first_request_and_reused():
    store, _, place = graph()
    tree = store.segment_tree
    assert tree is not None
    blocked, projected = store.avoided_segments([place(500, 0)], 201)
    assert blocked[0]
    assert projected.shape == (1, 2)
    assert np.linalg.norm(projected[0] - store.node_xy[0]) == pytest.approx(500)
    assert store.segment_tree is tree


@pytest.mark.parametrize("max_passes", [0, 8])
@pytest.mark.parametrize("blocked_edge", [0, 1])
def test_building_search_and_every_fallback_keep_personal_exclusions(max_passes, blocked_edge):
    store, _, _ = graph()
    store = replace(store, highway=["corridor", "footway", "footway"])
    blocked = np.zeros(3, dtype=bool)
    blocked[blocked_edge] = True
    path = router.route_around_buildings(store, 0, 1, store.length, store.indoor,
                                        router.departure_info(WHEN.replace(hour=23)), max_passes=max_passes,
                                        blocked=blocked)
    hops = [i for i, _ in router._path_segments(store, path)]
    assert not blocked[hops].any()
    assert hops == ([1, 2] if blocked_edge == 0 else [0])


def test_building_fallback_can_never_reopen_an_avoided_street_in_plan():
    store, (a, b, _), place = graph()
    store = replace(store, highway=["corridor", "footway", "footway"])
    at = WHEN.replace(hour=23)
    baseline = router.plan(store, a, b, at, ZERO)
    avoids = [place(250, 300)]  # Blocks the outdoor detour; the indoor route stays outside the buffer.
    result = router.plan(store, a, b, at, ZERO, avoid_places=avoids)
    assert result["routes"][0]["geometry"] == baseline["routes"][0]["geometry"]
    blocked, _ = store.avoided_segments(avoids, 201)
    for route in result["routes"][1:]:
        assert route["distance_m"] == pytest.approx(1000)
        assert all(not blocked[store.seg_index[seg["id"]]] for seg in route["segments"])
