"""Offline synthetic OSM graphs: no downloader, database or route search required."""
import json

import networkx as nx
import osmnx as ox
import pytest
from shapely.geometry import LineString, box, mapping

from pipeline import cycling_network as cycling
from pipeline.cycling_access import decide


def boundaries():
    # Touching city fixtures, retaining the exact relation identities for validation.
    return dict(type='FeatureCollection', features=[dict(type='Feature',
        properties=dict(municipality=city, osm_id=relation),
        geometry=mapping(box(-80.55 + i * .02, 43.44, -80.53 + i * .02, 43.47)))
        for i, (city, relation) in enumerate(cycling.CITIES.items())])


def source(edges=None):
    graph = nx.MultiDiGraph(crs='EPSG:4326')
    graph.add_node(1, x=-80.54, y=43.45, street_count=1)
    graph.add_node(2, x=-80.53, y=43.45, street_count=2)
    graph.add_node(3, x=-80.52, y=43.45, street_count=1)
    graph.add_node(4, x=-80.49, y=43.46, street_count=0)
    for u, v, tags in edges or [(1, 2, {}), (2, 3, {})]:
        graph.add_edge(u, v, osmid=100, highway='residential', **tags)
    graph.graph['cycling_metadata'] = json.dumps(dict(schema_version=cycling.SCHEMA,
        source_direction='osmnx_all_oneway', boundary_hash=cycling.boundary_hash(boundaries())))
    return graph


@pytest.mark.parametrize(('tags', 'expected'), [
    ({'highway': 'residential'}, (1, -1)),
    ({'highway': 'residential', 'oneway': 'yes'}, (1,)),
    ({'highway': 'residential', 'oneway': '-1'}, (-1,)),
    ({'highway': 'residential', 'oneway': 'yes', 'oneway:bicycle': 'no'}, (1, -1)),
    ({'highway': 'residential', 'oneway': '-1', 'oneway:bicycle': 'yes'}, (1,)),
    ({'highway': 'residential', 'junction': 'roundabout'}, (1,)),
    ({'highway': 'residential', 'oneway': 'yes', 'cycleway': 'opposite_lane'}, (1, -1)),
    ({'highway': 'residential', 'oneway': 'yes', 'cycleway:left': 'track', 'cycleway:left:oneway': '-1'}, (1, -1)),
    ({'highway': 'residential', 'oneway': 'yes', 'oneway:bicycle': 'yes', 'cycleway': 'opposite_lane'}, (1,)),
    ({'highway': 'residential', 'bicycle:forward': 'no'}, (-1,)),
    ({'highway': 'cycleway'}, (1, -1)),
    ({'highway': 'footway', 'bicycle': 'designated'}, (1, -1)),
    ({'highway': 'path', 'bicycle': 'yes'}, (1, -1)),
    ({'highway': 'track', 'vehicle': 'yes'}, (1, -1)),
    ({'highway': 'footway'}, ()),
    ({'highway': 'path', 'access': 'yes'}, ()),
    ({'highway': 'track'}, ()),
    ({'highway': 'motorway', 'bicycle': 'yes'}, ()),
    ({'highway': 'construction'}, ()),
    ({'highway': 'steps', 'bicycle': 'yes'}, ()),
    ({'highway': 'residential', 'bicycle': 'no'}, ()),
    ({'highway': 'residential', 'bicycle': 'dismount'}, ()),
    ({'highway': 'residential', 'access': 'private'}, ()),
    ({'highway': 'residential', 'vehicle': 'no'}, ()),
    ({'highway': 'residential', 'vehicle': 'no', 'bicycle': 'yes'}, (1, -1)),
    ({'highway': 'residential', 'access': 'private', 'bicycle': 'yes'}, (1, -1)),
    ({'highway': 'residential', 'motor_vehicle': 'no'}, (1, -1)),
    ({'highway': 'residential', 'bicycle': 'destination'}, ()),
    ({'highway': 'residential', 'oneway': 'reversible'}, ()),
    ({'highway': 'residential', 'bicycle': 'unknown'}, ()),
    ({'highway': 'residential', 'bicycle:conditional': 'no @ (sunset-sunrise)'}, ()),
    ({'highway': 'residential', 'oneway:bicycle': 'no', 'bicycle:oneway': 'yes'}, ()),
    ({'highway': 'residential', 'bicycle:lanes': 'yes|no'}, ()),
])
def test_riding_access_and_direction_policy(tags, expected):
    assert decide(tags).directions == expected


def test_barriers_and_unknown_permissions_are_explicit():
    assert not decide({'highway': 'cycleway'}, {'bicycle': 'no'}).directions
    assert not decide({'highway': 'cycleway'}, {'barrier': 'wall'}).directions
    assert not decide({'highway': 'cycleway'}, {'access:conditional': 'no @ (night)'}).directions
    assert 'barrier_without_bicycle_permission' in decide({'highway': 'cycleway'}, {'barrier': 'gate'}).ambiguities
    assert 'ambiguous_no_bicycle_permission' in decide({'highway': 'path'}).ambiguities
    assert 'unresolved_cycle_lane_direction' in decide({'highway': 'residential', 'cycleway:oneway': '-1'}).ambiguities


def test_original_way_order_and_bicycle_specific_reverse():
    # OSMnx has already reversed the general motor-traffic -1 way, even all_oneway=True.
    raw = source([(2, 1, {'oneway': '-1', 'oneway:bicycle': 'yes'})])
    graph = cycling.build_graph(raw)
    assert set(graph.edges()) == {(1, 2)}
    edge = graph[1][2][0]
    assert edge['osm_tags']['oneway'] == '-1'
    assert edge['oneway'] and not edge['reversed']
    assert tuple(edge['geometry'].coords[0]) == (-80.54, 43.45)
    cycling.audit(graph)


def test_parallel_ways_repeated_segments_metadata_and_disconnected_components():
    raw = source()
    raw.add_edge(1, 2, osmid=200, highway='cycleway', bicycle='designated', surface='asphalt')
    raw.add_edge(1, 2, osmid=100, highway='residential')
    raw.add_node(5, x=-80.49, y=43.461)
    raw.add_edge(4, 5, osmid=300, highway='cycleway')
    graph = cycling.build_graph(raw)
    report = cycling.audit(graph, boundaries())
    assert graph.number_of_edges(1, 2) == 3
    assert report['nodes'] == 5 and report['directed_edges'] == 10
    assert report['physical_segments'] == 5 and report['unique_osm_ways'] == 3
    assert report['weak_components'] == report['strong_components'] == 2
    assert report['largest_weak_nodes'] == report['largest_strong_nodes'] == 3
    assert report['isolated_nodes'] == 0
    assert report['directed_length_km'] == pytest.approx(2 * report['physical_length_km'])
    assert report['missing_attributes']['bicycle'] == 8
    assert report['municipal_nodes']['waterloo'] > 0
    assert report['municipal_nodes']['kitchener'] > 0
    assert report['municipal_nodes']['cambridge'] > 0


def test_excluded_links_retained_as_diagnostics_not_fabricated_connections():
    raw = source([(1, 2, {}), (2, 3, {'bicycle': 'no'})])
    graph = cycling.build_graph(raw)
    assert 3 not in graph and 4 not in graph
    manifest = cycling.metadata(graph)
    assert manifest['excluded_source_segments'] == {'bicycle=no': 1}
    assert manifest['excluded_sample_osm_ways']['bicycle=no'] == [100]
    assert manifest['excluded_noncycling_nodes'] == 2


def test_cache_round_trip_preserves_all_content_and_same_validation(tmp_path):
    raw = source([(1, 2, {'oneway': 'yes', 'oneway:bicycle': 'no', 'cycleway': 'opposite_lane'})])
    graph = cycling.build_graph(raw)
    before = cycling.audit(graph, boundaries())
    path = tmp_path / 'cycling.graphml'
    cycling.save_graph(graph, path)
    reloaded = cycling.load_graph(path)
    assert cycling.audit(reloaded, boundaries()) == before
    assert reloaded[1][2][0]['osm_tags']['oneway:bicycle'] == 'no'
    assert isinstance(reloaded[1][2][0]['ambiguities'], list)
    raw_path = tmp_path / 'raw.graphml'
    cycling.save_graph(raw, raw_path)
    assert cycling.load_candidates(raw_path)[1][2][0]['oneway'] == 'yes'


@pytest.mark.parametrize('corruption', ['coordinate', 'geometry', 'length', 'permission', 'direction'])
def test_integrity_rejects_corrupt_graphs(corruption):
    graph = cycling.build_graph(source())
    edge = graph[1][2][0]
    if corruption == 'coordinate':
        graph.nodes[1]['x'] = float('nan')
    elif corruption == 'geometry':
        edge['geometry'] = LineString([(-80.53, 43.45), (-80.54, 43.45)])
    elif corruption == 'length':
        edge['length'] = -1
    elif corruption == 'permission':
        edge['osm_tags']['bicycle'] = 'no'
    else:
        edge['cycling_direction'] = -1
    with pytest.raises(ValueError):
        cycling.audit(graph)


def test_boundary_union_buffer_and_missing_city():
    document = boundaries()
    merged = cycling.study_polygon(document)
    assert merged.covers(box(-80.55, 43.44, -80.49, 43.47))
    # Buffer covers both sides of the municipal seam, rather than clipping three graphs.
    assert merged.contains(LineString([(-80.54, 43.45), (-80.50, 43.45)]))
    assert merged.bounds[0] < -80.55 and merged.bounds[2] > -80.49
    document['features'].pop()
    with pytest.raises(ValueError, match='Missing'):
        cycling.municipal_geometries(document)


def test_directional_connectivity_uses_components_not_shortest_paths(monkeypatch):
    raw = source([(1, 2, {'oneway': 'yes'}), (2, 3, {'oneway': 'yes'})])
    graph = cycling.build_graph(raw)
    monkeypatch.setattr(cycling, 'PROBES', {'a': (-80.54, 43.45), 'b': (-80.52, 43.45)})
    monkeypatch.setattr(cycling, 'PROBE_PAIRS', [('a', 'b')])
    report = cycling.audit(graph, boundaries())
    comparison = report['connectivity_probes']['comparisons'][0]
    assert comparison['same_weak_component']
    assert not comparison['mutual_directed_reachability']


@pytest.mark.parametrize('payload', [{'elements': [], 'remark': 'runtime error: timeout'}, {'error': 'bad'}, None])
def test_partial_download_is_rejected_and_osmnx_settings_restored(monkeypatch, payload):
    from osmnx import _overpass

    def original(*args, **kwargs):
        return payload
    monkeypatch.setattr(_overpass, '_overpass_request', original)
    before = {name: getattr(ox.settings, name) for name in ('all_oneway', 'cache_folder', 'use_cache', 'useful_tags_way', 'useful_tags_node')}
    with pytest.raises(ValueError), cycling.acquisition_settings():
        _overpass._overpass_request({})
    assert _overpass._overpass_request is original
    assert {name: getattr(ox.settings, name) for name in before} == before


def test_successful_acquisition_records_native_response_metadata_and_restores(monkeypatch):
    from osmnx import _overpass

    def original(*args, **kwargs):
        return {'elements': [], 'osm3s': {'timestamp_osm_base': '2026-11-19T00:00:00Z'}}
    monkeypatch.setattr(_overpass, '_overpass_request', original)
    old_oneway = ox.settings.all_oneway
    with cycling.acquisition_settings() as (responses, settings):
        assert settings['all_oneway'] is True
        _overpass._overpass_request({})
        assert responses[0]['osm_base'] == '2026-11-19T00:00:00Z'
    assert ox.settings.all_oneway == old_oneway
    assert _overpass._overpass_request is original


def test_arbitrary_walking_graph_cannot_be_used_as_cycling_candidates():
    raw = source()
    del raw.graph['cycling_metadata']
    with pytest.raises(ValueError, match='Unrecognized'):
        cycling.build_graph(raw)


@pytest.mark.parametrize('access', ['destination', 'customers', 'delivery'])
def test_endpoint_access_is_retained_but_classified_separately(access):
    decision = decide({'highway': 'residential', 'access': access}, allow_endpoint=True)
    assert decision.directions == decision.endpoint_directions == (1, -1)
    graph = cycling.build_graph(source([(1, 2, {'access': access})]))
    assert {edge['access_scope'] for _, _, edge in graph.edges(data=True)} == {'endpoint'}
    cycling.audit(graph)


def test_endpoint_permission_does_not_override_prohibitions_or_unknown_footway_access():
    for tags in ({'highway': 'residential', 'access': 'private'},
                 {'highway': 'residential', 'access': 'destination', 'bicycle': 'no'},
                 {'highway': 'footway', 'access': 'customers'},
                 {'highway': 'residential', 'access': 'delivery', 'access:conditional': 'no @ (night)'}):
        assert not decide(tags, allow_endpoint=True).directions
    assert not decide({'highway': 'residential', 'access': 'destination'}, {'access': 'private'}, allow_endpoint=True).directions


def test_direction_specific_and_node_endpoint_scopes_survive_graph_validation():
    raw = source([(1, 2, {'bicycle:forward': 'yes', 'bicycle:backward': 'destination'})])
    graph = cycling.build_graph(raw)
    assert graph[1][2][0]['access_scope'] == 'through'
    assert graph[2][1][0]['access_scope'] == 'endpoint'
    cycling.audit(graph)
    raw.nodes[1]['access'] = 'customers'
    graph = cycling.build_graph(raw)
    assert {data['access_scope'] for _, _, data in graph.edges(data=True)} == {'endpoint'}
    cycling.audit(graph)


def test_full_topology_audit_does_not_claim_through_connectivity_across_endpoint_roads():
    raw = source([(1, 2, {}), (2, 3, {'access': 'customers'}), (3, 4, {})])
    graph = cycling.build_graph(raw)
    report = cycling.audit(graph)
    assert report['weak_components'] == 1
    assert report['through_weak_components'] == 2
    assert report['access_scope_directed_edges'] == {'through': 4, 'endpoint': 2}


def test_installed_osmnx_source_orientation_and_parallel_way_contract(tmp_path):
    # Exercise the installed OSMnx reader, not a hand-built approximation of its flags.
    path = tmp_path / 'source.osm'
    path.write_text('''<?xml version="1.0" encoding="utf-8"?>
    <osm version="0.6" generator="SafePath offline test">
      <node id="1" lat="43.45" lon="-80.54" version="1"/>
      <node id="2" lat="43.45" lon="-80.53" version="1"/>
      <way id="100" version="1"><nd ref="1"/><nd ref="2"/>
        <tag k="highway" v="residential"/><tag k="oneway" v="-1"/>
        <tag k="oneway:bicycle" v="yes"/>
      </way>
      <way id="200" version="1"><nd ref="1"/><nd ref="2"/>
        <tag k="highway" v="cycleway"/>
      </way>
    </osm>''', encoding='utf-8')
    with cycling.acquisition_settings():
        raw = ox.graph_from_xml(path, simplify=False, retain_all=True)
    assert raw[2][1][0]['oneway'] == '-1'
    raw.graph['cycling_metadata'] = source().graph['cycling_metadata']
    graph = cycling.build_graph(raw)
    assert graph.number_of_edges(1, 2) == 2
    assert graph.number_of_edges(2, 1) == 1
    assert cycling.audit(graph)['unique_osm_ways'] == 2
