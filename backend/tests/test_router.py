from datetime import UTC, datetime

import pytest

from safepath import router
from safepath.config import TZ

from .conftest import A, B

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
