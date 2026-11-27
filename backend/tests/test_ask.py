import base64
import io
import json
import logging
import urllib.error
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from safepath import api, ask, config, feedback
from safepath.config import ASK_PER_DEVICE_PER_HOUR, TZ

from .conftest import make_store

NOW = datetime(2026, 11, 13, 21, 30, tzinfo=TZ)  # a Friday evening
TEXT = "Get me home from Sample Street 12, avoid the bar strip"
AUDIO = base64.b64encode(b"\x1aE\xdf\xa3 a short webm recording").decode()


def fields(**kw):
    base = {"heard": TEXT, "intent": "walk", "emergency": False, "origin": {"kind": "none", "query": ""},
            "destination": {"kind": "none", "query": ""}, "stops": [], "departure": "",
            "weights": dict.fromkeys(config.FACTOR_KEYS, "unchanged"), "route": "unspecified",
            "weight_adjustments": dict.fromkeys(config.FACTOR_KEYS, "unchanged"),
            "panel": "none", "mode": "unchanged", "preference_scope": "trip",
            "cycling_preferences": dict.fromkeys(ask.CYCLING_KEYS, "unchanged"),
            "cycling_adjustments": dict.fromkeys(ask.CYCLING_KEYS, "unchanged"),
            "layers": dict.fromkeys(("lighting", "businesses", "help", "heatmap"), "unchanged"),
            "map_type": "unchanged", "theme": "unchanged", "trip_action": "none"}
    return {**base, **kw}


def gemini_reply(value):
    return {"candidates": [{"content": {"parts": [{"text": json.dumps(value)}]}}]}


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "load", make_store)
    monkeypatch.setattr(feedback, "open_store", lambda: feedback.LocalStore(tmp_path))
    monkeypatch.setattr(ask, "limits", ask.Limits())
    monkeypatch.setattr(config, "GEMINI_API_KEY", "test-key")
    with TestClient(api.app) as c:
        yield c


@pytest.fixture
def sent(monkeypatch):
    """Answers every Gemini call with `sent.reply`; `sent.requests` holds what was sent."""
    class Fake:
        reply = gemini_reply(fields(destination={"kind": "home", "query": ""}))
        requests: list = []

        def __call__(self, request, timeout):
            self.requests.append(request)
            if isinstance(self.reply, Exception):
                raise self.reply
            return io.BytesIO(json.dumps(self.reply).encode())

    fake = Fake()
    monkeypatch.setattr(ask.urllib.request, "urlopen", fake)
    return fake


def test_a_walk_request_becomes_planner_fields():
    out = ask.checked(fields(
        origin={"kind": "current_location", "query": ""},
        destination={"kind": "place", "query": "  Uptown   Waterloo "},
        stops=[{"kind": "place", "query": "Davis Centre, University of Waterloo"}, {"kind": "home", "query": ""}],
        departure="2026-11-13T23:00",
        weights={"lighting": "a_lot", "businesses": "unchanged", "police": "off", "bars": "a_lot"},
        route="comfort"), NOW)
    assert out == {
        "heard": TEXT, "intent": "walk", "emergency": False,
        "origin": {"kind": "current_location"},
        "destination": {"kind": "place", "query": "Uptown Waterloo"},
        "stops": [{"kind": "place", "query": "Davis Centre, University of Waterloo"}, {"kind": "home"}],
        "departure": {"mode": "at", "date": "2026-11-13", "time": "23:00"},
        "weights": {"lighting": 3, "police": 0, "bars": 3},
        "weight_adjustments": {},
        "route": "comfort",
        "panel": None, "mode": None, "preference_scope": "trip", "cycling_preferences": {},
        "cycling_adjustments": {}, "layers": {},
        "map_type": None, "theme": None, "trip_action": None,
    }


def test_anything_the_planner_cant_use_is_dropped():
    out = ask.checked(fields(
        origin={"kind": "address", "query": "x"},
        destination={"kind": "place", "query": "a" * 500},
        stops=[{"kind": "place", "query": f"Stop {i}"} for i in range(9)] + ["oops"],
        departure="2026-11-25T23:00",  # more than a week ahead
        weights={"lighting": 7, "bars": "a_lot", "extra": "a_lot"},
        route="scenic"), NOW)
    assert out["origin"] is None
    assert out["destination"] == {"kind": "place", "query": "a" * ask.MAX_QUERY_CHARS}
    assert [s["query"] for s in out["stops"]] == [f"Stop {i}" for i in range(ask.MAX_STOPS)]
    assert out["departure"] is None and out["route"] is None
    assert out["weights"] == {"bars": 3}
    for when in ("2026-11-13T20:00", "13/11 23:00", None):
        assert ask.checked(fields(departure=when), NOW)["departure"] is None
    assert ask.checked(fields(departure="now"), NOW)["departure"] == {"mode": "now"}


def test_cycling_preferences_are_trip_scoped_when_a_trip_is_requested():
    preferences = dict.fromkeys(ask.CYCLING_KEYS, "unchanged")
    preferences["traffic_avoidance"] = "a_lot"
    out = ask.checked(fields(
        mode="cycling",
        destination={"kind": "place", "query": "Uptown"},
        cycling_preferences=preferences,
        preference_scope="trip",
    ), NOW)
    assert out["intent"] == "walk"
    assert out["mode"] == "cycling"
    assert out["preference_scope"] == "trip"
    assert out["cycling_preferences"] == {"traffic_avoidance": 100}


def test_cycling_preferences_without_a_trip_are_controls_and_bars_can_be_exact():
    cycling = dict.fromkeys(ask.CYCLING_KEYS, "unchanged")
    cycling["traffic_avoidance"] = "some"
    out = ask.checked(fields(intent="control", cycling_preferences=cycling), NOW)
    assert out["intent"] == "control"
    assert out["cycling_preferences"] == {"traffic_avoidance": 60}

    walking = dict.fromkeys(config.FACTOR_KEYS, "unchanged")
    walking["bars"] = "a_lot"
    out = ask.checked(fields(weights=walking), NOW)
    assert out["weights"] == {"bars": 3}
    assert "asking to avoid what that" in ask.INSTRUCTIONS
    assert "avoid the bar strip” => bars a_lot" in ask.INSTRUCTIONS


def test_other_requests_and_empty_walks_fill_nothing():
    other = ask.checked(fields(intent="other", destination={"kind": "place", "query": "Uptown"}), NOW)
    assert other == {"heard": TEXT, "intent": "other", "emergency": False, "origin": None, "destination": None,
                     "stops": [], "departure": None, "weights": {}, "weight_adjustments": {}, "route": None,
                     "panel": None, "mode": None, "preference_scope": "trip", "cycling_preferences": {},
                     "cycling_adjustments": {}, "layers": {}, "map_type": None, "theme": None,
                     "trip_action": None}
    assert ask.checked(fields(), NOW)["intent"] == "unclear"
    assert ask.checked("not an object", NOW) | {"heard": "x"} == ask.checked(fields(intent="other"), NOW) | {"heard": "x"}
    assert ask.checked(fields(heard="  a  " + "b" * 300), NOW)["heard"] == "a " + "b" * (config.ASK_MAX_CHARS - 2)
    assert ask.checked(fields(heard=None), NOW)["heard"] == ""
    # Danger is flagged whatever else the request is.
    assert ask.checked(fields(intent="other", emergency=True), NOW)["emergency"] is True


def test_off_without_a_key(client, monkeypatch, sent):
    monkeypatch.setattr(config, "GEMINI_API_KEY", None)
    assert client.get("/config").json()["ask"] == {"enabled": False, "max_seconds": config.ASK_MAX_SECONDS}
    res = client.post("/ask", json={"text": TEXT, "session_id": "s1"})
    assert res.status_code == 503
    assert not sent.requests


def test_ask_sends_the_text_to_gemini_and_stores_nothing(client, sent, tmp_path, caplog):
    assert client.get("/config").json()["ask"]["enabled"] is True
    with caplog.at_level(logging.DEBUG):
        res = client.post("/ask", json={"text": TEXT, "session_id": "s1"})
    assert res.status_code == 200
    assert res.json()["destination"] == {"kind": "home"}
    request = sent.requests[0]
    assert request.full_url.endswith(f"/models/{config.GEMINI_MODEL}:generateContent")
    assert "key=" not in request.full_url and request.get_header("X-goog-api-key") == "test-key"
    body = json.loads(request.data)
    assert TEXT in body["contents"][0]["parts"][0]["text"]
    assert body["generationConfig"]["responseJsonSchema"] == ask.SCHEMA
    # Never written down: no feedback files, nothing in the logs.
    assert not list(tmp_path.iterdir())
    assert "Sample Street" not in caplog.text


@pytest.mark.parametrize("failure", [
    urllib.error.HTTPError("https://x", 500, "error", None, io.BytesIO(TEXT.encode())),
    TimeoutError(),
    {"promptFeedback": {"blockReason": "SAFETY"}},
    {"candidates": [{"content": {"parts": [{"text": '{"intent": "wa'}]}}]},
])
def test_gemini_failures_give_a_plain_error(client, sent, caplog, failure):
    sent.reply = failure
    with caplog.at_level(logging.DEBUG):
        res = client.post("/ask", json={"text": TEXT, "session_id": "s1"})
    assert res.status_code == 502
    assert "search for a place" in res.json()["detail"]
    assert "Sample Street" not in caplog.text


def test_a_recording_is_sent_to_gemini_as_audio(client, sent, tmp_path, caplog):
    with caplog.at_level(logging.DEBUG):
        res = client.post("/ask", json={"audio": AUDIO, "audio_type": "audio/mp4", "session_id": "s1"})
    assert res.status_code == 200 and res.json()["heard"] == TEXT
    parts = json.loads(sent.requests[0].data)["contents"][0]["parts"]
    assert "recording" in parts[0]["text"]
    assert parts[1] == {"inlineData": {"mimeType": "audio/m4a", "data": AUDIO}}, "Safari's audio/mp4 is M4A"
    assert not list(tmp_path.iterdir()) and AUDIO not in caplog.text


@pytest.mark.parametrize("body", [
    {"text": ""},
    {"text": "x" * (config.ASK_MAX_CHARS + 1)},
    {},
    {"text": "to Uptown", "audio": AUDIO, "audio_type": "audio/webm"},
    {"audio": AUDIO, "audio_type": "video/x-msvideo"},
    {"audio": "not base64!", "audio_type": "audio/webm;codecs=opus"},
    {"audio": "", "audio_type": "audio/webm"},
    {"audio": base64.b64encode(b"x" * (config.ASK_MAX_AUDIO_BYTES + 1)).decode(), "audio_type": "audio/webm"},
])
def test_bad_requests_are_refused_before_gemini(client, sent, body):
    res = client.post("/ask", json={**body, "session_id": "s1"})
    assert res.status_code == 422
    assert not sent.requests
    assert client.post("/ask", json={"text": "to Uptown", "session_id": "s1"}).status_code == 200, "no quota used"


def test_requests_are_capped_per_device_and_per_day(client, sent, monkeypatch):
    for _ in range(ASK_PER_DEVICE_PER_HOUR):
        assert client.post("/ask", json={"text": "to Uptown", "session_id": "busy"}).status_code == 200
    capped = client.post("/ask", json={"text": "to Uptown", "session_id": "busy"})
    assert capped.status_code == 429 and "search for a place" in capped.json()["detail"]
    assert client.post("/ask", json={"text": "to Uptown", "session_id": "other"}).status_code == 200
    assert len(sent.requests) == ASK_PER_DEVICE_PER_HOUR + 1

    monkeypatch.setattr(config, "ASK_PER_DAY", ASK_PER_DEVICE_PER_HOUR + 1)
    assert client.post("/ask", json={"text": "to Uptown", "session_id": "third"}).status_code == 429
    assert len(sent.requests) == ASK_PER_DEVICE_PER_HOUR + 1


def test_the_daily_cap_starts_over_the_next_day(monkeypatch):
    monkeypatch.setattr(config, "ASK_PER_DAY", 1)
    limits = ask.Limits()
    limits.take("a", NOW)
    with pytest.raises(ask.AskError):
        limits.take("b", NOW)
    limits.take("b", NOW + timedelta(days=1))
