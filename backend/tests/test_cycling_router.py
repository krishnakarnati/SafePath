"""Distance-only cycling queries on tiny, deterministic source-derived graphs."""
import json
import subprocess
import sys
from dataclasses import replace

import networkx as nx
import pytest
from shapely.geometry import LineString, box, mapping

from pipeline import cycling_network as network
from pipeline import cycling_route as cli
from safepath import cycling_router as cycling

PLACES = {1: (-80.54, 43.45), 2: (-80.539, 43.45), 3: (-80.538, 43.45),
          4: (-80.537, 43.45), 5: (-80.54, 43.451), 6: (-80.54, 43.4511)}


def location(node):
    lng, lat = PLACES[node]
    return lat, lng


def document():
    return dict(type='FeatureCollection', features=[dict(type='Feature',
        properties=dict(municipality=city, osm_id=relation),
        geometry=mapping(box(-80.56, 43.43, -80.50, 43.49))) for city, relation in network.CITIES.items()])


def graph(edges=None):
    raw = nx.MultiDiGraph(crs='EPSG:4326')
    edges = [(1, 2, {}), (2, 3, {})] if edges is None else edges
    for i, (u, v, data) in enumerate(edges):
        for node in (u, v):
            lng, lat = PLACES[node]
            raw.add_node(node, x=lng, y=lat, street_count=2)
        raw.add_edge(u, v, osmid=100 + i, highway='residential', **data)
    raw.graph['cycling_metadata'] = json.dumps(dict(schema_version=network.SCHEMA,
        source_direction='osmnx_all_oneway', boundary_hash=network.boundary_hash(document())))
    return network.build_graph(raw)


def router(edges=None):
    return cycling.CyclingRouter(graph(edges), document())


def test_minimum_distance_uses_correct_parallel_edges_and_not_csr_sums():
    long_curve = LineString([PLACES[1], (-80.5395, 43.451), PLACES[2]])
    direct_detour = LineString([PLACES[1], (-80.539, 43.452), PLACES[3]])
    r = router([(1, 2, {'geometry': long_curve}), (1, 2, {}), (2, 3, {}), (1, 3, {'geometry': direct_detour})])
    result = r.route(location(1), location(3))
    assert result['node_ids'] == [1, 2, 3]
    assert [e['osm_way_id'] for e in result['edges']] == [101, 102]
    assert result['edge_count'] == 2
    assert result['network_distance_m'] == pytest.approx(sum(e['length_m'] for e in result['edges']))
    assert len(r.edges) == 8 and r.csr.nnz == 6
    assert result['geometry']['coordinates'] == [list(PLACES[i]) for i in (1, 2, 3)]
    assert result == r.route(location(1), location(3))


def test_equal_parallel_edges_have_a_stable_selected_identity():
    r = router([(1, 2, {}), (1, 2, {})])
    first = r.route(location(1), location(2))
    assert first['edges'][0]['osm_way_id'] == 100
    assert first == r.route(location(1), location(2))


def test_oneway_is_not_made_bidirectional():
    r = router([(1, 2, {'oneway': 'yes'})])
    assert r.route(location(1), location(2))['node_ids'] == [1, 2]
    with pytest.raises(cycling.NoDirectedCyclingRoute):
        r.route(location(2), location(1))


def test_bicycle_contraflow_from_step3a_is_traversed_in_reverse():
    r = router([(1, 2, {'oneway': 'yes', 'oneway:bicycle': 'no'})])
    result = r.route(location(2), location(1))
    assert result['node_ids'] == [2, 1]
    assert result['edges'][0]['cycling_edge_id'].endswith(':-1')
    assert result['geometry']['coordinates'] == [list(PLACES[2]), list(PLACES[1])]


def test_short_prohibited_link_never_becomes_a_shortcut():
    r = router([(1, 2, {}), (2, 3, {}), (1, 3, {'bicycle': 'no'})])
    assert r.route(location(1), location(3))['node_ids'] == [1, 2, 3]


def test_curves_and_intermediate_vertices_are_preserved():
    coords = [PLACES[1], (-80.5398, 43.4501), (-80.5395, 43.4503), PLACES[2]]
    r = router([(1, 2, {'geometry': LineString(coords)})])
    forward = r.route(location(1), location(2))
    backward = r.route(location(2), location(1))
    assert forward['geometry']['coordinates'] == [list(c) for c in coords]
    assert backward['geometry']['coordinates'] == [list(c) for c in coords[::-1]]
    assert forward['network_distance_m'] == pytest.approx(network.line_length(LineString(coords)))


def test_geometry_helper_reverses_actual_shape_and_rejects_missing_or_wrong_endpoints():
    coords = [PLACES[1], (-80.5395, 43.4503), PLACES[2]]
    assert cycling.oriented_geometry(LineString(coords[::-1]), PLACES[1], PLACES[2]) == coords
    for value in (None, LineString([PLACES[4], PLACES[5]])):
        with pytest.raises(cycling.CyclingCacheInvalid):
            cycling.oriented_geometry(value, PLACES[1], PLACES[2])


def test_discontinuity_is_not_filled_with_a_fictional_connector():
    r = router()
    index = r.edge_for_pair[r.node_index[2], r.node_index[3]]
    edge = r.edges[index]
    shifted = LineString([(-80.539 + 1e-9, 43.45), PLACES[3]])
    edges = list(r.edges)
    edges[index] = replace(edge, geometry=shifted)
    r.edges = tuple(edges)
    with pytest.raises(cycling.CyclingCacheInvalid, match='discontinuous'):
        r.route(location(1), location(3))


def test_identical_request_has_no_trip_and_valid_point_geometry():
    r = router()
    off_node = (43.45001, -80.54)
    route = r.route(off_node, off_node)
    assert route['network_distance_m'] == route['connector_distance_m'] == route['distance_m'] == 0
    assert route['snapped_origin']['distance_m'] > 0
    assert route['geometry'] == dict(type='Point', coordinates=list(PLACES[1]))
    assert route['node_ids'] == [1] and not route['edges']


def test_different_points_on_same_node_include_both_connector_distances():
    r = router()
    route = r.route((43.45001, -80.54), (43.45002, -80.54))
    assert route['same_snapped_location']
    assert route['network_distance_m'] == 0
    assert route['distance_m'] == route['snapped_origin']['distance_m'] + route['snapped_destination']['distance_m']


def test_connectors_are_reported_but_never_drawn_as_cycling_links():
    r = router()
    route = r.route((43.45001, -80.54), (43.45002, -80.538))
    assert route['distance_m'] > route['network_distance_m'] > 0
    assert route['connector_distance_m'] > 0
    assert route['geometry']['coordinates'][0] == list(PLACES[1])
    assert route['geometry']['coordinates'][-1] == list(PLACES[3])
    assert route['snapped_origin']['connector_access_verified'] is False


def test_disconnected_paths_still_fail_when_no_reachable_candidate_pair_exists():
    r = router([(1, 2, {}), (3, 4, {})])
    with pytest.raises(cycling.DisconnectedCyclingNetwork, match='No candidate pair'):
        r.route(location(1), location(4))


def test_nearby_snap_candidates_expose_parallel_component_ambiguity():
    g = graph([(1, 2, {}), (3, 4, {})])
    g.nodes[3].update(x=-80.54, y=43.45001)
    # Rebuild geometry/length so the close parallel component is a valid source-derived edge.
    for u, v, data in g.edges(data=True):
        if 3 in (u, v):
            geometry = LineString([(g.nodes[n]['x'], g.nodes[n]['y']) for n in (u, v)])
            data.update(geometry=geometry, length=network.line_length(geometry))
    r = cycling.CyclingRouter(g, document())
    _, snap = r.snap(location(1), endpoint='Origin', max_snap_m=150)
    assert snap['node_id'] == 1
    assert len({c['weak_component'] for c in snap['nearby_node_candidates']}) == 2


@pytest.mark.parametrize('value', [None, (), (43,), (43, -80, 2), (91, -80), (43, -181),
    (float('nan'), -80), (43, float('inf')), (True, -80), ('43.45', '-80.54'), {'lat': 43}, {'x': -80, 'y': 43}])
def test_invalid_coordinates_rejected_before_loading(value, monkeypatch):
    def forbidden():
        raise AssertionError('Malformed input must not load the graph')
    monkeypatch.setattr(cycling, 'get_cycling_router', forbidden)
    with pytest.raises(cycling.InvalidCoordinates):
        cycling.calculate_cycling_route(value, location(1))


def test_latitude_longitude_dict_convention_and_swapped_coordinates():
    r = router()
    route = r.route({'lat': 43.45, 'lng': -80.54}, {'lat': 43.45, 'lng': -80.539})
    assert route['node_ids'] == [1, 2]
    with pytest.raises(cycling.OutsideCyclingArea, match='Origin'):
        r.route((-80.54, 43.45), location(2))
    with pytest.raises(cycling.OutsideCyclingArea, match='Destination'):
        r.route(location(1), (44, -81))


def test_snap_limit_and_invalid_configuration():
    r = router()
    with pytest.raises(cycling.SnapTooFar, match='Origin'):
        r.route((43.46, -80.54), location(2), max_snap_m=5)
    for limit in (-1, True, float('nan'), float('inf')):
        with pytest.raises(cycling.InvalidCoordinates):
            r.route(location(1), location(2), max_snap_m=limit)
    assert r.route(location(1), location(2), max_snap_m=0)['network_distance_m'] > 0


@pytest.mark.parametrize('kind', ['negative', 'zero', 'nan', 'infinite', 'missing_length', 'missing_geometry', 'access', 'schema'])
def test_bad_graph_data_is_not_routed(kind):
    g = graph()
    data = g[1][2][0]
    if kind == 'missing_length':
        del data['length']
    elif kind == 'missing_geometry':
        del data['geometry']
    elif kind == 'access':
        data['osm_tags']['bicycle'] = 'no'
    elif kind == 'schema':
        metadata = json.loads(g.graph['cycling_metadata'])
        metadata['schema_version'] = 999
        g.graph['cycling_metadata'] = json.dumps(metadata)
    else:
        data['length'] = {'negative': -1, 'zero': 0, 'nan': float('nan'), 'infinite': float('inf')}[kind]
    with pytest.raises(cycling.CyclingCacheInvalid):
        cycling.CyclingRouter(g, document())


def test_missing_and_corrupt_cache_errors_are_distinct(tmp_path):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    with pytest.raises(cycling.CyclingDataUnavailable, match='build --rebuild'):
        cycling.CyclingRouter.from_cache(path, boundary)
    path.write_text('not xml')
    boundary.write_text(json.dumps(document()))
    with pytest.raises(cycling.CyclingCacheInvalid, match='Cannot load'):
        cycling.CyclingRouter.from_cache(path, boundary)


def test_real_graphml_loading_preserves_response_and_cache_provenance(tmp_path):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    original = graph()
    network.save_graph(original, path)
    boundary.write_text(json.dumps(document()))
    r = cycling.CyclingRouter.from_cache(path, boundary)
    assert r.validation == network.audit(original, document())
    assert r.validation == network.audit(network.load_graph(path), document())
    result = r.route(location(1), location(3))
    assert result['node_ids'] == [1, 2, 3]
    assert result['graph']['cache']['path'] == str(path.resolve())
    assert result['graph']['provenance']['graph_kind'] == 'cycling_riding'
    assert json.loads(json.dumps(result)) == result


@pytest.mark.parametrize('damage', ['undirected', 'duplicate_edge', 'duplicate_node', 'unknown_element', 'dangling_node', 'default'])
def test_streaming_reader_rejects_incompatible_or_lossy_graphml(tmp_path, damage):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    text = path.read_text(encoding='utf-8')
    if damage == 'undirected':
        text = text.replace('edgedefault="directed"', 'edgedefault="undirected"')
    elif damage == 'duplicate_edge':
        start, end = text.index('<edge '), text.index('</edge>') + len('</edge>')
        text = text[:end] + text[start:end] + text[end:]
    elif damage == 'duplicate_node':
        start, end = text.index('<node '), text.index('</node>') + len('</node>')
        text = text[:end] + text[start:end] + text[end:]
    elif damage == 'unknown_element':
        text = text.replace('</graph>', '<hyperedge id="x"/></graph>')
    elif damage == 'dangling_node':
        text = text.replace('target="2"', 'target="999"', 1)
    else:
        text = text.replace('attr.type="string" />', 'attr.type="string"><default>x</default></key>', 1)
    path.write_text(text, encoding='utf-8')
    with pytest.raises(cycling.CyclingCacheInvalid):
        cycling.CyclingRouter.from_cache(path, boundary)


def test_graph_cache_reuse_and_file_replacement_invalidation(tmp_path, monkeypatch):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    path.write_text('first')
    boundary.write_text('cities')
    calls = []
    def fake_load(cls, *args):
        calls.append(args)
        return object()
    monkeypatch.setattr(cycling.CyclingRouter, 'from_cache', classmethod(fake_load))
    cycling._cached_router.cache_clear()
    try:
        first = cycling.get_cycling_router(path, boundary)
        assert cycling.get_cycling_router(path, boundary) is first
        path.write_text('a replacement of different size')
        assert cycling.get_cycling_router(path, boundary) is not first
        assert len(calls) == 2
    finally:
        cycling._cached_router.cache_clear()


def test_selected_edge_permission_is_checked_again_before_returning():
    r = router()
    r.edges[0].osm_tags['bicycle'] = 'no'
    with pytest.raises(cycling.CyclingCacheInvalid, match='permission changed'):
        r.route(location(1), location(3))


def test_cli_returns_complete_json_without_an_api_or_database(monkeypatch, capsys):
    r = router()
    monkeypatch.setattr(cli, 'calculate_cycling_route', lambda origin, destination, **kwargs: r.route(origin, destination))
    monkeypatch.setattr('sys.argv', ['cycling_route', '--origin', '43.45', '-80.54', '--destination', '43.45', '-80.538'])
    cli.main()
    assert json.loads(capsys.readouterr().out)['node_ids'] == [1, 2, 3]


def test_invalid_snap_limit_is_checked_before_loading(monkeypatch):
    def forbidden():
        raise AssertionError('Invalid configuration must not load a graph')
    monkeypatch.setattr(cycling, 'get_cycling_router', forbidden)
    with pytest.raises(cycling.InvalidCoordinates):
        cycling.calculate_cycling_route(location(1), location(2), max_snap_m=float('nan'))


def test_distance_matches_independent_networkx_multigraph_reference():
    curve = LineString([PLACES[1], (-80.5395, 43.451), PLACES[2]])
    g = graph([(1, 2, {'geometry': curve}), (1, 2, {}), (2, 3, {'oneway': 'yes'}),
               (3, 4, {}), (4, 5, {}), (5, 1, {})])
    r = cycling.CyclingRouter(g, document())
    for u in g:
        expected = nx.single_source_dijkstra_path_length(g, u, weight='length')
        for v, distance in expected.items():
            result = r.route(location(u), location(v))
            assert result['network_distance_m'] == pytest.approx(distance)


def test_validation_driver_computes_failures_and_successes_without_loading_another_graph(tmp_path, monkeypatch):
    r = router([(1, 2, {'oneway': 'yes'})])
    locations = tmp_path / 'locations.json'
    locations.write_text(json.dumps(dict(locations={str(n): dict(zip(('lat', 'lng'), location(n), strict=True)) for n in (1, 2)})))
    monkeypatch.setattr(cli, 'TRIPS', [('forward', '1', '2'), ('backward', '2', '1')])
    def forbidden():
        raise AssertionError('The validation driver must reuse the supplied router')
    monkeypatch.setattr(cli, 'get_cycling_router', forbidden)
    report = cli.validate_kwc(r, locations, tmp_path / 'results.json', cache_reused=True)
    assert report['results'][0]['success']
    assert report['results'][0]['network_distance_m'] > 0
    assert not report['results'][1]['success']
    assert report['results'][1]['error_code'] == 'no_directed_cycling_route'
    assert (tmp_path / 'route_forward.geojson').exists()


def test_replacement_during_loading_does_not_publish_a_stale_router(tmp_path, monkeypatch):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    path.write_text('placeholder')
    boundary.write_text(json.dumps(document()))
    def replaced(_path):
        path.write_text('different file size after load')
        return graph()
    monkeypatch.setattr(cycling, 'load_graph', replaced)
    with pytest.raises(cycling.CyclingCacheInvalid, match='changed while loading'):
        cycling.CyclingRouter.from_cache(path, boundary)


def test_runtime_import_and_cached_route_work_without_pipeline_extra(tmp_path):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    program = '''
import importlib.abc, sys
class NoPipelineExtra(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, *args):
        if fullname.split('.')[0] in {'osmnx', 'geopandas'}:
            raise ModuleNotFoundError('Optional pipeline package unavailable: ' + fullname)
sys.meta_path.insert(0, NoPipelineExtra())
from safepath.cycling_router import CyclingRouter
router = CyclingRouter.from_cache(sys.argv[1], sys.argv[2])
assert router.route((43.45, -80.54), (43.45, -80.538))['node_ids'] == [1, 2, 3]
assert 'osmnx' not in sys.modules and 'geopandas' not in sys.modules
print('Runtime without pipeline extra: PASS')
'''
    result = subprocess.run([sys.executable, '-c', program, str(path), str(boundary)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_old_cache_requires_rebuild_to_restore_endpoint_access_streets():
    g = graph()
    manifest = json.loads(g.graph['cycling_metadata'])
    del manifest['access_policy_version']
    g.graph['cycling_metadata'] = json.dumps(manifest)
    with pytest.raises(cycling.CyclingCacheInvalid, match='build --rebuild'):
        cycling.CyclingRouter(g, document())


def test_fragment_origin_uses_nearby_reachable_node_within_radius():
    r = router([(1, 2, {}), (2, 3, {}), (3, 4, {}), (5, 6, {})])
    result = r.route(location(5), location(4))
    assert result['node_ids'] == [1, 2, 3, 4]
    assert result['snapping_fallback_used']
    assert result['snapped_origin']['nearest_node_id'] == 5
    assert 0 < result['snapped_origin']['distance_m'] <= 150
    assert result['geometry']['coordinates'][0] == list(PLACES[1])
    assert result['distance_m'] > result['network_distance_m']
    assert result == r.route(location(5), location(4))
    with pytest.raises(cycling.DisconnectedCyclingNetwork):
        r.route(location(5), location(4), max_snap_m=5)


def test_oneway_origin_fallback_uses_reachable_candidate_without_reversing_edges():
    g = graph([(1, 2, {'oneway': 'yes'}), (1, 3, {'oneway': 'yes'}), (3, 4, {})])
    r = cycling.CyclingRouter(g, document())
    result = r.route(location(2), location(4))
    assert result['snapped_origin']['fallback_used']
    assert result['node_ids'][0] in (1, 3) and result['node_ids'][-1] == 4
    assert all(g.has_edge(edge['u'], edge['v'], edge['key']) for edge in result['edges'])
    assert all((edge['u'], edge['v']) != (2, 1) for edge in result['edges'])
    with pytest.raises(cycling.NoDirectedCyclingRoute):
        r.route(location(2), location(4), max_snap_m=0)


def test_oneway_destination_fallback_can_choose_a_reachable_arrival_node():
    r = router([(1, 2, {}), (3, 2, {'oneway': 'yes'})])
    result = r.route(location(1), location(3))
    assert result['node_ids'] == [1, 2]
    assert result['snapped_destination']['fallback_used']
    assert result['snapped_destination']['nearest_node_id'] == 3
    with pytest.raises(cycling.NoDirectedCyclingRoute):
        r.route(location(1), location(3), max_snap_m=0)


@pytest.mark.parametrize('access', ['destination', 'customers', 'delivery'])
def test_endpoint_restricted_roads_allow_arrival_and_departure(access):
    r = router([(1, 2, {}), (2, 3, {'access': access})])
    arrive = r.route(location(1), location(3), max_snap_m=0)
    depart = r.route(location(3), location(1), max_snap_m=0)
    assert arrive['node_ids'] == [1, 2, 3]
    assert [e['access_scope'] for e in arrive['edges']] == ['through', 'endpoint']
    assert depart['node_ids'] == [3, 2, 1]
    assert [e['access_scope'] for e in depart['edges']] == ['endpoint', 'through']
    assert arrive['endpoint_access_used'] and depart['endpoint_access_used']
    assert arrive['network_distance_m'] == pytest.approx(depart['network_distance_m'])


def test_restricted_street_is_not_a_through_shortcut_between_public_endpoints():
    r = router([(1, 2, {}), (2, 3, {'access': 'destination'}), (3, 4, {}), (1, 5, {}), (5, 4, {})])
    result = r.route(location(1), location(4), max_snap_m=0)
    assert result['node_ids'] == [1, 5, 4]
    assert not result['endpoint_access_used']
    assert all(edge['access_scope'] == 'through' for edge in result['edges'])


def test_restricted_prefix_cannot_be_reentered_after_public_travel_or_left_in_suffix():
    r = router([(1, 2, {'access': 'customers'}), (1, 6, {'access': 'customers'}),
                (6, 3, {'access': 'customers'}), (3, 4, {'access': 'customers'}),
                (2, 3, {}), (4, 5, {})])
    assert r.route(location(1), location(5), max_snap_m=0)['node_ids'] == [1, 6, 3, 4, 5]
    assert r.route(location(5), location(1), max_snap_m=0)['node_ids'] == [5, 4, 3, 6, 1]


def test_two_endpoints_within_one_restricted_area_and_identical_restricted_point():
    r = router([(1, 2, {'access': 'destination'}), (2, 3, {'access': 'destination'})])
    assert r.csr.nnz == 0
    result = r.route(location(1), location(3), max_snap_m=0)
    assert result['node_ids'] == [1, 2, 3] and result['endpoint_access_used']
    point = r.route(location(2), location(2), max_snap_m=0)
    assert point['geometry'] == dict(type='Point', coordinates=list(PLACES[2]))


def test_endpoint_restricted_oneway_is_not_reversed():
    r = router([(1, 2, {}), (2, 3, {'access': 'delivery', 'oneway': 'yes'})])
    assert r.route(location(1), location(3), max_snap_m=0)['node_ids'] == [1, 2, 3]
    with pytest.raises(cycling.NoDirectedCyclingRoute):
        r.route(location(3), location(1), max_snap_m=0)


def test_endpoint_grants_do_not_leak_into_later_through_routes():
    r = router([(1, 2, {}), (2, 3, {'access': 'customers'}), (3, 4, {}), (1, 5, {}), (5, 4, {}),
                (3, 6, {'access': 'customers'})])
    before = r.route(location(1), location(4), max_snap_m=0)
    weights = r.csr.data.copy()
    assert r.route(location(1), location(6), max_snap_m=0)['endpoint_access_used']
    assert r.route(location(1), location(4), max_snap_m=0) == before
    assert (r.csr.data == weights).all()


def test_parallel_edges_are_minimized_separately_for_through_and_endpoint_scope():
    curve = LineString([PLACES[2], (-80.5385, 43.451), PLACES[3]])
    r = router([(1, 2, {}), (2, 3, {'access': 'customers'}), (2, 3, {'geometry': curve}), (3, 4, {}),
                (3, 6, {'access': 'customers'})])
    through = r.route(location(1), location(4), max_snap_m=0)
    assert through['edges'][1]['osm_way_id'] == 102
    assert through['edges'][1]['access_scope'] == 'through'
    junction = r.route(location(1), location(3), max_snap_m=0)
    assert junction['edges'][-1]['osm_way_id'] == 102
    assert not junction['endpoint_access_used']
    arrive = r.route(location(1), location(6), max_snap_m=0)
    assert arrive['edges'][1]['osm_way_id'] == 101
    assert arrive['edges'][1]['access_scope'] == 'endpoint'


@pytest.mark.parametrize('access', ['destination', 'customers', 'delivery'])
@pytest.mark.parametrize(('origin', 'destination', 'expected'), [
    (2, 4, [2, 1, 5, 4]), (4, 2, [4, 5, 1, 2]),
    (2, 3, [2, 1, 5, 4, 3]), (3, 2, [3, 4, 5, 1, 2]),
])
def test_public_restricted_junctions_do_not_grant_endpoint_access(access, origin, destination, expected):
    r = router([(1, 2, {}), (2, 3, {'access': access}), (3, 4, {}), (1, 5, {}), (5, 4, {})])
    route = r.route(location(origin), location(destination), max_snap_m=0)
    assert route['node_ids'] == expected
    assert not route['endpoint_access_used']
    assert all(edge['access_scope'] == 'through' for edge in route['edges'])


@pytest.mark.parametrize('outgoing', [False, True])
def test_oneway_public_incidence_still_blocks_junction_access(outgoing):
    public = (2, 1, {'oneway': 'yes'}) if outgoing else (1, 2, {'oneway': 'yes'})
    r = router([public, (2, 3, {'access': 'destination'}), (3, 4, {})])
    origin, destination = (4, 2) if outgoing else (2, 4)
    with pytest.raises(cycling.DisconnectedCyclingNetwork):
        r.route(location(origin), location(destination), max_snap_m=0)


def test_endpoint_queries_reuse_cached_numpy_arcs_without_converting_base_matrix(monkeypatch):
    r = router([(1, 2, {}), (2, 3, {'access': 'customers'})])
    arrays = r.base_arcs
    copies = [array.copy() for array in arrays]
    def forbidden(*args, **kwargs):
        raise AssertionError('Endpoint queries must not reconvert the full through matrix')
    monkeypatch.setattr(r.csr, 'tocoo', forbidden)
    assert r.route(location(1), location(3), max_snap_m=0)['node_ids'] == [1, 2, 3]
    assert r.route(location(3), location(1), max_snap_m=0)['node_ids'] == [3, 2, 1]
    assert r.base_arcs is arrays
    assert all((original == before).all() and not original.flags.writeable
               for original, before in zip(arrays, copies, strict=True))


def test_public_fallback_candidate_uses_through_state_even_with_an_interior_anchor():
    # Node 6 is restricted-only but cannot depart along its one-way access road.
    # The request falls back to public node 2, which cannot then use 2--3 as a shortcut.
    r = router([(1, 2, {}), (2, 3, {'access': 'customers'}), (3, 4, {}),
                (1, 5, {}), (5, 4, {}), (2, 6, {'access': 'customers', 'oneway': 'yes'})])
    _, _, search, source, _ = r._select_snaps([(r.node_index[6], 0), (r.node_index[2], 1)],
                                            [(r.node_index[4], 0)])
    assert source == r.node_index[2]
    distances = cycling.csgraph.dijkstra(search.csr, directed=True, indices=source)
    expected = r.route(location(2), location(4), max_snap_m=0)
    assert distances[r.node_index[4]] == pytest.approx(expected['network_distance_m'])
    assert not expected['endpoint_access_used']


def test_fragment_destination_uses_reachable_alternative_and_obeys_radius():
    r = router([(1, 2, {}), (2, 3, {}), (5, 6, {})])
    route = r.route(location(3), location(5))
    assert route['node_ids'] == [3, 2, 1]
    assert route['snapped_destination']['nearest_node_id'] == 5
    assert route['snapped_destination']['fallback_used']
    with pytest.raises(cycling.DisconnectedCyclingNetwork):
        r.route(location(3), location(5), max_snap_m=5)


def test_fallback_considers_network_distance_within_small_extra_snap_budget():
    detour = LineString([PLACES[1], (-80.55, 43.46), PLACES[2]])
    r = router([(1, 2, {'geometry': detour}), (2, 4, {}), (5, 4, {}), (6, 3, {})])
    starts = [(r.node_index[6], 0), (r.node_index[1], 10), (r.node_index[5], 12)]
    end = [(r.node_index[4], 0)]
    selected, *_ = r._select_snaps(starts, end)
    assert selected == starts[2]  # Two extra unverified metres avoid a long mapped detour.
    starts[2] = (r.node_index[5], 36)
    selected, *_ = r._select_snaps(starts, end)
    assert selected == starts[1]  # Do not trade arbitrarily distant snaps for short routes.


@pytest.mark.parametrize('bad_endpoint', ['Destination', 'Origin'])
def test_fallback_preserves_the_other_nearest_endpoint_and_reuses_search(bad_endpoint, monkeypatch):
    detour = LineString([PLACES[1], (-80.55, 43.46), PLACES[2]])
    r = router([(1, 2, {'geometry': detour}), (2, 4, {}), (5, 4, {}), (6, 3, {})])
    good = [(r.node_index[1], 3), (r.node_index[5], 23)]
    bad = [(r.node_index[6], 0), (r.node_index[4], 10)]
    # The alternative at 23 m gives a much shorter network route, but only the
    # other endpoint is disconnected. Keep the good 3 m snap in both directions.
    monkeypatch.setattr(r, '_snap_candidates', lambda value, *, endpoint, max_snap_m:
                        bad if endpoint == bad_endpoint else good)
    original = cycling.csgraph.dijkstra
    calls = []
    def counted(*args, **kwargs):
        calls.append(kwargs)
        return original(*args, **kwargs)
    monkeypatch.setattr(cycling.csgraph, 'dijkstra', counted)
    origin, destination = (1, 6) if bad_endpoint == 'Destination' else (6, 1)
    result = r.route(location(origin), location(destination))
    unchanged = result['snapped_origin' if bad_endpoint == 'Destination' else 'snapped_destination']
    changed = result['snapped_destination' if bad_endpoint == 'Destination' else 'snapped_origin']
    assert unchanged['node_id'] == 1 and unchanged['distance_m'] == 3 and not unchanged['fallback_used']
    assert changed['node_id'] == 4 and changed['fallback_used']
    assert result['node_ids'] == ([1, 2, 4] if bad_endpoint == 'Destination' else [4, 2, 1])
    assert len(calls) == 1 and calls[0]['return_predecessors']
    assert r.route(location(origin), location(destination)) == result
    assert len(calls) == 2  # Search results are request-local, not retained globally.


def test_runtime_derivative_reuses_audit_and_preserves_exact_routes(tmp_path, monkeypatch):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    curve = LineString([PLACES[1], (-80.5395, 43.451), PLACES[2]])
    network.save_graph(graph([(1, 2, {'geometry': curve}), (1, 2, {}), (2, 3, {'access': 'customers'})]), path)
    boundary.write_text(json.dumps(document()))
    first = cycling.CyclingRouter.from_cache(path, boundary)
    assert not first.statistics['runtime_cache_hit']
    def forbidden(*args):
        raise AssertionError('Normal startup must reuse the prior audit, not parse GraphML or re-audit')
    monkeypatch.setattr(cycling, 'load_graph', forbidden)
    monkeypatch.setattr(network, 'audit', forbidden)
    second = cycling.CyclingRouter.from_cache(path, boundary)
    assert second.statistics['runtime_cache_hit']
    assert first.validation == second.validation
    assert len(second.edges) == len(first.edges) == 6
    assert first.route(location(1), location(3), max_snap_m=0) == second.route(location(1), location(3), max_snap_m=0)


@pytest.mark.parametrize('damage', ['payload', 'manifest', 'graph', 'boundaries'])
def test_runtime_derivative_never_masks_corruption_or_source_changes(tmp_path, damage):
    from safepath.cycling_runtime import paths
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    cycling.CyclingRouter.from_cache(path, boundary)
    payload, manifest = paths(path)
    {'payload': payload, 'manifest': manifest, 'graph': path, 'boundaries': boundary}[damage].write_text('corrupt')
    if damage in ('payload', 'manifest'):
        r = cycling.CyclingRouter.from_cache(path, boundary)
        assert not r.statistics['runtime_cache_hit']
        assert r.route(location(1), location(3))['node_ids'] == [1, 2, 3]
    else:
        with pytest.raises(cycling.CyclingCacheInvalid):
            cycling.CyclingRouter.from_cache(path, boundary)


def test_full_audit_is_explicit_and_read_only_cache_directory_can_still_route(tmp_path, monkeypatch):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    cycling.CyclingRouter.from_cache(path, boundary)
    audit = network.audit
    calls = []
    def checked(*args):
        calls.append(True)
        return audit(*args)
    def unwritable(*args):
        raise PermissionError('Read-only test directory')
    monkeypatch.setattr(network, 'audit', checked)
    monkeypatch.setattr(cycling, 'write_runtime', unwritable)
    r = cycling.CyclingRouter.from_cache(path, boundary, full_audit=True)
    assert calls == [True]
    assert r.statistics['runtime_cache_write_warning']
    assert r.route(location(1), location(3))['node_ids'] == [1, 2, 3]


def test_validation_checks_exported_geometry_and_distances():
    r = router()
    route = r.route(location(1), location(3))
    cli.verify_route(r, route)
    route['network_distance_m'] += 10
    with pytest.raises(ValueError, match='network distance'):
        cli.verify_route(r, route)


def test_runtime_source_checksum_detects_same_size_same_mtime_edit(tmp_path):
    import os
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    cycling.CyclingRouter.from_cache(path, boundary)
    before = path.stat()
    content = path.read_bytes()
    path.write_bytes(b'not xml' + b' ' * (len(content) - 7))
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    with pytest.raises(cycling.CyclingCacheInvalid):
        cycling.CyclingRouter.from_cache(path, boundary)


def test_runtime_cache_invalidates_after_validation_code_changes(tmp_path, monkeypatch):
    path, boundary = tmp_path / 'graph.graphml', tmp_path / 'cities.json'
    network.save_graph(graph(), path)
    boundary.write_text(json.dumps(document()))
    cycling.CyclingRouter.from_cache(path, boundary)
    fingerprint = cycling.fingerprint
    def changed(*args):
        return dict(fingerprint(*args), code=['new validation logic'])
    monkeypatch.setattr(cycling, 'fingerprint', changed)
    r = cycling.CyclingRouter.from_cache(path, boundary)
    assert not r.statistics['runtime_cache_hit']
    assert r.route(location(1), location(3))['node_ids'] == [1, 2, 3]
