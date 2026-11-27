"""Cycling HTTP boundary and background prewarming, independent of walking startup."""
from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Lock
from time import perf_counter
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .computation import run_computation
from .config import MAX_AVOID_PLACES
from .cycling_comfort import calculate_cycling_alternatives, get_cycling_comfort_router
from .cycling_comfort_model import CyclingPreferences
from .cycling_router import CyclingError
from .responses import JSONBytesResponse

log = logging.getLogger('safepath.cycling')


class CyclingPoint(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    lat: float = Field(ge=-90, le=90, strict=True)
    lng: float = Field(ge=-180, le=180, strict=True)


class CyclingRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    origin: CyclingPoint
    destination: CyclingPoint
    preferences: CyclingPreferences = Field(default_factory=CyclingPreferences)
    departure_time: datetime | None = None
    waypoints: list[CyclingPoint] = Field(default_factory=list, max_length=5)
    # Kept clear of by Balanced and Most comfortable, as when walking; Fastest ignores them.
    avoid_places: list[CyclingPoint] = Field(default_factory=list, max_length=MAX_AVOID_PLACES)

    @field_validator('departure_time')
    @classmethod
    def valid_local_time(cls, value):
        from .router import local_time

        if value is not None and value.tzinfo is None:
            local = local_time(value)
            if local.astimezone(UTC).astimezone(local.tzinfo).replace(tzinfo=None) != value:
                raise ValueError('This local time does not exist during the Toronto daylight-saving transition.')
        return value


class CyclingService:
    def __init__(self, loader=get_cycling_comfort_router):
        self.loader = loader
        self.lock = Lock()
        self.future = None
        self.executor = None
        self.started = None

    def start(self, *, retry=False):
        with self.lock:
            if self.future is not None and not (retry and self.future.done() and self.future.exception()):
                return
            if self.executor is None:
                self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='cycling-prewarm')
            self.started = perf_counter()
            self.future = self.executor.submit(self.loader)
            log.info('Cycling initialization started; walking remains available')

    def status(self):
        future = self.future
        if future is None:
            return dict(state='not_started', message='Cycling has not been initialized.')
        if not future.done():
            return dict(state='initializing', message='Cycling is initializing. Please try again shortly.')
        error = future.exception()
        if error:
            return dict(state='unavailable', message=f'Cycling data unavailable: {error}')
        return dict(state='ready', message='Cycling is ready.')

    def require(self):
        self.start()
        status = self.status()
        if status['state'] != 'ready':
            raise HTTPException(503, detail=status['message'], headers={'Retry-After': '2'})
        return self.future.result()

    def close(self):
        if self.executor is not None:
            self.executor.shutdown(wait=False, cancel_futures=True)


def create_router(service):
    routes = APIRouter(prefix='/cycling', tags=['cycling'])

    @routes.get('/status')
    def status():
        return service().status()

    @routes.post('/retry')
    def retry():
        service().start(retry=True)
        return service().status()

    @routes.post('/route')
    async def route(request: CyclingRequest, http_request: Request):
        return await run_computation(http_request, calculate, request)

    def calculate(request: CyclingRequest):
        if request.waypoints:
            raise HTTPException(422, detail='Cycling currently supports one destination. Remove intermediate stops '
                                'or switch to Walking; your stop locations are preserved.')
        from .router import is_dark, local_time, place_error

        when = local_time(request.departure_time)
        engine = service().require()
        try:
            response = calculate_cycling_alternatives(request.origin.model_dump(), request.destination.model_dump(),
                                                     request.preferences, engine=engine, departure_time=when,
                                                     avoid_places=[(p.lat, p.lng) for p in request.avoid_places])
        except CyclingError as exc:
            # Same codes and wording as walking, so the app explains both the same way.
            shared = {'outside_cycling_area': 'outside_area', 'snap_too_far': 'no_street_nearby'}.get(exc.code)
            endpoint = str(exc.details.get('endpoint', '')).lower()
            if shared and endpoint in ('origin', 'destination'):
                return JSONResponse(status_code=422, content=place_error(shared, endpoint).body())
            status: Literal[422, 503] = 503 if exc.code in ('cycling_data_unavailable', 'cycling_cache_invalid') else 422
            raise HTTPException(status, detail=str(exc)) from exc
        night, sunrise, sunset = is_dark(when)
        night = night or any((r.get('time_aware') or {}).get('dark_share', 0) > 1e-9 for r in response['routes'])
        response.update(is_night=night, sun=dict(sunrise=sunrise.isoformat(), sunset=sunset.isoformat()), request_id=str(uuid4()), departure_time=when.isoformat(),
                        attribution=['© OpenStreetMap contributors',
                                     'Cycling infrastructure: Cities of Waterloo, Kitchener and Cambridge open data.',
                                     'Streetlights: City of Kitchener Open Data; OSM and existing survey observations.',
                                     'Business locations and opening hours: OpenStreetMap and existing survey snapshot.'])
        response['warnings'] = ['Cycling times use 15 km/h riding estimates; reported traffic observations are not hourly forecasts.']
        return JSONBytesResponse(response)

    return routes
