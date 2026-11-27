"""Places to avoid when cycling: Balanced and Most comfortable keep clear of whole edges; Fastest never changes."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from pipeline import cycling_network as network
from safepath.cycling_api import CyclingService, create_router
from safepath.cycling_router import Coordinate

from .test_cycling_comfort import by_kind, coordinates, engine, trip_graph

ORIGIN = network.TO_METRES.transform(-80.54, 43.45)


def square():
    """Node 1 at (0, 0) to node 2 at (600, 0) on a fast main road, or round by a quiet path 1 → 3 (0, 300) → 4 → 2."""
    return engine(trip_graph(300, width=600))


def place(x, y):
    """A place `x` m east and `y` m north of node 1."""
    lng, lat = network.TO_WGS84.transform(ORIGIN[0] + x, ORIGIN[1] + y)
    return dict(lat=lat, lng=lng)


def trip(e, *places, start=1, end=2, origin=None):
    return e.alternatives(origin or coordinates(e.router, start), coordinates(e.router, end), max_snap_m=150,
                          avoid_places=list(places))


def kept_clear(e, response, places):
    blocked, _ = e.avoided_edges([Coordinate.parse(p) for p in places])
    return all(not blocked[e._edge_ids(route)].any() for route in response['routes'] if route['kind'] != 'fastest')


def test_a_place_beside_the_fastest_road_takes_the_others_round_it_and_leaves_fastest_alone():
    e = square()
    before = trip(e)
    near_road = place(300, -100)  # 100 m from the main road, 316 m from either end
    after = trip(e, near_road)
    assert [r['node_ids'] for r in before['routes']] == [[1, 2]] * 3  # the quiet path is past the detour limit
    routes = by_kind(after)
    assert routes['fastest']['node_ids'] == [1, 2]
    assert {k: v for k, v in routes['fastest'].items() if k != 'same_as'} == {
        k: v for k, v in by_kind(before)['fastest'].items() if k != 'same_as'}
    # The detour limit counts from the quickest way round, so both still have a route.
    assert routes['balanced']['node_ids'] == routes['comfort']['node_ids'] == [1, 3, 4, 2]
    assert all(r['detour_limit_respected'] for r in after['routes'])
    assert routes['comfort']['same_as'] == ['balanced'] and routes['fastest']['same_as'] == []
    assert 'keeps 200 m from your places to avoid' in routes['comfort']['reason']
    assert kept_clear(e, after, [near_road])
    assert after['unavailable_routes'] == []
    assert after['avoidance'] == dict(radius_m=200, clearance_m=201, places=[near_road])
    # Nothing is left behind in the shared engine.
    assert trip(e)['routes'] == before['routes']


def test_without_places_nothing_changes():
    e = square()
    response = trip(e)
    assert response['unavailable_routes'] == []
    assert response['avoidance'] == dict(radius_m=200, clearance_m=201, places=[])
    assert response['routes'] == e.alternatives(coordinates(e.router, 1), coordinates(e.router, 2), max_snap_m=150)['routes']


@pytest.mark.parametrize('where', [(-150, 0), (750, 0)])
def test_a_start_or_destination_inside_an_avoided_area_offers_only_fastest(where):
    e = square()
    response = trip(e, place(*where))
    assert [r['kind'] for r in response['routes']] == ['fastest']
    assert response['routes'][0]['node_ids'] == [1, 2]
    assert [r['kind'] for r in response['unavailable_routes']] == ['balanced', 'comfort']
    assert all('No cycling route can keep 200 m' in r['reason'] for r in response['unavailable_routes'])


def test_the_start_as_asked_for_counts_too_not_only_where_it_joins_the_network():
    e = square()
    # 120 m west of node 1, where it joins the network: 180 m from a place 300 m west of the node.
    response = trip(e, place(-300, 0), origin=place(-120, 0))
    assert response['routes'][0]['snapped_origin']['node_id'] == 1
    assert [r['kind'] for r in response['routes']] == ['fastest']
    assert trip(e, place(-330, 0), origin=place(-120, 0))['unavailable_routes'] == []


def test_no_way_round_offers_only_fastest():
    e = square()
    response = trip(e, place(300, -100), place(300, 400))  # one beside the main road, one beside the quiet path
    assert [r['kind'] for r in response['routes']] == ['fastest']
    assert [r['kind'] for r in response['unavailable_routes']] == ['balanced', 'comfort']


def test_a_place_away_from_every_route_changes_nothing():
    e = square()
    far = place(300, 1000)
    response = trip(e, far)
    assert response['routes'] == trip(e)['routes']
    assert response['avoidance']['places'] == [far]


def test_too_many_places_are_refused():
    e = square()
    with pytest.raises(ValueError, match='A maximum of 20 places'):
        trip(e, *[place(300, 1000 + i) for i in range(21)])


@pytest.fixture
def client():
    e = square()
    service = CyclingService(lambda: e)
    service.start()
    service.future.result(timeout=2)
    app = FastAPI()
    app.include_router(create_router(lambda: service))
    with TestClient(app) as test_client:
        yield test_client, e
    service.close()


def test_http_requests_send_places_to_avoid_and_get_them_back(client):
    http, e = client
    body = dict(origin=coordinates(e.router, 1), destination=coordinates(e.router, 2))
    response = http.post('/cycling/route', json=dict(body, avoid_places=[place(300, -100)]))
    assert response.status_code == 200
    data = response.json()
    assert [r['kind'] for r in data['routes']] == ['fastest', 'balanced', 'comfort']
    assert data['avoidance'] == dict(radius_m=200, clearance_m=201, places=[place(300, -100)])
    assert by_kind(data)['comfort']['node_ids'] == [1, 3, 4, 2]
    only_fastest = http.post('/cycling/route', json=dict(body, avoid_places=[place(-150, 0)])).json()
    assert [r['kind'] for r in only_fastest['routes']] == ['fastest']
    assert len(only_fastest['unavailable_routes']) == 2
    assert http.post('/cycling/route', json=body).json()['avoidance']['places'] == []


@pytest.mark.parametrize('places', [
    [dict(lat=91, lng=-80.5)], [dict(lat=43.45)], [dict(lat=43.45, lng=-80.5, label='Home')],
    [dict(lat=43.45, lng=-80.5)] * 21,
])
def test_http_refuses_malformed_or_too_many_places(client, places):
    http, e = client
    body = dict(origin=coordinates(e.router, 1), destination=coordinates(e.router, 2), avoid_places=places)
    assert http.post('/cycling/route', json=body).status_code == 422
