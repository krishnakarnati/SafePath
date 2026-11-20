"""Report while walking (#57): the short-term rule, trip-only avoid areas and location reports."""
from contextlib import nullcontext
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import numpy as np
import psycopg
import pytest
from fastapi.testclient import TestClient

from safepath import api, feedback, router
from safepath.config import RECENT_REPORT_DURATION_H

from .conftest import A, B, make_store
from .test_avoidance import WHEN, ZERO, graph


def report(session, when, lat, lng, category="few_people", segment_id="1-2"):
    return {"segment_id": segment_id, "category": category, "is_night": False, "session_id": session,
            "created_at": when.isoformat(), "observed_at": when.isoformat(), "lat": lat, "lng": lng}


def shortcut_store():
    """graph() with the way round shortened to 2 × 600 m, so a small penalty on the direct 1000 m
    street is enough to send the comfort route round."""
    store, points, place = graph()
    return replace(store, length=np.array([1000.0, 600.0, 600.0])), points, place


def with_areas(store, reports, now=WHEN):
    store.recent = feedback.RecentReports.build(feedback.recent_report_areas(reports, store, now), len(store.seg_id))
    return store


def test_two_sessions_nearby_make_one_area_on_that_street():
    store, _, place = graph()
    mid, near = place(500, 0), place(560, 40)  # ~70 m apart
    areas = feedback.recent_report_areas([report("s1", WHEN - timedelta(minutes=50), *mid),
                                          report("s2", WHEN - timedelta(minutes=10), *near)], store, WHEN)
    assert len(areas) == 1
    assert list(areas[0].segments) == [0]  # only the direct street is near the centre
    assert areas[0].until == pytest.approx((WHEN - timedelta(minutes=10)).timestamp() + RECENT_REPORT_DURATION_H * 3600)


def test_one_report_or_one_session_reporting_twice_changes_nothing():
    store, _, place = graph()
    mid = place(500, 0)
    assert feedback.recent_report_areas([report("s1", WHEN, *mid)], store, WHEN) == []
    twice = [report("s1", WHEN - timedelta(minutes=30), *mid),
             report("s1", WHEN, *mid, category="poor_lighting")]
    assert feedback.recent_report_areas(twice, store, WHEN) == []


def test_reports_too_far_apart_in_place_or_time_dont_count_together():
    store, _, place = graph()
    far = [report("s1", WHEN, *place(300, 0)), report("s2", WHEN, *place(700, 0))]  # 400 m apart
    assert feedback.recent_report_areas(far, store, WHEN) == []
    late = [report("s1", WHEN - timedelta(hours=3), *place(500, 0)), report("s2", WHEN, *place(500, 0))]
    assert feedback.recent_report_areas(late, store, WHEN) == []


def test_area_fades_after_six_hours():
    store, _, place = graph()
    pair = [report("s1", WHEN, *place(500, 0)), report("s2", WHEN, *place(510, 0))]
    assert feedback.recent_report_areas(pair, store, WHEN + timedelta(hours=5, minutes=59))
    assert feedback.recent_report_areas(pair, store, WHEN + timedelta(hours=6)) == []


def test_map_reports_count_at_the_middle_of_their_street_and_old_ones_dont_count():
    store, _, _ = graph()
    taps = [report("s1", WHEN, None, None, segment_id="1-2"), report("s2", WHEN, None, None, segment_id="1-2")]
    assert len(feedback.recent_report_areas(taps, store, WHEN)) == 1
    # Sent now about something noticed last week: counts towards the long-term rule only.
    old = [{**r, "observed_at": (WHEN - timedelta(days=7)).isoformat()} for r in taps]
    assert feedback.recent_report_areas(old, store, WHEN) == []


def test_routes_keep_away_a_little_and_say_why():
    store, (a, b, _), place = shortcut_store()
    before = router.plan(store, a, b, WHEN, ZERO)
    assert before["routes"][2]["distance_m"] == 1000 and before["routes"][0]["reported_areas"] == []

    with_areas(store, [report("s1", WHEN - timedelta(minutes=30), *place(500, 0)),
                       report("s2", WHEN, *place(520, 0))])
    after = router.plan(store, a, b, WHEN, ZERO)
    fastest, _, comfort = after["routes"]
    assert fastest["distance_m"] == 1000  # the fastest route is never changed
    assert len(fastest["reported_areas"]) == 1
    assert fastest["reason"].endswith(router.RECENT_REPORT_REASON)
    assert comfort["distance_m"] == 1200 and comfort["reported_areas"] == []
    assert router.RECENT_REPORT_REASON not in comfort["reason"]
    # Planning for after the area has faded, or for before anyone reported: no penalty and no line.
    for when in (WHEN + timedelta(hours=7), WHEN - timedelta(hours=2)):
        other = router.plan(store, a, b, when, ZERO)
        assert other["routes"][2]["distance_m"] == 1000 and other["routes"][0]["reported_areas"] == []


def test_a_refresh_during_planning_cant_break_the_route(monkeypatch):
    store, (a, b, _), place = shortcut_store()
    with_areas(store, [report("s1", WHEN, *place(500, 0)), report("s2", WHEN, *place(520, 0))])
    real = router.build_route

    def build_then_refresh(*args, **kwargs):
        route = real(*args, **kwargs)
        store.recent = feedback.RecentReports.build([], len(store.seg_id))  # another request refreshed
        return route

    monkeypatch.setattr(router, "build_route", build_then_refresh)
    assert len(router.plan(store, a, b, WHEN, ZERO)["routes"][0]["reported_areas"]) == 1


def test_nearby_areas_at_different_times_both_keep_their_streets():
    store, _, place = graph()
    p, q = place(300, 0), place(440, 0)  # 140 m apart
    areas = feedback.recent_report_areas(
        [report("s1", WHEN - timedelta(hours=1), *p), report("s2", WHEN - timedelta(hours=1), *p),
         report("s3", WHEN, *q), report("s4", WHEN, *q)], store, WHEN)
    assert len(areas) == 2


def test_mapping_to_a_street_no_longer_loaded_is_skipped():
    store, _, _ = graph()
    taps = [report(f"s{k}", WHEN, None, None, segment_id="old") for k in (1, 2)]
    assert feedback.recent_report_areas(taps, store, WHEN, {"old": ["gone-1", "1-2"]})
    assert feedback.recent_report_areas(taps, store, WHEN, {"old": ["gone-1"]}) == []


def test_area_the_trip_starts_in_is_not_listed():
    store, (a, b, _), place = shortcut_store()
    with_areas(store, [report("s1", WHEN, *a), report("s2", WHEN, *a)])
    assert all(r["reported_areas"] == [] for r in router.plan(store, a, b, WHEN, ZERO)["routes"])


def test_avoid_areas_route_round_even_when_starting_inside_one():
    store, (a, b, _), place = graph()  # the way round is 1562 m against 1000 m direct
    around = router.plan(store, a, b, WHEN, ZERO, avoid_areas=[place(500, 0)])
    assert [r["distance_m"] for r in around["routes"]] == [1000, pytest.approx(1562, abs=1),
                                                          pytest.approx(1562, abs=1)]
    # Starting inside the area still gives every route (avoid_places would refuse this trip).
    from_inside = router.plan(store, a, b, WHEN, ZERO, avoid_areas=[a])
    assert len(from_inside["routes"]) == 3 and from_inside["unavailable_routes"] == []
    with pytest.raises(ValueError):
        router.plan(store, a, b, WHEN, ZERO, avoid_areas=[a] * 6)


def test_no_way_around_still_routes_and_still_says_so():
    store, (a, b, _), place = graph()
    store = replace(store, length=np.array([1000.0, 10000.0, 10000.0]))  # going round is far too long
    with_areas(store, [report("s1", WHEN, *place(500, 0)), report("s2", WHEN, *place(500, 10))])
    result = router.plan(store, a, b, WHEN, ZERO, avoid_areas=[place(500, 0)])
    assert len(result["routes"]) == 3 and all(r["reported_areas"] for r in result["routes"])


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "load", make_store)
    monkeypatch.setattr(feedback, "open_store", lambda: feedback.LocalStore(tmp_path))
    with TestClient(api.app) as c:
        yield c


TRAIL_MIDDLE = {"lat": A[0], "lng": (A[1] + B[1]) / 2}


def route_now(c):
    return c.post("/route", json={"origin": {"lat": A[0], "lng": A[1]}, "destination": {"lat": B[0], "lng": B[1]},
                                  "weights": {"lighting": 0, "businesses": 0}}).json()


def test_report_by_location_finds_the_street_and_keeps_the_location(client, tmp_path):
    res = client.post("/feedback/segment", json={"location": TRAIL_MIDDLE, "category": "few_people",
                                                 "session_id": "s1"})
    assert res.status_code == 201
    assert res.json()["segment_id"] == "1-2" and res.json()["name"] == "Park trail"
    saved = (tmp_path / "segment_reports.jsonl").read_text()
    assert '"segment_id": "1-2"' in saved and f'"lat": {round(TRAIL_MIDDLE["lat"], 4)}' in saved

    far = {"lat": A[0] + 0.005, "lng": A[1]}  # ~550 m from any street
    assert client.post("/feedback/segment", json={"location": far, "category": "few_people",
                                                  "session_id": "s1"}).status_code == 422
    both = {"location": TRAIL_MIDDLE, "segment_id": "1-2", "category": "other", "session_id": "s1"}
    assert client.post("/feedback/segment", json=both).status_code == 422
    assert client.post("/feedback/segment", json={"category": "other", "session_id": "s1"}).status_code == 422


def test_second_persons_report_shows_on_routes_after_the_next_refresh(client):
    body = {"location": TRAIL_MIDDLE, "category": "harassment_experienced"}
    client.post("/feedback/segment", json={**body, "session_id": "s1"})
    client.post("/feedback/segment", json={**body, "session_id": "s1"})
    api.refresh_reports(force=True)  # what the once-a-minute refresh does
    assert route_now(client)["routes"][0]["reported_areas"] == []  # one person, twice: nothing
    client.post("/feedback/segment", json={**body, "session_id": "s2"})
    api.refresh_reports(force=True)
    fastest = route_now(client)["routes"][0]
    assert len(fastest["reported_areas"]) == 1 and router.RECENT_REPORT_REASON in fastest["reason"]


def test_routing_keeps_working_when_recent_reports_fail(client, monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(feedback, "recent_report_areas", broken)
    api.refresh_reports(force=True)
    assert len(route_now(client)["routes"]) == 3


def test_postgres_reports_load_before_the_location_migration_is_run():
    class Connection:
        def execute(self, sql, _params):
            if "lat, lng" in sql:
                raise psycopg.errors.UndefinedColumn("column lat does not exist")
            return SimpleNamespace(description=[SimpleNamespace(name="segment_id")], fetchall=lambda: [("1-2",)])

    store = feedback.PostgresStore.__new__(feedback.PostgresStore)
    store.pool = SimpleNamespace(connection=lambda: nullcontext(Connection()))
    assert store.segment_reports() == [{"segment_id": "1-2"}]


def test_location_report_still_saves_before_the_location_migration_is_run():
    sent = []

    class Connection:
        def execute(self, sql, params):
            if "lat" in sql:
                raise psycopg.errors.UndefinedColumn("column lat does not exist")
            sent.append(sql)
            return SimpleNamespace(fetchone=lambda: ("id-1",))

    store = feedback.PostgresStore.__new__(feedback.PostgresStore)
    store.pool = SimpleNamespace(connection=lambda: nullcontext(Connection()))
    row = {"segment_id": "1-2", "category": "other", "session_id": "s1", "lat": 43.46, "lng": -80.52}
    assert store.insert("segment_reports", row) == "id-1"
    assert "lat" not in sent[0]
    with pytest.raises(psycopg.errors.UndefinedColumn):
        store.insert("route_feedback", {"lat": 1})
