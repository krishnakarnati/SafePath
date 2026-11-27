"""Deterministic comfort alternatives on small directed source-derived graphs."""
import json
import sqlite3
import subprocess
import sys

import networkx as nx
import numpy as np
import pytest
from pydantic import ValidationError

from pipeline import cycling_network as network
from safepath import cycling_comfort as comfort
from safepath.cycling_attributes import road_class, speed_limit
from safepath.cycling_comfort_model import (
    CyclingComfortPolicy,
    CyclingPreferences,
    edge_components,
    municipal_coverage,
)
from safepath.cycling_router import CyclingRouter, DisconnectedCyclingNetwork, NoDirectedCyclingRoute

from .test_cycling_router import document, location, router


def trip_graph(height=10, *, width=100, direct=None, side=None):
    origin = network.TO_METRES.transform(-80.54, 43.45)
    xy = {1: (0, 0), 2: (width, 0), 3: (0, height), 4: (width, height)}
    g = nx.MultiDiGraph(crs='EPSG:4326')
    for node, (x, y) in xy.items():
        lng, lat = network.TO_WGS84.transform(origin[0] + x, origin[1] + y)
        g.add_node(node, x=lng, y=lat, street_count=2)
    for i, (u, v) in enumerate([(1, 2), (1, 3), (3, 4), (4, 2)]):
        tags = dict(highway='primary', maxspeed='80') if i == 0 else dict(highway='cycleway', bicycle='designated')
        tags.update((direct if i == 0 else side) or {})
        g.add_edge(u, v, osmid=100 + i, **tags)
    g.graph['cycling_metadata'] = json.dumps(dict(schema_version=network.SCHEMA,
        source_direction='osmnx_all_oneway', boundary_hash=network.boundary_hash(document())))
    return CyclingRouter(network.build_graph(g), document())


def coordinates(r, node):
    lng, lat = r.lnglat[r.node_index[node]]
    return dict(lat=float(lat), lng=float(lng))


def road(edge, **changes):
    value = dict(road_classification=road_class(edge.highway),
                 speed_limit=speed_limit(edge.osm_tags.get('maxspeed')), aadt=20000 if edge.highway == 'primary' else 100,
                 aadt_type_verified=True, aadt_source='Official synthetic source', aadt_measurement_verified=False)
    return dict(value, **changes)


def infrastructure(*, fraction=1, direction='bidirectional', category='protected_bike_lane', status='matched'):
    return dict(status=status, projected_edge_length_m=100, coverage_fraction=fraction,
                matches=[dict(category=category, intervals_m=[[0, 100 * fraction]], confidence='conservative_geometry',
                              reason=None, directional_applicability=direction, direction_evidence='Explicit synthetic source field')],
                ambiguous=[])


def engine(r=None, attributes=None, policy=None):
    r = trip_graph() if r is None else r
    rows = [(road(e), {}) if attributes is None else attributes(e) for e in r.edges]
    return comfort.CyclingComfortRouter(r, rows, **({'policy': policy} if policy is not None else {}))


def alternatives(e, prefs=None, start=1, end=2):
    return e.alternatives(coordinates(e.router, start), coordinates(e.router, end), prefs, max_snap_m=0)


def by_kind(response):
    return {route['kind']: route for route in response['routes']}


def only(name, value=100, directness=100):
    result = {key: 0 for key in CyclingPreferences.model_fields}
    result.update({name: value, 'route_directness': directness})
    return result


@pytest.mark.parametrize('key', list(CyclingPreferences.model_fields))
@pytest.mark.parametrize('invalid', [-1, 101, 1.5, True, '50', None])
def test_preference_validation_is_strict(key, invalid):
    with pytest.raises(ValidationError):
        CyclingPreferences.model_validate({key: invalid})


def test_defaults_and_unknown_preferences():
    assert CyclingPreferences().model_dump() == dict(traffic_avoidance=60, infrastructure_preference=75,
        high_speed_avoidance=60, residential_preference=50, lighting=60, businesses=25, route_directness=50)
    with pytest.raises(ValidationError):
        CyclingPreferences.model_validate({'unsupported': 50})
    with pytest.raises(ValidationError):
        CyclingComfortPolicy(cycling_speed_kmh=float('nan'))
    with pytest.raises(ValidationError):
        CyclingComfortPolicy(balanced_weight=4, comfort_weight=2)


def test_fastest_is_minimum_estimated_time_and_independent_of_preferences():
    e = engine()
    first = by_kind(alternatives(e))['fastest']
    other = by_kind(alternatives(e, only('traffic_avoidance', 0)))['fastest']
    assert first['node_ids'] == [1, 2] == other['node_ids']
    assert first['network_duration_s'] == pytest.approx(first['network_distance_m'] / (15 / 3.6))
    # Posted car limits never become bicycle speeds.
    assert first['network_duration_s'] > first['network_distance_m'] / (80 / 3.6)
    assert first['estimated_time']


def test_default_comfort_and_balanced_have_explicit_different_caps():
    routes = by_kind(alternatives(engine()))
    assert routes['fastest']['node_ids'] == [1, 2]
    assert routes['comfort']['node_ids'] == [1, 3, 4, 2]
    assert routes['balanced']['node_ids'] == [1, 2]
    assert routes['balanced']['max_extra_duration_s'] < routes['comfort']['max_extra_duration_s']
    assert routes['comfort']['comfort_score'] > routes['fastest']['comfort_score']


@pytest.mark.parametrize('preference', ['traffic_avoidance', 'infrastructure_preference', 'high_speed_avoidance', 'residential_preference'])
def test_each_preference_changes_route_when_supported_by_data(preference):
    e = engine()
    assert by_kind(alternatives(e, only(preference, 0)))['comfort']['node_ids'] == [1, 2]
    assert by_kind(alternatives(e, only(preference)))['comfort']['node_ids'] == [1, 3, 4, 2]


def test_reported_aadt_drives_routing_even_when_road_classes_are_the_same():
    r = trip_graph(direct={'highway': 'residential'}, side={'highway': 'residential'})
    e = engine(r, lambda edge: (road(edge, aadt=20000 if edge.osm_way == 100 else 100), {}))
    routes = by_kind(alternatives(e, only('traffic_avoidance')))
    assert routes['comfort']['node_ids'] == [1, 3, 4, 2]
    assert routes['comfort']['reported_aadt_distance_weighted_mean'] == pytest.approx(100)


def test_municipal_directional_infrastructure_can_change_exact_parallel_choice():
    r = router([(1, 2, {}), (1, 2, {})])
    e = engine(r, lambda edge: (road(edge), infrastructure() if edge.osm_way == 101 else {}))
    result = e.alternatives(location(1), location(2), only('infrastructure_preference'), max_snap_m=0)
    routes = by_kind(result)
    assert routes['fastest']['edges'][0]['osm_way_id'] == 100
    assert routes['comfort']['edges'][0]['osm_way_id'] == 101
    assert routes['comfort']['edges'][0]['key'] != routes['fastest']['edges'][0]['key']


@pytest.mark.parametrize('direction', ['unknown', None])
def test_unknown_municipal_direction_gives_no_confirmed_benefit(direction):
    r = router([(1, 2, {})])
    plain = edge_components(r.edges[0], road(r.edges[0]), {})
    unknown = edge_components(r.edges[0], road(r.edges[0]), infrastructure(direction=direction))
    assert unknown['municipal_fraction'] == 0 and unknown['protected_dedicated_fraction'] == 0
    assert unknown['infrastructure'] == plain['infrastructure']
    assert unknown['uncertain_municipal_fraction'] == 1


def test_ambiguous_and_unmatched_facilities_do_not_become_confirmed():
    for status in ['ambiguous', 'no_match', 'unavailable_or_outside_coverage']:
        assert municipal_coverage(infrastructure(status=status)) == (0, 0, 0)
    value = infrastructure()
    value['matches'][0]['confidence'] = 'uncertain'
    assert municipal_coverage(value) == (0, 0, 0)
    value['matches'][0]['confidence'] = 'conservative_geometry'
    value['matches'][0]['direction_evidence'] = None
    assert municipal_coverage(value) == (0, 0, 0)


def test_partial_coverage_and_duplicates_are_proportional_and_conflicts_excluded():
    half = infrastructure(fraction=.5)
    half['matches'] *= 2
    assert municipal_coverage(half) == pytest.approx((.5, .5, .5))
    half['matches'].append(dict(half['matches'][0], category='painted_bike_lane'))
    assert municipal_coverage(half) == (0, 0, 0)


def test_missing_aadt_and_speed_stay_unknown_with_disclosed_proxies():
    r = router()
    e = engine(r, lambda edge: (road(edge, aadt=None, speed_limit=speed_limit(None)), {}))
    routes = e.alternatives(location(1), location(3))['routes']
    for route in routes:
        assert route['reported_aadt_distance_weighted_mean'] is None
        assert route['known_posted_speed_mean_kmh'] is None
        assert route['data_coverage']['traffic_proxy_share'] == 1
        assert route['data_coverage']['speed_proxy_share'] == 1
        assert any('proxy' in warning or 'proxies' in warning for warning in route['warnings'])
    assert np.all(e.components['traffic'] > 0)


def test_known_zero_aadt_is_different_from_missing_and_unverified_counts_are_excluded():
    edge = router().edges[0]
    known = edge_components(edge, road(edge, aadt=0), {})
    missing = edge_components(edge, road(edge, aadt=None), {})
    unverified = edge_components(edge, road(edge, aadt=0, aadt_type_verified=False), {})
    assert known['aadt_known'] == 1 and known['traffic'] == 0
    assert missing['aadt_known'] == 0 and missing['traffic'] > 0
    assert unverified['traffic'] == missing['traffic']


def test_directness_and_absolute_caps_are_enforced_for_all_returned_profiles():
    e = engine()
    close = by_kind(alternatives(e, only('infrastructure_preference', directness=0)))
    assert all(route['node_ids'] == [1, 2] for route in close.values())
    assert all(route['max_extra_duration_s'] == 0 for route in close.values())
    long = engine(trip_graph(height=100))
    routes = by_kind(alternatives(long, only('infrastructure_preference')))
    assert routes['comfort']['node_ids'] == [1, 2]
    limited = engine(policy=CyclingComfortPolicy(balanced_max_extra_s=1, comfort_max_extra_s=2))
    assert by_kind(alternatives(limited))['comfort']['node_ids'] == [1, 2]
    for response in [alternatives(e), alternatives(long), alternatives(limited)]:
        for route in response['routes']:
            assert route['detour_limit_respected']
            assert route['extra_duration_s'] <= route['max_extra_duration_s'] + 1e-8


def test_legal_oneway_and_contraflow_permissions_are_preserved():
    r = router([(1, 2, {'oneway': 'yes'})])
    e = engine(r)
    assert e.alternatives(location(1), location(2), max_snap_m=0)['routes'][0]['node_ids'] == [1, 2]
    with pytest.raises(NoDirectedCyclingRoute):
        e.alternatives(location(2), location(1), max_snap_m=0)
    r = router([(1, 2, {'oneway': 'yes', 'oneway:bicycle': 'no'})])
    assert all(route['node_ids'] == [2, 1] for route in engine(r).alternatives(location(2), location(1))['routes'])


def test_disconnected_nodes_are_not_artificially_joined_and_fallback_is_reused():
    r = router([(1, 2, {}), (2, 3, {}), (5, 6, {})])
    e = engine(r)
    with pytest.raises(DisconnectedCyclingNetwork):
        e.alternatives(location(5), location(3), max_snap_m=0)
    result = e.alternatives(location(5), location(3))
    origin = result['routes'][0]['snapped_origin']
    assert origin['fallback_used']
    assert all(route['snapped_origin'] == origin for route in result['routes'])


def test_endpoint_only_access_does_not_become_a_through_shortcut():
    r = router([(1, 2, {}), (2, 3, {'access': 'destination'}), (3, 4, {}),
                (2, 5, {}), (5, 4, {})])
    result = engine(r).alternatives(location(2), location(4), max_snap_m=0)
    assert all(not route['endpoint_access_used'] for route in result['routes'])
    r = router([(1, 2, {}), (2, 3, {'access': 'destination'})])
    result = engine(r).alternatives(location(1), location(3), max_snap_m=0)
    assert all(route['endpoint_access_used'] and route['node_ids'] == [1, 2, 3] for route in result['routes'])


def test_costs_are_finite_nonnegative_and_shared_graph_is_unchanged():
    e = engine()
    r = e.router
    before = r.route(coordinates(r, 1), coordinates(r, 2))
    matrix = (r.csr.data.copy(), r.csr.indices.copy(), r.csr.indptr.copy())
    stress = comfort.stress_components(e.components, CyclingPreferences())
    for scale in (0, 1, 3):
        costs = e.times * (1 + scale * stress)
        assert np.all(np.isfinite(costs)) and np.all(costs >= 0)
    alternatives(e)
    assert before == r.route(coordinates(r, 1), coordinates(r, 2))
    assert all(np.array_equal(a, b) for a, b in zip(matrix, (r.csr.data, r.csr.indices, r.csr.indptr)))


def test_identical_options_zero_trip_and_frontend_conventions():
    r = router()
    e = engine(r)
    response = e.alternatives(location(1), location(3))
    assert response['default_route_kinds'] == ['fastest', 'comfort']
    assert response['optional_route_kinds'] == ['balanced']
    for route in response['routes']:
        assert len(route['same_as']) == 2
        assert 'Same route' in route['reason'] or route['kind'] == 'fastest'
        assert route['geometry'] == route['geojson_geometry']['coordinates']
        assert route['distance_m'] == pytest.approx(route['network_distance_m'] + route['connector_distance_m'])
        assert sum(s['length_m'] for s in route['segments']) == pytest.approx(route['network_distance_m'])
    zero = e.alternatives(location(1), location(1))
    assert all(route['duration_s'] == route['network_distance_m'] == 0 for route in zero['routes'])
    assert zero['candidate_searches'] == 0


def test_parallel_cost_ties_preserve_distance_ties_instead_of_inventing_alternatives():
    base = router()
    raw = nx.MultiDiGraph(crs='EPSG:4326')
    for node in (1, 2):
        point = coordinates(base, node)
        raw.add_node(node, x=point['lng'], y=point['lat'], street_count=2)
    for way in (200, 100):
        raw.add_edge(1, 2, osmid=way, highway='residential')
    raw.graph['cycling_metadata'] = json.dumps(dict(schema_version=network.SCHEMA,
        source_direction='osmnx_all_oneway', boundary_hash=network.boundary_hash(document())))
    r = CyclingRouter(network.build_graph(raw), document())
    result = engine(r).alternatives(location(1), location(2), max_snap_m=0)
    assert all(route['edges'][0]['osm_way_id'] == 100 for route in result['routes'])
    assert all(len(route['same_as']) == 2 for route in result['routes'])


def test_route_metrics_and_comparison_use_actual_partial_coverage():
    r = router([(1, 2, {})])
    e = engine(r, lambda edge: (road(edge), infrastructure(fraction=.5)))
    route = e.alternatives(location(1), location(2))['routes'][0]
    assert route['infrastructure_share'] == pytest.approx(.5)
    assert route['infrastructure_distance_m'] == pytest.approx(route['network_distance_m'] / 2)
    response = by_kind(alternatives(engine()))
    route = response['comfort']
    assert 'protected lanes or cycling paths' in route['reason'] and 'major roads' in route['reason']
    assert f"{(route['protected_dedicated_distance_m'] - response['fastest']['protected_dedicated_distance_m']) / 1000:.1f}" in route['reason']


def test_osm_dedicated_path_is_separate_from_municipal_directional_coverage():
    r = trip_graph()
    edge = next(e for e in r.edges if e.highway == 'cycleway')
    c = edge_components(edge, road(edge), infrastructure(direction='unknown'))
    assert c['municipal_fraction'] == 0
    assert c['osm_fraction'] == c['protected_dedicated_fraction'] == 1
    assert c['major'] == 0


def test_partial_municipal_evidence_overlays_osm_without_double_counting_or_losing_benefit():
    r = trip_graph(side={'highway': 'path', 'bicycle': 'yes'})
    edge = next(e for e in r.edges if e.highway == 'path')
    original = edge_components(edge, road(edge), {})
    half = edge_components(edge, road(edge), infrastructure(fraction=.5))
    assert original['infrastructure'] == pytest.approx(.25)
    assert half['infrastructure'] == pytest.approx(.125)
    assert half['infrastructure_fraction'] == 1
    assert half['municipal_fraction'] == .5


def test_bounded_search_can_keep_an_intermediate_candidate_when_strongest_is_too_long():
    origin = network.TO_METRES.transform(-80.54, 43.45)
    g = nx.MultiDiGraph(crs='EPSG:4326')
    for node, (x, y) in {1: (0, 0), 2: (100, 0), 3: (0, 10), 4: (100, 10), 5: (0, 40), 6: (100, 40)}.items():
        lng, lat = network.TO_WGS84.transform(origin[0] + x, origin[1] + y)
        g.add_node(node, x=lng, y=lat, street_count=2)
    for i, (u, v) in enumerate([(1, 2), (1, 3), (3, 4), (4, 2), (1, 5), (5, 6), (6, 2)]):
        g.add_edge(u, v, osmid=100 + i, highway='residential')
    g.graph['cycling_metadata'] = json.dumps(dict(schema_version=network.SCHEMA,
        source_direction='osmnx_all_oneway', boundary_hash=network.boundary_hash(document())))
    r = CyclingRouter(network.build_graph(g), document())
    e = engine(r, lambda edge: (road(edge, aadt=20000 if edge.osm_way == 100 else 10000 if edge.osm_way < 104 else 0), {}))
    preferences = only('traffic_avoidance', directness=50)
    result = by_kind(alternatives(e, preferences))
    assert result['fastest']['node_ids'] == [1, 2]
    assert result['comfort']['node_ids'] == [1, 3, 4, 2]
    assert result['comfort']['detour_limit_respected']


def test_compiled_component_cache_reused_and_invalidated(monkeypatch):
    e = engine()
    comfort._cached_engine.cache_clear()
    monkeypatch.setattr(comfort, 'get_cycling_router', lambda: e.router)
    signature = ['first']
    monkeypatch.setattr(comfort, '_signature', lambda: tuple(signature))
    calls = []
    def load(*args, **kwargs):
        calls.append(True)
        return e
    monkeypatch.setattr(comfort.CyclingComfortRouter, 'from_caches', load)
    assert comfort.get_cycling_comfort_router() is comfort.get_cycling_comfort_router()
    assert len(calls) == 1
    signature[0] = 'changed'
    assert comfort.get_cycling_comfort_router() is e
    assert len(calls) == 2
    comfort._cached_engine.cache_clear()


def test_bulk_loading_uses_ordered_scans_without_per_edge_queries(monkeypatch):
    r = router()
    class Cache:
        def __init__(self, *args):
            self.connection = sqlite3.connect(':memory:')
            self.connection.execute('CREATE TABLE edges(u,v,edge_key,attributes)')
            self.connection.executemany('INSERT INTO edges VALUES(?,?,?,?)',
                [(e.u, e.v, e.key, json.dumps(road(e))) for e in r.edges])
        def __enter__(self):
            return self
        def __exit__(self, *args):
            self.connection.close()
        def get(self, *args):
            pytest.fail('Dijkstra/component loading must not query each edge separately')
    monkeypatch.setattr(comfort.roads, 'CyclingRoadAttributes', Cache)
    monkeypatch.setattr(comfort.facilities, 'CyclingInfrastructureAttributes', Cache)
    e = comfort.CyclingComfortRouter.from_caches(r)
    assert e.alternatives(location(1), location(3))['routes']


def test_invalid_request_is_rejected_before_loading_caches(monkeypatch):
    def forbidden():
        pytest.fail('Invalid input should not load the graph')
    monkeypatch.setattr(comfort, 'get_cycling_comfort_router', forbidden)
    with pytest.raises(ValueError):
        comfort.calculate_cycling_alternatives((float('nan'), 1), (1, 2))
    with pytest.raises(ValidationError):
        comfort.calculate_cycling_alternatives((1, 2), (1, 2), {'route_directness': 101})


def test_comfort_runtime_import_does_not_require_pipeline_extra():
    program = '''
import importlib.abc, sys
class BlockOptional(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, *args):
        if fullname.split('.')[0] in {'osmnx', 'geopandas'}:
            raise ModuleNotFoundError(fullname)
sys.meta_path.insert(0, BlockOptional())
from safepath.cycling_comfort import CyclingComfortRouter, calculate_cycling_alternatives
assert 'osmnx' not in sys.modules and 'geopandas' not in sys.modules
'''
    completed = subprocess.run([sys.executable, '-c', program], capture_output=True, text=True)
    assert completed.returncode == 0, completed.stderr
