"""Cycling HTTP contract and initialization without downloads or shared databases."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from safepath.cycling_api import CyclingService, create_router

from .test_cycling_comfort import coordinates, engine


@pytest.fixture
def cycling_client():
    e = engine()
    calls = []
    def load():
        calls.append(True)
        return e
    service = CyclingService(load)
    service.start()
    service.future.result(timeout=2)
    app = FastAPI()
    app.include_router(create_router(lambda: service))
    with TestClient(app) as client:
        yield client, e, service, calls
    service.close()


def body(e, **changes):
    return dict(origin=coordinates(e.router, 1), destination=coordinates(e.router, 2), **changes)


def test_http_profiles_preferences_geometry_and_shared_departure(cycling_client):
    client, e, _, calls = cycling_client
    request = body(e, departure_time='2026-11-21T19:00:00-05:00')
    response = client.post('/cycling/route', json=request)
    assert response.status_code == 200
    data = response.json()
    assert data['mode'] == 'cycling' and data['request_id']
    assert data['departure_time'] == request['departure_time']
    assert [r['kind'] for r in data['routes']] == ['fastest', 'balanced', 'comfort']
    assert data['default_route_kinds'] == ['fastest', 'comfort']
    for route in data['routes']:
        assert route['geometry'] == route['geojson_geometry']['coordinates']
        assert route['detour_limit_respected'] and route['warnings']
        assert 'lit_share' not in route and 'open_businesses' not in route
    assert client.post('/cycling/route', json=body(e)).status_code == 200
    assert len(calls) == 1
    assert client.get('/cycling/status').json()['state'] == 'ready'


@pytest.mark.parametrize('changes', [
    {'origin': {'lat': 91, 'lng': -80}}, {'origin': {'lat': True, 'lng': -80}},
    {'preferences': {'traffic_avoidance': 101}}, {'preferences': {'route_directness': '50'}},
    {'preferences': {'lighting': 101}} , {'weights': {'lighting': 3}}, {'departure_time': 'bad date'},
])
def test_request_validation(cycling_client, changes):
    client, e, _, _ = cycling_client
    request = body(e)
    request.update(changes)
    response = client.post('/cycling/route', json=request)
    assert response.status_code == 422
    assert isinstance(response.json()['detail'], list)


def test_multi_stop_is_explicitly_rejected_not_silently_dropped(cycling_client):
    client, e, _, _ = cycling_client
    response = client.post('/cycling/route', json=body(e, waypoints=[coordinates(e.router, 3)]))
    assert response.status_code == 422
    assert 'Remove intermediate stops or switch to Walking' in response.json()['detail']


def test_outside_area_uses_the_walking_codes_and_wording(cycling_client):
    client, e, _, _ = cycling_client
    request = {**body(e), 'destination': {'lat': 44.0, 'lng': -81.0}}
    response = client.post('/cycling/route', json=request)
    assert response.status_code == 422
    assert response.json() == {'detail': "Your destination isn't in Kitchener, Waterloo or Cambridge.",
                               'code': 'outside_area', 'point': 'destination'}


def test_concurrent_requests_initialize_only_once_and_report_loading():
    waiting, release = Event(), Event()
    calls = []
    def load():
        calls.append(True)
        waiting.set()
        assert release.wait(3)
        return 'engine'
    service = CyclingService(load)
    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: service.start(), range(10)))
        assert waiting.wait(1)
        assert service.status()['state'] == 'initializing'
        with pytest.raises(HTTPException) as error:
            service.require()
        assert error.value.status_code == 503
        release.set()
        assert service.future.result(timeout=2) == 'engine'
        assert service.require() == 'engine'
        assert len(calls) == 1
    finally:
        release.set()
        service.close()


def test_failed_initialization_has_explicit_retry_and_does_not_loop():
    attempts = []
    def load():
        attempts.append(True)
        if len(attempts) == 1:
            raise ValueError('Missing local cycling cache')
        return 'ready'
    service = CyclingService(load)
    try:
        service.start()
        with pytest.raises(ValueError):
            service.future.result(timeout=2)
        assert service.status()['state'] == 'unavailable'
        assert 'Missing local cycling cache' in service.status()['message']
        service.start()
        assert len(attempts) == 1
        service.start(retry=True)
        assert service.future.result(timeout=2) == 'ready'
    finally:
        service.close()


def test_walking_remains_available_when_background_cycling_load_fails(monkeypatch, tmp_path):
    from safepath import api, feedback

    from .conftest import A, B, make_store

    def missing():
        raise ValueError('Cycling cache missing')
    service = CyclingService(missing)
    monkeypatch.setattr(api, 'CyclingService', lambda *args: service)
    monkeypatch.setattr(api, 'load', make_store)
    monkeypatch.setattr(feedback, 'open_store', lambda: feedback.LocalStore(tmp_path))
    monkeypatch.setenv('SAFEPATH_CYCLING_PREWARM', 'true')
    with TestClient(api.app) as client:
        with pytest.raises(ValueError):
            service.future.result(timeout=2)
        assert client.get('/health').json()['ok']
        assert client.get('/cycling/status').json()['state'] == 'unavailable'
        assert client.post('/route', json=dict(origin=dict(lat=A[0], lng=A[1]),
                                              destination=dict(lat=B[0], lng=B[1]))).status_code == 200
        assert client.post('/route', json=dict(mode='cycling', origin=dict(lat=A[0], lng=A[1]),
                                              destination=dict(lat=B[0], lng=B[1]))).status_code == 422


@pytest.mark.parametrize('value', ['2026-03-08T02:30:00', 'not-a-date'])
def test_invalid_local_departure_is_rejected(cycling_client, value):
    client, e, _, _ = cycling_client
    assert client.post('/cycling/route', json=body(e, departure_time=value)).status_code == 422


def test_temporal_http_response_and_timezone_normalization(cycling_client):
    from .test_cycling_temporal import temporal_engine

    client, _, service, _ = cycling_client
    e = temporal_engine()
    from concurrent.futures import Future
    service.future = Future()
    service.future.set_result(e)
    responses = []
    for departure in ['2026-11-20T21:00:00', '2026-11-21T02:00:00Z']:
        response = client.post('/cycling/route', json=body(e, departure_time=departure,
            preferences={'lighting': 100, 'businesses': 0}))
        assert response.status_code == 200
        data = response.json()
        assert data['is_night'] and data['sun']['sunset']
        assert data['departure_time'] == '2026-11-20T21:00:00-05:00'
        assert data['routes'][2]['time_aware']['dark_share'] == 1
        assert 'streetlight proximity' in data['routes'][2]['reason']
        assert all('summary' not in route for route in data['routes'])
        responses.append(data['routes'])
    assert responses[0] == responses[1]


def test_midmorning_cycling_trip_does_not_show_after_dark(cycling_client):
    from concurrent.futures import Future

    from .test_cycling_temporal import temporal_engine

    client, _, service, _ = cycling_client
    e = temporal_engine()
    service.future = Future()
    service.future.set_result(e)
    response = client.post('/cycling/route', json=body(e, departure_time='2026-11-22T11:30:00-05:00'))
    assert response.status_code == 200
    data = response.json()
    assert data['is_night'] is False
    assert all(route['time_aware']['dark_share'] == 0 for route in data['routes'])
