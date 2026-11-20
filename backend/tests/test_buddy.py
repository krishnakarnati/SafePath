"""Buddy compatibility uses the real synthetic walk graph, never preset scores."""
import json
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from safepath import buddy, router
from safepath.buddy import Action, BuddyService, Search, advance, common_run, create_router
from safepath.buddy_profiles import BuddyCandidate

from .conftest import A, B, make_store

WHEN = datetime.fromisoformat('2026-11-13T22:55:00-05:00')
ZERO = {'lighting': 0, 'businesses': 0, 'police': 0, 'bars': 0}


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setattr(buddy, 'PROFILES', [
        ('one', 'Student One', 'Fictional student', 'Campus', 'Town centre', A, B, 0, ZERO),
        ('two', 'Student Two', 'Fictional student', 'Campus', 'Town centre', A, B, 5, ZERO),
        ('reverse', 'Reverse', 'Fictional student', 'Town centre', 'Campus', B, A, 0, ZERO),
        ('late', 'Late', 'Fictional student', 'Campus', 'Town centre', A, B, 30, ZERO),
    ])
    monkeypatch.setattr(buddy, 'MEETINGS', [('Public campus square', A)])
    return BuddyService(make_store())


def trip(**changes):
    return Search(**{**dict(origin=dict(lat=A[0], lng=A[1]), destination=dict(lat=B[0], lng=B[1]),
                           departure_time=WHEN, weights=ZERO), **changes})


def act(service, result, profile, action):
    return service.action(Action(token=result['token'], profile_id=profile, action=action))


def test_real_routes_overlap_direction_and_time(service, monkeypatch):
    original, calls = router.route_around_buildings, []

    def tracked(*args, **kwargs):
        calls.append(args)
        return original(*args, **kwargs)

    monkeypatch.setattr(router, 'route_around_buildings', tracked)
    monkeypatch.setattr(router, 'plan', lambda *args, **kwargs: pytest.fail('Buddy matching must not build three alternatives'))
    result = service.search(trip())
    cards = {p['id']: p for p in result['profiles']}
    assert calls
    assert cards['one']['metrics']['shared_distance_m'] == 200
    assert cards['one']['metrics']['shared_walk_percent'] == 100
    assert cards['one']['metrics']['detour_s'] == 0
    assert cards['one']['metrics']['wait_s'] == 0
    assert cards['two']['metrics']['wait_s'] == 300
    assert cards['one']['metrics']['score'] > cards['two']['metrics']['score']
    assert cards['reverse']['metrics'] is None
    assert 'same direction' in cards['reverse']['reason']
    assert cards['late']['metrics'] is None
    assert '20 minutes' in cards['late']['reason']


def test_private_until_mutual_consent_and_no_peer_endpoints(service):
    result = service.search(trip())
    serialized = json.dumps(result)
    assert result['shared'] is None
    for key in ('geometry', 'approach', 'meeting', 'lat', 'lng'):
        assert f'"{key}"' not in serialized
    result = act(service, result, 'two', 'send')
    assert result['shared'] is None
    result = act(service, result, 'two', 'simulate_accept')
    assert result['shared']['meeting']['name'] == 'Public campus square'
    assert result['shared']['shared_distance_m'] == 200
    assert result['shared']['geometry'] == [[A[1], A[0]], [round(B[1], 7), B[0]]]
    assert 'peer_origin' not in json.dumps(result)
    result = act(service, result, 'two', 'cancel')
    assert result['shared'] is None


def test_incoming_decline_end_and_invalid_transitions(service):
    result = service.search(trip())
    with pytest.raises(HTTPException, match='409'):
        act(service, result, 'two', 'simulate_accept')
    result = act(service, result, 'one', 'decline')
    assert result['shared'] is None
    with pytest.raises(HTTPException, match='409'):
        act(service, result, 'one', 'accept')
    result = service.search(trip())
    result = act(service, result, 'one', 'accept')
    assert result['shared']
    with pytest.raises(HTTPException, match='409'):
        act(service, result, 'two', 'send')
    result = act(service, result, 'one', 'end')
    assert result['shared'] is None


def test_session_capability_expiry_and_bounds(service):
    result = service.search(trip())
    with pytest.raises(HTTPException, match='410'):
        service.action(Action(token='not-a-session', profile_id='one', action='accept'))
    service.sessions[result['token']]['expires'] = 0
    with pytest.raises(HTTPException, match='410'):
        act(service, result, 'one', 'accept')
    with pytest.raises(HTTPException, match='422'):
        service.search(Search(origin={'lat':0, 'lng':0}, destination={'lat':0, 'lng':0}, departure_time=WHEN))
    with pytest.raises(HTTPException, match='422'):
        service.search(trip(weights={'lighting': 99}))


def test_overlap_is_contiguous_not_sum_of_disconnected_segments():
    def route(ids):
        return {'segments': [{'id': key, 'coords': [[key, 0], [key, 1]], 'length_m': 100} for key in ids]}
    assert common_run(route([1, 2, 3]), route([1, 9, 3]))[0] == 100
    assert common_run(route([1, 2, 3]), route([1, 2, 3]))[0] == 300


def test_waits_and_leg_clocks_use_elapsed_time_across_dst():
    start = datetime(2026, 11, 1, 1, 58, tzinfo=ZoneInfo('America/Toronto'))
    end = advance(start, 300)
    assert end.hour == 1 and end.minute == 3 and end.fold == 1
    assert (end.astimezone(UTC) - start.astimezone(UTC)).total_seconds() == 300


def test_provider_can_supply_fixed_departures_without_demo_schedule_logic():
    candidate = BuddyCandidate('fixed', 'Fictional student', 'Student', 'Campus', 'Town', A, B, WHEN, ZERO)

    class FixedProvider:
        def catalog(self):
            return [candidate.public(WHEN)]

        def candidates(self, requested_departure):
            return [candidate]

    service = BuddyService(make_store(), meetings=[('Public square', A)], provider=FixedProvider())
    assert service.search(trip())['profiles'][0]['metrics']
    late = trip(departure_time=WHEN + timedelta(minutes=30))
    assert service.search(late)['profiles'][0]['metrics'] is None


def test_api_public_catalog_and_consent(service):
    app = FastAPI()
    app.include_router(create_router(lambda: service))
    client = TestClient(app)
    public = client.get('/buddy/demo').json()
    assert public['simulated'] is True
    assert 'lat' not in public['profiles'][0]
    result = client.post('/buddy/search', json=trip().model_dump(mode='json'))
    assert result.status_code == 200
    data = result.json()
    assert data['shared'] is None
    matched = client.post('/buddy/action', json={'token': data['token'], 'profile_id': 'one', 'action': 'accept'})
    assert matched.status_code == 200 and matched.json()['shared']
    assert client.post('/buddy/search', json={**trip().model_dump(mode='json'), 'departure_time': '2026-11-13T22:55:00'}).status_code == 422


def test_actual_detours_and_avoidance_are_not_cosmetic(service, monkeypatch):
    # The alternate meeting point forces a 500m walking detour through C on this real graph.
    from .conftest import C
    service.meetings = [('Public garden', C)]
    result = service.search(trip())
    match = next(p for p in result['profiles'] if p['id'] == 'one')
    assert match['metrics']['detour_s'] > 300
    assert match['metrics']['shared_walk_percent'] == 50
    assert match['metrics']['score'] < 100
    blocked = Search(**{**trip().model_dump(), 'avoid_places': [{'lat': C[0], 'lng': C[1]}]})
    result = service.search(blocked)
    assert all(p['metrics'] is None for p in result['profiles'])


def test_peer_and_leg_cache_reused_without_freezing_time_weights_or_exclusions(service, monkeypatch):
    from safepath import buddy_routing

    from .conftest import C
    original, calls = buddy_routing.csgraph.dijkstra, []

    def tracked(*args, **kwargs):
        calls.append(kwargs)
        return original(*args, **kwargs)

    monkeypatch.setattr(buddy_routing.csgraph, 'dijkstra', tracked)
    service.search(trip())
    cold = len(calls)
    assert cold > 0
    service.search(trip())
    assert len(calls) == cold
    service.search(trip(departure_time=WHEN + timedelta(minutes=1)))
    assert len(calls) > cold
    walker = service.walker
    plain = walker.walk(A, B, WHEN, ZERO, [])
    lit = walker.walk(A, B, WHEN, {'lighting': 3}, [])
    excluded = walker.walk(A, B, WHEN, {'lighting': 3}, [C])
    assert plain['distance_m'] == excluded['distance_m'] == 200
    assert lit['distance_m'] == 700
