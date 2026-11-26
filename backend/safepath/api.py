"""SafePath HTTP API (FastAPI). See docs/API.md for the contract.

    uv run uvicorn safepath.api:app --reload
"""

from __future__ import annotations

import json
import logging
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime
from threading import Lock
from typing import Literal

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator

from . import ask, feedback, router
from .buddy import BuddyService
from .buddy import create_router as create_buddy_router
from .computation import run_computation
from .config import (
    ASK_MAX_AUDIO_BYTES,
    ASK_MAX_CHARS,
    ASK_MAX_SECONDS,
    ATTRIBUTION,
    AVOID_CLEARANCE_M,
    AVOID_RADIUS_M,
    CITY_LAT,
    CITY_LNG,
    CORS_ORIGINS,
    DISCLAIMER,
    FACTOR_KEYS,
    FACTORS,
    MAX_AVOID_AREAS,
    MAX_AVOID_PLACES,
    RECENT_REPORT_AREA_M,
    REPORT_CATEGORIES,
    REPORT_LOCATION_MAX_M,
    REPORT_REFRESH_S,
    STUDY_TRIPS_PATH,
    THRESHOLDS,
)
from .cycling_api import CyclingService
from .cycling_api import create_router as create_cycling_router
from .responses import JSONBytesResponse, StaticJSON
from .store import FeatureStore, load

log = logging.getLogger("safepath")
ReportCategory = Literal[tuple(k for k, _ in REPORT_CATEGORIES)]  # type: ignore[valid-type]
RouteKind = Literal["fastest", "balanced", "comfort"]


class LatLng(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class Weights(BaseModel):
    lighting: float | None = Field(None, ge=0, le=3)
    businesses: float | None = Field(None, ge=0, le=3)
    police: float | None = Field(None, ge=0, le=3)
    bars: float | None = Field(None, ge=0, le=3)


class RouteRequest(BaseModel):
    mode: Literal['walking'] = 'walking'
    origin: LatLng
    destination: LatLng
    waypoints: list[LatLng] = Field(default_factory=list, max_length=5)
    avoid_places: list[LatLng] = Field(default_factory=list, max_length=MAX_AVOID_PLACES)
    avoid_areas: list[LatLng] = Field(default_factory=list, max_length=MAX_AVOID_AREAS)
    departure_time: datetime | None = None
    weights: Weights = Weights()


class RouteFeedback(BaseModel):
    request_id: str | None = Field(None, max_length=64)
    route_kind: RouteKind
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(None, max_length=2000)
    session_id: str = Field(max_length=64)


class SegmentReport(BaseModel):
    """A street report: ``segment_id`` from tapping the map, or ``location`` (where the person is,
    #57), which is matched to the nearest street."""
    segment_id: str | None = Field(None, max_length=64)
    location: LatLng | None = None
    category: ReportCategory
    observed_at: datetime | None = None
    comment: str | None = Field(None, max_length=2000)
    session_id: str = Field(max_length=64)

    @model_validator(mode="after")
    def one_place(self):
        if (self.segment_id is None) == (self.location is None):
            raise ValueError("Send either segment_id or location")
        return self


class StudyResponse(BaseModel):
    participant_id: str = Field(max_length=64)
    trip_id: str = Field(max_length=64)
    option_a: RouteKind
    option_b: RouteKind
    choice: Literal["a", "b"]
    reason: str | None = Field(None, max_length=2000)
    request_id: str | None = Field(None, max_length=64)


class AskRequest(BaseModel):
    """A spoken request (base64 `audio` and its MediaRecorder type) or, e.g. for tests, `text`."""
    audio: str | None = Field(None, max_length=ASK_MAX_AUDIO_BYTES * 4 // 3 + 4)
    audio_type: str = Field("", max_length=64)
    text: str | None = Field(None, min_length=1, max_length=ASK_MAX_CHARS)
    session_id: str = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def one_request(self):
        if (self.audio is None) == (self.text is None):
            raise ValueError("Send either audio or text")
        return self


class State:
    store: FeatureStore
    feedback: feedback.LocalStore | feedback.PostgresStore
    segment_id_mappings: dict[str, list[str]] = {}
    cache = router.RouteCache()
    reports_loaded_at = 0.0
    lighting_payload: StaticJSON | None = None
    lighting_lock = Lock()
    reports_lock = Lock()


state = State()


def refresh_reports(force: bool = False):
    with state.reports_lock:
        if not force and time.monotonic() - state.reports_loaded_at < REPORT_REFRESH_S:
            return
        try:
            reports = state.feedback.segment_reports()
            night, day = feedback.report_penalties(
                reports, state.store.seg_index, len(state.store.seg_id),
                segment_mappings=state.segment_id_mappings)
            # Preserve cache identity when the effective penalties have not changed.
            if not np.array_equal(night, state.store.report_penalty_night):
                state.store.report_penalty_night = night
            if not np.array_equal(day, state.store.report_penalty_day):
                state.store.report_penalty_day = day
            areas = feedback.recent_report_areas(reports, state.store, segment_mappings=state.segment_id_mappings)
            recent = feedback.RecentReports.build(areas, len(state.store.seg_id))
            if not feedback.same_recent_reports(state.store.recent, recent):
                state.store.recent = recent
        except Exception:  # noqa: BLE001 — reports are a bonus factor; routing must keep working
            log.exception("could not refresh segment reports")
        state.reports_loaded_at = time.monotonic()

@asynccontextmanager
async def lifespan(_: FastAPI):
    state.store = load()
    state.buddies = BuddyService(state.store)
    state.lighting_payload = None
    state.feedback = feedback.open_store()
    state.segment_id_mappings = state.feedback.segment_id_mappings()
    refresh_reports(force=True)
    log.info("feature store loaded: %s", state.store.meta["counts"])
    from .cycling_comfort import get_cycling_comfort_router

    state.cycling = CyclingService(lambda: get_cycling_comfort_router(store=state.store))
    if os.getenv('SAFEPATH_CYCLING_PREWARM', 'true').lower() not in ('false', '0', 'no'):
        state.cycling.start()
    try:
        yield
    finally:
        state.cycling.close()


app = FastAPI(title="SafePath API", version="0.1.0", lifespan=lifespan)
app.include_router(create_buddy_router(lambda: state.buddies, refresh_reports))
app.include_router(create_cycling_router(lambda: state.cycling))
app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST"],
                   allow_headers=["*"])
app.add_middleware(GZipMiddleware, minimum_size=2000, compresslevel=6)


@app.get("/health")
def health():
    m = state.store.meta
    return {"ok": True, **m["counts"], "data_built_at": m["built_at"],
            "lit_length_share": m.get("lit_length_share"), "lamp_sources": m.get("lamp_sources")}


@app.get("/config")
def get_config():
    return {
        "factors": [f.__dict__ for f in FACTORS],
        "avoidance": {"radius_m": AVOID_RADIUS_M, "clearance_m": AVOID_CLEARANCE_M, "max_places": MAX_AVOID_PLACES,
                      "area_radius_m": RECENT_REPORT_AREA_M, "max_areas": MAX_AVOID_AREAS},
        "report_categories": [{"key": k, "label": label} for k, label in REPORT_CATEGORIES],
        "study_area": state.store.study_area,
        "bounds": state.store.bounds,
        "center": {"lat": CITY_LAT, "lng": CITY_LNG},
        "disclaimer": DISCLAIMER,
        "attribution": ATTRIBUTION,
        "help_near_m": THRESHOLDS.help_near_m,
        "ask": {"enabled": ask.enabled(), "max_seconds": ASK_MAX_SECONDS},
    }


@app.post("/route")
async def post_route(req: RouteRequest, request: Request):
    return await run_computation(request, _post_route, req)


def _post_route(req: RouteRequest):
    refresh_reports()
    weights = {k: v for k, v in req.weights.model_dump().items() if v is not None}
    try:
        result = router.plan(state.store, (req.origin.lat, req.origin.lng),
                             (req.destination.lat, req.destination.lng), req.departure_time, weights,
                             [(p.lat, p.lng) for p in req.waypoints],
                             [(p.lat, p.lng) for p in req.avoid_places],
                             [(p.lat, p.lng) for p in req.avoid_areas])
    except router.OutsideStudyArea as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    state.cache.put(result["request_id"], {
        "departure_time": result["departure_time"], "is_night": result["is_night"],
        "weights": {k: weights.get(k) for k in FACTOR_KEYS},
        "routes": {r["kind"]: {k: r[k] for k in ("distance_m", "duration_s", "open_businesses",
                                                 "lit_share", "bar_area_share", "comfort_score")}
                   for r in result["routes"]},
    })
    return JSONBytesResponse(result)


@app.post("/ask")
def post_ask(body: AskRequest):
    """A spoken request turned into planner fields (#16). It is never stored or logged."""
    try:
        return ask.interpret(body.session_id, text=body.text, audio=body.audio, audio_type=body.audio_type)
    except ask.AskError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from None


@app.get("/layers/lighting")
def lighting_layer(request: Request):
    with state.lighting_lock:
        if state.lighting_payload is None:
            s = state.store
            counts: dict[str, int] = {}
            for src in s.lamp_source:
                counts[src] = counts.get(src, 0) + 1
            state.lighting_payload = StaticJSON({"points": np.round(s.lamp_lnglat, 6).tolist(),
                                                "radius_m": THRESHOLDS.lit_radius_m, "counts": counts})
        payload = state.lighting_payload
    return payload.response(request)


@app.get("/layers/businesses")
def businesses_layer(time_: datetime | None = Query(None, alias="time")):
    when = router.local_time(time_)
    return JSONBytesResponse({"time": when.isoformat(timespec="seconds"),
                              "businesses": router.businesses_at(state.store, when)})


@app.get("/layers/help")
def help_layer(time_: datetime | None = Query(None, alias="time")):
    when = router.local_time(time_)
    return JSONBytesResponse({"time": when.isoformat(timespec="seconds"), "places": router.help_places(state.store, when)})


@app.post("/feedback/route", status_code=201)
def post_route_feedback(body: RouteFeedback):
    summary = state.cache.get(body.request_id) or {}
    row = {**body.model_dump(), "departure_time": summary.get("departure_time"),
           "route_metrics": (summary.get("routes") or {}).get(body.route_kind)}
    return {"ok": True, "id": state.feedback.insert("route_feedback", row)}


@app.post("/feedback/segment", status_code=201)
def post_segment_report(body: SegmentReport):
    s = state.store
    if body.location is not None:
        i, distance = s.nearest_segment(body.location.lat, body.location.lng)
        if distance > REPORT_LOCATION_MAX_M:
            raise HTTPException(status_code=422, detail="No street close enough to this location")
        segment_id = s.seg_id[i]
        # Kept (to about 10 m) to group reports made near each other: reports from two people steer
        # routes away from that spot for a few hours (feedback.recent_report_areas).
        lat, lng = round(body.location.lat, 4), round(body.location.lng, 4)
    elif body.segment_id in s.seg_index:
        segment_id, lat, lng = body.segment_id, None, None
    else:
        raise HTTPException(status_code=404, detail="Unknown segment")
    observed = router.local_time(body.observed_at)
    is_night, _, _ = router.is_dark(observed)
    row = {**body.model_dump(exclude={"location"}), "segment_id": segment_id,
           "observed_at": observed.isoformat(), "is_night": is_night}
    if lat is not None:
        row.update(lat=lat, lng=lng)
    report_id = state.feedback.insert("segment_reports", row)
    # Routes pick the report up at the next refresh (REPORT_REFRESH_S), not here: reloading on
    # every report would let a burst of reports slow down routing for everyone.
    return {"ok": True, "id": report_id, "segment_id": segment_id, "name": s.name[s.seg_index[segment_id]]}


@app.get("/study/trips")
def study_trips():
    return json.loads(STUDY_TRIPS_PATH.read_text())


@app.post("/study/response", status_code=201)
def post_study_response(body: StudyResponse):
    summary = state.cache.get(body.request_id) or {}
    routes = summary.get("routes") or {}
    row = {**body.model_dump(), "departure_time": summary.get("departure_time"),
           "option_a_metrics": routes.get(body.option_a), "option_b_metrics": routes.get(body.option_b)}
    return {"ok": True, "id": state.feedback.insert("study_responses", row)}


@app.exception_handler(ValueError)
def value_error(_: Request, exc: ValueError):
    return JSONResponse(status_code=422, content={"detail": str(exc)})
