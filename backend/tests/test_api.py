import pytest
from fastapi.testclient import TestClient

from safepath import api, feedback
from safepath.config import (
    AVOID_CLEARANCE_M,
    AVOID_RADIUS_M,
    MAX_AVOID_AREAS,
    MAX_AVOID_PLACES,
    RECENT_REPORT_AREA_M,
)

from .conftest import A, B, make_store


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "load", make_store)
    monkeypatch.setattr(feedback, "open_store", lambda: feedback.LocalStore(tmp_path))
    with TestClient(api.app) as c:
        yield c


def route_body(**kw):
    return {"origin": {"lat": A[0], "lng": A[1]}, "destination": {"lat": B[0], "lng": B[1]},
            "departure_time": "2026-11-13T23:00:00-05:00",
            "weights": {"lighting": 2, "businesses": 1}, **kw}


def test_config(client):
    body = client.get("/config").json()
    assert [f["key"] for f in body["factors"]] == ["lighting", "businesses", "police", "bars"]
    assert "© OpenStreetMap contributors" in body["attribution"]
    assert set(body["bounds"]) == {"west", "south", "east", "north"}
    assert "guarantee" in body["disclaimer"]
    assert body["help_near_m"] == 250
    assert body["avoidance"] == {"radius_m": AVOID_RADIUS_M, "clearance_m": AVOID_CLEARANCE_M, "max_places": MAX_AVOID_PLACES,
                                 "area_radius_m": RECENT_REPORT_AREA_M, "max_areas": MAX_AVOID_AREAS}


def test_route_and_feedback_flow(client, tmp_path):
    res = client.post("/route", json=route_body())
    assert res.status_code == 200
    data = res.json()
    comfort = data["routes"][2]
    assert comfort["kind"] == "comfort" and comfort["distance_m"] == pytest.approx(700)
    assert comfort["businesses"] and all(b["passes_at"] for b in comfort["businesses"])

    fb = client.post("/feedback/route", json={"request_id": data["request_id"], "route_kind": "comfort",
                                              "rating": 5, "session_id": "s1"})
    assert fb.status_code == 201
    seg = comfort["segments"][0]["id"]
    rep = client.post("/feedback/segment", json={"segment_id": seg, "category": "poor_lighting",
                                                 "session_id": "s1"})
    assert rep.status_code == 201
    study = client.post("/study/response", json={
        "participant_id": "P01", "trip_id": "t01", "option_a": "comfort", "option_b": "fastest",
        "choice": "a", "reason": "lit", "request_id": data["request_id"]})
    assert study.status_code == 201
    saved = (tmp_path / "study_responses.jsonl").read_text()
    assert '"option_a_metrics": {"distance_m": 700.0' in saved
    # Feedback never stores where people walked.
    assert "origin" not in saved and "43.46" not in (tmp_path / "route_feedback.jsonl").read_text()


def test_validation(client):
    assert client.post("/route", json=route_body(weights={"lighting": 9})).status_code == 422
    assert client.post("/feedback/segment", json={"segment_id": "nope", "category": "poor_lighting",
                                                  "session_id": "s"}).status_code == 404
    assert client.post("/feedback/segment", json={"segment_id": "1-2", "category": "homeless",
                                                  "session_id": "s"}).status_code == 422


def test_layers(client):
    lighting = client.get("/layers/lighting").json()
    assert len(lighting["points"]) == 2 and lighting["radius_m"] == 25
    assert lighting["counts"] == {"kitchener": 1, "osm": 1}
    biz = client.get("/layers/businesses", params={"time": "2026-11-13T23:00:00-05:00"}).json()
    assert len(biz["businesses"]) == 16 and all(b["open"] for b in biz["businesses"])
    help_ = client.get("/layers/help").json()
    assert [(p["id"], p["category"], p["open"]) for p in help_["places"]] == [("node/99", "hospital", None)]


def test_avoid_places_validation_and_unavailable_routes(client):
    avoids = [{"lat": A[0], "lng": A[1]}]
    data = client.post("/route", json=route_body(avoid_places=avoids)).json()
    assert [r["kind"] for r in data["routes"]] == ["fastest"]
    assert data["avoidance"] == {"radius_m": AVOID_RADIUS_M, "clearance_m": AVOID_CLEARANCE_M, "places": avoids}
    assert len(data["unavailable_routes"]) == 2
    assert client.post("/route", json=route_body(avoid_places=avoids * 21)).status_code == 422
    assert client.post("/route", json=route_body(avoid_places=[{"lat": 91, "lng": 0}])).status_code == 422
    assert client.post("/route", json=route_body(avoid_places=[{"lat": "bad", "lng": 0}])).status_code == 422


def test_segment_mappings_are_cached_after_startup(client, monkeypatch):
    monkeypatch.setattr(api.state.feedback, "segment_id_mappings",
                        lambda: pytest.fail("mapping table should only be read at startup"))

    api.refresh_reports(force=True)

    assert api.state.segment_id_mappings == {}


def test_route_errors_say_which_case_and_place(client):
    """Each 422 names what SafePath covers, and which place to change (docs/API.md, Route errors)."""
    def error(**kw):
        res = client.post("/route", json=route_body(**kw))
        assert res.status_code == 422
        return res.json()

    far = error(origin={"lat": 43.7, "lng": -80.3})
    assert far == {"detail": "Your start isn't in Kitchener, Waterloo or Cambridge.", "code": "outside_area",
                   "point": "origin"}
    # Inside the service area but nowhere near a mapped street: not "outside Waterloo Region".
    field = error(destination={"lat": A[0] - 0.008, "lng": A[1] - 0.008})
    assert field["code"] == "no_street_nearby" and field["point"] == "destination"
    assert field["detail"].startswith("Your destination is too far from a mapped street")
    same = error(destination={"lat": A[0], "lng": A[1]})
    assert same == {"detail": "Your start and destination are the same place.", "code": "same_place"}
    stop = error(waypoints=[{"lat": 43.7, "lng": -80.3}])
    assert (stop["code"], stop["point"], stop["stop"]) == ("outside_area", "stop", 1)
    assert stop["detail"] == "Stop 1 isn't in Kitchener, Waterloo or Cambridge."
