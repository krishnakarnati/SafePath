from datetime import UTC, date, datetime, timedelta

import numpy as np
import pytest

from safepath import router
from safepath.config import TZ, WALK_SPEED_MPS
from safepath.store import FeatureStore

from .conftest import ALWAYS_OPEN, LAT0, LNG0, A, B, make_store

FRIDAY_23 = datetime(2026, 11, 13, 23, 0, tzinfo=TZ)
FRIDAY_13 = datetime(2026, 11, 13, 13, 0, tzinfo=TZ)
WEIGHTS = {"lighting": 2, "businesses": 1, "police": 0, "bars": 0}


def kinds(result):
    return {r["kind"]: r for r in result["routes"]}


def test_comfort_route_detours_at_night(store):
    r = kinds(router.plan(store, A, B, FRIDAY_23, WEIGHTS))
    assert r["fastest"]["distance_m"] == pytest.approx(200)
    assert r["comfort"]["distance_m"] == pytest.approx(700)
    assert r["comfort"]["open_businesses"] == 16
    assert r["comfort"]["lit_share"] == 1.0
    assert "King Street" in r["comfort"]["reason"]
    assert r["comfort"]["comfort_score"] > r["fastest"]["comfort_score"]


def test_shorter_path_wins_in_daytime(store):
    r = kinds(router.plan(store, A, B, FRIDAY_13, WEIGHTS))
    assert r["comfort"]["distance_m"] == pytest.approx(200)
    assert "fastest" in r["comfort"]["same_as"]
    assert r["comfort"]["reason"] == "The fastest route already scores best for your settings."


def test_routes_avoid_buildings_at_night_until_building_hours_are_known():
    # A–B runs through a building (OSM highway=corridor) that may be locked at night (#11).
    store = make_store(highway=["corridor", "footway", "footway"])
    for kind, route in kinds(router.plan(store, A, B, FRIDAY_23, WEIGHTS)).items():
        assert route["distance_m"] == pytest.approx(700), kind
    assert kinds(router.plan(store, A, B, FRIDAY_13, WEIGHTS))["fastest"]["distance_m"] == pytest.approx(200)


def _uses_corridor(route, store):
    return any(store.indoor[store.seg_index[seg["id"]]] for seg in route["segments"])


def test_buildings_are_checked_when_the_walker_actually_gets_there():
    # A 1 m corridor C–B, only reached via the 350 m King St block: the walker enters it ~270 s
    # after leaving, though B is just 200 m away (the park trail), so a straight-line estimate says
    # ~155 s. Leaving 200 s before dusk, the corridor is entered after dark.
    store = make_store(highway=["path", "footway", "corridor"])
    store.length[2] = 1.0
    dusk = router.sun_times(FRIDAY_13.date())["dusk"]
    r = router.plan(store, A, B, dusk - timedelta(seconds=200), {"lighting": 0, "businesses": 3, "police": 0, "bars": 0})
    for route in r["routes"]:
        assert not _uses_corridor(route, store), route["kind"]


def test_buildings_entered_before_dawn_count_as_locked():
    # The 350 m corridor C–B is entered 5 s before dawn; most of it is walked after dawn.
    store = make_store(highway=["path", "footway", "corridor"])
    dawn = router.sun_times(FRIDAY_13.date())["dawn"]
    start = dawn - timedelta(seconds=350 / WALK_SPEED_MPS + 5)
    r = router.plan(store, A, B, start, {"lighting": 0, "businesses": 3, "police": 0, "bars": 0})
    for route in r["routes"]:
        assert not _uses_corridor(route, store), route["kind"]


def test_even_a_very_short_locked_corridor_is_walked_around():
    store = make_store(highway=["corridor", "footway", "footway"])
    store.length[0] = 0.5
    for kind, route in kinds(router.plan(store, A, B, FRIDAY_23, WEIGHTS)).items():
        assert route["distance_m"] == pytest.approx(700), kind


def _detour_store(detours: int) -> FeatureStore:
    """A–B: 100 m outdoors with no shops. Plus ``detours`` shop-lined footways A–Dk (300 m, 301 m,
    …) that each end in a 1 m corridor Dk–B, so comfort prefers every detour over A–B."""
    lng = [LNG0, LNG0 + 100 / 80_800] + [LNG0 + 50 / 80_800] * detours
    lat = [LAT0, LAT0] + [LAT0 + (150 + 10 * k) / 111_000 for k in range(detours)]
    seg_u = [0] + [0] * detours + [2 + k for k in range(detours)]
    seg_v = [1] + [2 + k for k in range(detours)] + [1] * detours
    pois = [{"id": f"node/{n}", "kind": "business", "category": "shop:convenience", "name": f"Shop {n}",
             "lat": lat[2 + n // 7], "lng": lng[2], "opening_hours": "24/7", "slots": ALWAYS_OPEN}
            for n in range(7 * detours)]
    links = [(1 + n // 7, n, 5.0) for n in range(7 * detours)]
    coords = [c for u, v in zip(seg_u, seg_v) for c in ([lng[u], lat[u]], [lng[v], lat[v]])]
    n_seg = len(seg_u)
    poly = {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [
        [[LNG0 - 0.01, LAT0 - 0.01], [LNG0 + 0.01, LAT0 - 0.01], [LNG0 + 0.01, LAT0 + 0.01],
         [LNG0 - 0.01, LAT0 + 0.01], [LNG0 - 0.01, LAT0 - 0.01]]]}}
    return FeatureStore(
        meta={"built_at": "test", "counts": {}}, study_area=poly,
        bounds={"west": LNG0 - 0.01, "south": LAT0 - 0.01, "east": LNG0 + 0.01, "north": LAT0 + 0.01},
        node_osm_id=np.arange(1, len(lng) + 1), node_lng=np.array(lng), node_lat=np.array(lat),
        seg_u=np.array(seg_u), seg_v=np.array(seg_v),
        length=np.array([100.0] + [300.0 + k for k in range(detours)] + [1.0] * detours),
        name=[None] * n_seg, highway=["path"] + ["footway"] * detours + ["corridor"] * detours,
        lit_fraction=np.ones(n_seg), help_dist=np.full(n_seg, 1e5),
        coord_offsets=np.arange(0, 2 * n_seg + 1, 2), coords=np.array(coords),
        pois=pois, links=np.array(links, dtype=float),
        lamp_lnglat=np.zeros((0, 2)), lamp_source=[],
    )


def test_many_detours_into_locked_buildings_still_end_on_the_way_around():
    # Leaving 200 s before dusk, each detour reaches its corridor after dark, which only shows once
    # the detour is tried. More detours than the search retries must still end on A–B outdoors.
    store = _detour_store(9)
    dusk = router.sun_times(FRIDAY_13.date())["dusk"]
    start = dusk - timedelta(seconds=200)
    r = router.plan(store, (LAT0, LNG0), (LAT0, LNG0 + 100 / 80_800), start,
                    {"lighting": 0, "businesses": 3, "police": 0, "bars": 0})
    for route in r["routes"]:
        assert not _uses_corridor(route, store), route["kind"]
        assert route["distance_m"] == pytest.approx(100), route["kind"]


def test_out_of_retries_with_no_way_outdoors_still_gives_a_route():
    store = _detour_store(9)
    store.indoor[0] = True  # A–B is indoors too
    dusk = router.sun_times(FRIDAY_13.date())["dusk"]
    r = kinds(router.plan(store, (LAT0, LNG0), (LAT0, LNG0 + 100 / 80_800), dusk - timedelta(seconds=200),
                          {"lighting": 0, "businesses": 3, "police": 0, "bars": 0}))
    assert r["fastest"]["distance_m"] == pytest.approx(100)  # all walked before dusk
    assert r["comfort"]["distance_m"] == pytest.approx(301)  # as little indoors as possible


def test_a_building_is_still_used_at_night_when_there_is_no_way_around():
    store = make_store(highway=["corridor", "corridor", "corridor"])
    r = kinds(router.plan(store, A, B, FRIDAY_23, WEIGHTS))
    assert r["fastest"]["distance_m"] == pytest.approx(200)


def test_route_shape(store):
    result = router.plan(store, A, B, FRIDAY_23, WEIGHTS)
    assert [r["kind"] for r in result["routes"]] == ["fastest", "balanced", "comfort"]
    comfort = kinds(result)["comfort"]
    assert comfort["geometry"][0] == pytest.approx([A[1], A[0]])
    assert comfort["geometry"][-1] == pytest.approx([B[1], B[0]])
    # Segments are oriented along the walk, end to end.
    for s1, s2 in zip(comfort["segments"], comfort["segments"][1:]):
        assert s1["coords"][-1] == s2["coords"][0]
    assert {s["lighting"] for s in comfort["segments"]} == {"lit"}
    assert {s["lit_fraction"] for s in comfort["segments"]} == {1.0}
    assert result["is_night"] and result["disclaimer"]


def test_help_places_near_the_route(store):
    routes = kinds(router.plan(store, A, B, FRIDAY_23, WEIGHTS))
    assert routes["fastest"]["help_places"] == []  # the park trail is ~300 m from the hospital
    [hospital] = routes["comfort"]["help_places"]
    assert hospital["id"] == "node/99" and hospital["category"] == "hospital"
    assert hospital["distance_m"] == pytest.approx(55, abs=5)
    assert hospital["open"] is None and hospital["passes_at"].startswith("2026-11-13T23:0")


def test_help_places_excluded_or_outside_are_ignored_when_loading():
    # A feature store built before HELP_EXCLUDE listed these places must not show or score them.
    from safepath.config import HELP_EXCLUDE

    excluded_id = next(iter(HELP_EXCLUDE))
    near_trail = {"kind": "help", "category": "hospital", "name": "Mis-tagged clinic",
                  "lat": A[0], "lng": (A[1] + B[1]) / 2, "opening_hours": None, "slots": None}
    outside = {**near_trail, "id": "node/98", "name": "Out of region", "lat": 43.60}
    s = make_store(extra_pois=[{**near_trail, "id": excluded_id}, outside])
    assert [s.pois[j]["id"] for j in np.flatnonzero(s.poi_kind == "help")] == ["node/99"]
    # help_dist is recomputed from the remaining hospital (~355 m north of the park trail's midpoint).
    assert s.help_dist[0] == pytest.approx(355, abs=10)
    assert router.help_places(s, FRIDAY_23)[0]["id"] == "node/99"
    assert kinds(router.plan(s, A, B, FRIDAY_23, WEIGHTS))["fastest"]["help_places"] == []


def test_zero_weights_make_all_routes_fastest(store):
    r = kinds(router.plan(store, A, B, FRIDAY_23, {k: 0 for k in WEIGHTS}))
    assert r["comfort"]["distance_m"] == pytest.approx(200)


def test_outside_study_area(store):
    with pytest.raises(router.OutsideStudyArea):
        router.plan(store, (43.60, -80.40), B, FRIDAY_23, WEIGHTS)


def test_reports_need_several_sessions():
    from datetime import timedelta

    from safepath.feedback import report_penalties

    now = datetime(2026, 11, 13, tzinfo=UTC)
    rows = [{"segment_id": "s", "is_night": True, "session_id": sid, "created_at": now - timedelta(days=1)}
            for sid in ("a", "a", "b")]
    night, _ = report_penalties(rows, {"s": 0}, 1, now)
    assert night[0] == 0  # only two independent sessions
    rows.append({**rows[0], "session_id": "c"})
    night, day = report_penalties(rows, {"s": 0}, 1, now)
    assert night[0] > 0 and day[0] == 0
    old = [{**r, "created_at": now - timedelta(days=365)} for r in rows]
    assert report_penalties(old, {"s": 0}, 1, now)[0][0] == 0  # decayed away


def test_business_closed_by_the_time_you_pass_does_not_count():
    # The second King St block's shops close at 23:00. Leaving at 22:55, you pass them ~23:02.
    store = make_store(hours={k: "Mo-Su 08:00-23:00" for k in range(8, 16)})
    comfort = kinds(router.plan(store, A, B, datetime(2026, 11, 13, 22, 55, tzinfo=TZ), WEIGHTS))["comfort"]
    assert comfort["distance_m"] == pytest.approx(700)
    assert comfort["open_businesses"] == 8
    assert {b["name"] for b in comfort["businesses"]} == {f"Shop {k}" for k in range(8)}
    assert all(b["passes_at"] == "2026-11-13T22:57-05:00" for b in comfort["businesses"])


def test_business_that_opens_before_you_pass_counts():
    # The first block's shops open at 23:00. Leaving at 22:58, you reach them just after.
    store = make_store(hours={k: "Mo-Su 23:00-02:00" for k in range(8)})
    comfort = kinds(router.plan(store, A, B, datetime(2026, 11, 13, 22, 58, tzinfo=TZ), WEIGHTS))["comfort"]
    assert comfort["open_businesses"] == 16


def test_darkness_is_judged_when_you_reach_each_part(store):
    dusk = router.sun_times(date(2026, 11, 13))["dusk"]
    light_only = {"lighting": 2, "businesses": 0, "police": 0, "bars": 0}
    # The dark trail's midpoint is reached ~77 s after leaving.
    before = router.plan(store, A, B, dusk - timedelta(minutes=3), light_only)
    after = router.plan(store, A, B, dusk - timedelta(seconds=30), light_only)
    assert before["routes"][0]["segments"][0]["penalties"]["lighting"] == 0
    assert after["routes"][0]["segments"][0]["penalties"]["lighting"] == pytest.approx(0.9)
    assert after["is_night"] is True  # left in daylight, but part of the walk is after dark


def test_nonholiday_segment_scoring_uses_weekly_slot_fast_path(store, monkeypatch):
    monkeypatch.setattr(router.oh, "is_open_at",
                        lambda *_args, **_kwargs: pytest.fail("date-aware evaluator used on a normal day"))

    router.segment_state(store, None, np.zeros(len(store.seg_id)), router.departure_info(FRIDAY_13))
