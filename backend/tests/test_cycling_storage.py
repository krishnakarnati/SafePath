"""Compact cycling graph storage returns exactly what one object per edge/node used to."""
import pytest
from shapely.geometry import LineString, Point

from safepath import cycling_router as cycling
from safepath import cycling_runtime as runtime
from safepath import cycling_storage as storage
from tests.test_cycling_router import PLACES, document, graph, router


def compiled_edges(g):
    """Edges exactly as CyclingRouter built them before compact storage."""
    out, tags_by_way = [], {}
    for u, v, key, data in sorted(g.edges(keys=True, data=True)):
        way = int(data['osmid'])
        tags = data['osm_tags']
        pooled = tags_by_way.setdefault(way, tags)
        if pooled == tags:
            tags = pooled
        out.append(cycling.Edge(u, v, key, float(data['length']), data['geometry'], data['cycling_edge_id'],
                                data['source_segment_id'], way, data.get('highway', 'unknown'), data.get('name'),
                                data['access_basis'], tuple(data['ambiguities']), tags, data['source_u'],
                                data['source_v'], data['cycling_direction'], data['access_scope'] == 'endpoint'))
    return out


def same_edge(a, b):
    """Field-by-field, with geometry compared by type, coordinates and validity."""
    for field in ('u', 'v', 'key', 'length', 'identifier', 'source_segment', 'osm_way', 'highway', 'name',
                  'access_basis', 'ambiguities', 'osm_tags', 'source_u', 'source_v', 'direction', 'endpoint_only'):
        x, y = getattr(a, field), getattr(b, field)
        assert x == y and type(x) is type(y), field
    assert a.geometry.geom_type == b.geometry.geom_type
    assert list(a.geometry.coords) == list(b.geometry.coords)
    assert a.geometry.is_valid == b.geometry.is_valid


def test_router_edges_match_one_object_per_edge():
    curve = LineString([PLACES[1], (-80.5395, 43.451), PLACES[2]])
    g = graph([(1, 2, {'geometry': curve, 'name': 'Albert Street'}), (1, 2, {}), (2, 3, {}), (1, 3, {})])
    r = cycling.CyclingRouter(g, document())
    expected = compiled_edges(g)
    assert isinstance(r.edges, storage.EdgeTable) and len(r.edges) == len(expected)
    for a, b in zip(r.edges, expected, strict=True):
        same_edge(a, b)
    for i, b in enumerate(expected):
        same_edge(r.edges[i], b)
    same_edge(r.edges[-1], expected[-1])
    assert [e.identifier for e in r.edges[1:3]] == [e.identifier for e in expected[1:3]]
    with pytest.raises(IndexError):
        r.edges[len(expected)]


def test_tags_stay_shared_dicts_so_edits_are_seen():
    r = router()
    r.edges[0].osm_tags['bicycle'] = 'no'
    assert r.edges[0].osm_tags['bicycle'] == 'no'
    with pytest.raises(cycling.CyclingCacheInvalid, match='permission'):
        r.route((PLACES[1][1], PLACES[1][0]), (PLACES[3][1], PLACES[3][0]))


def test_unusual_values_are_kept_as_the_original_objects():
    line = LineString([(0, 0), (1, 1)])
    odd = [None, Point(0, 0), LineString([(0, 0, 5), (1, 1, 6)]), line]
    fields = {name: [] for name in ('u', 'v', 'key', 'length', 'identifier', 'source_segment', 'osm_way', 'highway',
                                    'name', 'access_basis', 'ambiguities', 'source_u', 'source_v', 'direction',
                                    'endpoint_only')}
    for i in range(len(odd)):
        for name, value in (('u', i), ('v', i + 1), ('key', 0), ('length', 1.5), ('identifier', f'id-{i}'),
                            ('source_segment', 's'), ('osm_way', 7), ('highway', ['a', 'list']), ('name', None),
                            ('access_basis', 'b'), ('ambiguities', ()), ('source_u', i), ('source_v', i + 1),
                            ('direction', 1), ('endpoint_only', False)):
            fields[name].append(value)
    fields['key'][1] = 1.0  # not a plain int: kept as the original float, not converted
    fields['identifier'][2] = None  # not text: kept as is
    table = storage.EdgeTable(cycling.Edge, fields, [{}], [0] * len(odd), odd)
    assert table[0].geometry is None and table[1].geometry is odd[1] and table[2].geometry is odd[2]
    assert list(table[3].geometry.coords) == list(line.coords)
    assert table[1].key == 1.0 and type(table[1].key) is float and type(table[0].key) is int
    assert table[2].identifier is None and table[3].identifier == 'id-3'
    assert table[0].highway == ['a', 'list']
    coords, rows = table.coordinates()
    assert rows.tolist() == [1, 2, 2, 3, 3]


def test_pair_and_node_lookups_behave_like_dicts():
    pairs = storage.PairIndex.from_dict({2 * 10 + 3: 7, 0 * 10 + 9: 4}, 10)
    assert pairs[2, 3] == 7 and pairs[0, 9] == 4 and pairs[2, 3] == 7
    assert (2, 3) in pairs and (3, 2) not in pairs and len(pairs) == 2
    assert sorted(pairs.items()) == [((0, 9), 4), ((2, 3), 7)]
    for missing in ((3, 2), (0, 10), (-1, 3), ('a', 1), (1,)):
        with pytest.raises(KeyError):
            pairs[missing]
    ids = storage.plain_ints([5, 20, 300])
    index, node_ids = storage.NodeIndex(ids), storage.NodeIds(ids)
    assert [index[n] for n in (5, 20, 300)] == [0, 1, 2] and index.get(6) is None and 20 in index
    assert node_ids[1] == 20 and type(node_ids[1]) is int and list(node_ids) == [5, 20, 300] and 300 in node_ids
    for missing in (6, 2**80, 'x'):
        with pytest.raises(KeyError):
            index[missing]


def test_node_attributes_rebuild_each_dict_exactly():
    r = router()
    g = graph()
    for node in (1, 2, 3):
        assert r.node_attributes[node] == g.nodes[node]
        assert list(r.node_attributes[node]) == list(g.nodes[node])


def _runtime_file(tmp_path, g):
    graph_path = tmp_path / 'cycling_network.graphml'
    runtime.write(graph_path, {'test': 1}, g, {})
    return runtime.paths(graph_path)[0]


def test_streamed_runtime_file_builds_the_same_router(tmp_path):
    curve = LineString([PLACES[1], (-80.5395, 43.451), PLACES[2]])
    g = graph([(1, 2, {'geometry': curve, 'name': 'Albert Street'}), (1, 2, {}), (2, 3, {}), (1, 3, {}), (3, 4, {})])
    payload = _runtime_file(tmp_path, g)
    streamed, records = runtime._read_compact(payload), runtime._read_records(payload)
    assert streamed.compact is not None and records.compact is None
    assert len(streamed) == len(records) and streamed.number_of_edges() == records.number_of_edges()
    validation = dict(graph_content_sha256='test', provenance={})
    a = cycling.CyclingRouter(records, document(), _validated=validation)
    b = cycling.CyclingRouter(streamed, document(), _validated=validation)
    assert list(a.node_ids) == list(b.node_ids)
    for node in a.node_ids:
        assert a.node_attributes[node] == b.node_attributes[node]
    for x, y in zip(a.edges, b.edges, strict=True):
        same_edge(x, y)
    assert sorted(a.edge_for_pair.items()) == sorted(b.edge_for_pair.items())
    assert sorted(a.endpoint_best.items()) == sorted(b.endpoint_best.items())
    assert (a.csr != b.csr).nnz == 0
    trip = (PLACES[1][1], PLACES[1][0]), (PLACES[4][1], PLACES[4][0])
    assert a.route(*trip) == b.route(*trip)


def test_unusual_runtime_values_fall_back_to_the_record_reader(tmp_path):
    g = graph()
    g.nodes[1]['x'] = -80  # an int coordinate: arrays would turn it into a float
    payload = _runtime_file(tmp_path, g)
    with pytest.raises(storage.Unsupported):
        runtime._read_compact(payload)
    assert runtime._read_records(payload).nodes[1]['x'] == -80


def test_lookup_caches_stay_bounded(monkeypatch):
    monkeypatch.setattr(storage, 'LOOKUP_CACHE_SIZE', 4)
    monkeypatch.setattr(storage, 'EDGE_CACHE_SIZE', 3)
    ids = storage.plain_ints(list(range(100)))
    index = storage.NodeIndex(ids)
    for node in range(100):
        assert index[node] == node
        assert len(index.recent.data) <= 4
    r = router([(1, 2, {}), (2, 3, {}), (3, 4, {})])
    for _ in range(3):
        for i in range(len(r.edges)):
            r.edges[i]
            assert len(r.edges._cache) <= 3
