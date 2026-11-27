"""Equivalence, cache integrity and isolation checks for backend performance changes."""
import asyncio
import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from time import sleep
from types import SimpleNamespace

import numpy as np
import orjson
import pytest
from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from starlette.requests import Request

from safepath import api, array_cache, feedback, router, store
from safepath.buddy_routing import BuddyWalker
from safepath.computation import ComputationCancelled, _cancelled, checkpoint, run_computation
from safepath.responses import JSONBytesResponse, StaticJSON

from .conftest import A, B, make_store
from .test_api import client as client
from .test_api import route_body
from .test_buddy import WHEN, ZERO
from .test_cycling_temporal import temporal_engine


def test_fast_json_preserves_route_values_and_unicode():
    result = router.plan(make_store(), A, B, WHEN, {})
    assert orjson.loads(JSONBytesResponse(result).body) == json.loads(json.dumps(jsonable_encoder(result)))


def request(headers=()):
    return Request({'type': 'http', 'headers': [(k.encode(), v.encode()) for k, v in headers]})


def test_static_layer_negotiation_and_conditional_requests():
    payload = {'points': [[-80.5, 43.4]], 'name': 'Café'}
    cached = StaticJSON(payload)
    plain = cached.response(request())
    compressed = cached.response(request([('accept-encoding', 'br, gzip')]))
    assert orjson.loads(plain.body) == orjson.loads(gzip.decompress(compressed.body)) == payload
    assert compressed.headers['content-encoding'] == 'gzip'
    assert plain.headers['etag'] != compressed.headers['etag']
    for encoding in ('gzip;q=0', 'gzip;q=0, *;q=1'):
        assert cached.response(request([('accept-encoding', encoding)])).headers['content-encoding'] == 'identity'
    unchanged = cached.response(request([('if-none-match', 'W/' + plain.headers['etag'])]))
    assert unchanged.status_code == 304 and unchanged.body == b''
    assert unchanged.headers['vary'] == 'Accept-Encoding'
    assert StaticJSON({'points': []}).response(request()).headers['etag'] != plain.headers['etag']


def test_http_lighting_cache_survives_route_requests(client):
    first = client.get('/layers/lighting')
    cached = api.state.lighting_payload
    assert client.post('/route', json=route_body()).status_code == 200
    again = client.get('/layers/lighting', headers={'If-None-Match': first.headers['etag']})
    assert again.status_code == 304 and api.state.lighting_payload is cached
    identity = client.get('/layers/lighting', headers={'Accept-Encoding': 'gzip;q=0'})
    assert identity.headers['content-encoding'] == 'identity'
    assert identity.json() == first.json()


def test_concurrent_searches_never_modify_shared_topology_or_costs():
    s = make_store()
    before = (s.graph.data.copy(), s.graph.indices.copy(), s.graph.indptr.copy())
    options = [ZERO, {'lighting': 3, 'businesses': 3}] * 12
    expected = [router.plan(s, A, B, WHEN, w)['routes'] for w in options[:2]]
    with ThreadPoolExecutor(max_workers=6) as pool:
        actual = list(pool.map(lambda w: router.plan(s, A, B, WHEN, w)['routes'], options))
    assert all(value == expected[i % 2] for i, value in enumerate(actual))
    for a, b in zip(before, (s.graph.data, s.graph.indices, s.graph.indptr)):
        np.testing.assert_array_equal(a, b)


@pytest.mark.parametrize('uptime', [0., 5., 100_000.])
def test_report_refresh_runs_once_and_preserves_only_unchanged_state(client, monkeypatch, uptime):
    calls = []
    def reports():
        calls.append(True)
        sleep(.03)
        return []
    monkeypatch.setattr(api.state.feedback, 'segment_reports', reports)
    # A fresh CI runner can have less than REPORT_REFRESH_S on its monotonic
    # clock. Zero is not necessarily expired, and the clock has no fixed epoch.
    monkeypatch.setattr(api, 'time', SimpleNamespace(monotonic=lambda: uptime))
    api.state.reports_loaded_at = float('-inf')
    walker = BuddyWalker(api.state.store)
    cached = walker.walk(A, B, WHEN, ZERO, [])
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda _: api.refresh_reports(), range(6)))
    assert len(calls) == 1
    assert walker.walk(A, B, WHEN, ZERO, []) is cached
    # Recent areas can change even when the long-term penalty arrays stay zero.
    area = feedback.RecentArea(A[0], A[1], 0, WHEN.timestamp() + 60, np.array([0]))
    api.state.store.recent = feedback.RecentReports.build([area], 3)
    assert walker.walk(A, B, WHEN, ZERO, []) is not cached


def test_recent_state_equality_includes_area_details():
    a = feedback.RecentArea(43., -80., 0, 30, np.array([0]))
    b = feedback.RecentArea(43.01, -80., 0, 30, np.array([0]))
    assert not feedback.same_recent_reports(feedback.RecentReports.build([a], 3),
                                            feedback.RecentReports.build([b], 3))


def test_numeric_derivative_rejects_corruption_and_source_changes(tmp_path):
    path = tmp_path / 'components.npz'
    arrays = {'x': np.array([.1, .2]), 'y': np.array([1., 0.])}
    identity = {'graph': 'original', 'code': ['v1']}
    array_cache.write_arrays(path, identity, arrays)
    restored = array_cache.read_arrays(path, identity, arrays, 2)
    for key in arrays:
        np.testing.assert_array_equal(restored[key], arrays[key])
    assert array_cache.read_arrays(path, dict(identity, graph='changed'), arrays, 2) is None
    assert array_cache.read_arrays(path, identity, arrays, 3) is None
    with np.load(path, allow_pickle=False) as saved:
        metadata = saved['metadata'].copy()
    np.savez(path, metadata=metadata, x=np.array([.9, .2]), y=arrays['y'])
    assert array_cache.read_arrays(path, identity, arrays, 2) is None
    path.write_bytes(b'broken')
    assert array_cache.read_arrays(path, identity, arrays, 2) is None


def test_numeric_derivative_write_failure_is_optional(tmp_path, monkeypatch):
    def denied(*args, **kwargs):
        raise PermissionError('read only')
    monkeypatch.setattr(array_cache, 'NamedTemporaryFile', denied)
    array_cache.write_arrays(tmp_path / 'cache.npz', {}, {'x': np.array([1.])})


def test_comfort_derivative_reuses_components_but_still_validates_authoritative_caches(tmp_path, monkeypatch):
    import sqlite3

    from safepath import cycling_comfort as comfort

    from .test_cycling_comfort import infrastructure, road
    from .test_cycling_router import document, location
    from .test_cycling_router import router as cycling_router

    r = cycling_router()
    observations, sources, boundaries = [tmp_path / name for name in ('obs.json', 'sources.json', 'bounds.json')]
    observations.write_text('{}')
    sources.write_text('{}')
    boundaries.write_text(json.dumps(document()))
    road_path, infra_path = tmp_path / 'road.sqlite', tmp_path / 'infra.sqlite'
    for path, identity, attributes in (
        (road_path, comfort.roads.cache_identity(r, observations), [road(e) for e in r.edges]),
        (infra_path, comfort.facilities.cache_identity(r, sources, boundaries), [infrastructure() for _ in r.edges]),
    ):
        with sqlite3.connect(path) as conn:
            conn.executescript('CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);'
                               'CREATE TABLE edges(u,v,edge_key,attributes,PRIMARY KEY(u,v,edge_key));')
            conn.executemany('INSERT INTO metadata VALUES(?,?)',
                             [('identity', json.dumps(identity)), ('coverage', '{}')])
            conn.executemany('INSERT INTO edges VALUES(?,?,?,?)',
                             [(e.u, e.v, e.key, json.dumps(a)) for e, a in zip(r.edges, attributes)])
    roads, facilities = comfort.roads.CyclingRoadAttributes, comfort.facilities.CyclingInfrastructureAttributes
    monkeypatch.setattr(comfort.roads, 'CACHE', road_path)
    monkeypatch.setattr(comfort.facilities, 'CACHE', infra_path)
    monkeypatch.setattr(comfort.roads, 'CyclingRoadAttributes', lambda r: roads(r, road_path, observations))
    monkeypatch.setattr(comfort.facilities, 'CyclingInfrastructureAttributes',
                        lambda r: facilities(r, infra_path, sources, boundaries))
    calculate = comfort.edge_components
    calls = []
    def counted(*args):
        calls.append(True)
        return calculate(*args)
    monkeypatch.setattr(comfort, 'edge_components', counted)
    first = comfort.CyclingComfortRouter.from_caches(r)
    assert len(calls) == len(r.edges) + 1
    calls.clear()
    warm = comfort.CyclingComfortRouter.from_caches(r)
    assert len(calls) == 1  # schema probe only, no per-edge JSON/component calculation
    for key in first.components:
        np.testing.assert_array_equal(first.components[key], warm.components[key])
        assert not warm.components[key].flags.writeable
    a = first.alternatives(location(1), location(3))
    b = warm.alternatives(location(1), location(3))
    a.pop('compute_ms')
    b.pop('compute_ms')
    assert a == b
    (tmp_path / 'comfort_components.npz').write_bytes(b'corrupt')
    calls.clear()
    comfort.CyclingComfortRouter.from_caches(r)
    assert len(calls) > 1
    observations.write_text('{"changed": true}')
    with pytest.raises(ValueError, match='stale'):
        comfort.CyclingComfortRouter.from_caches(r)


def test_temporal_index_matches_full_scan_including_repeat_edges():
    e = temporal_engine()
    t = e.temporal
    ids = np.array([t.rows[0], 0, t.rows[0]])
    eta = np.array([0., 90., 300.])
    actual = t.evaluate(WHEN, eta, ids)
    positions = {int(edge): row for row, edge in enumerate(ids)}
    links = np.array([i for i, row in enumerate(t.rows) if int(row) in positions])
    np.testing.assert_array_equal(actual['pois'], t.pois[links])
    np.testing.assert_array_equal(actual['link_rows'], [positions[int(t.rows[i])] for i in links])


def test_disconnect_stops_request_local_work_and_preserves_http_errors():
    async def scenario(disconnected):
        class Client:
            async def is_disconnected(self):
                return disconnected
        def work():
            if not disconnected:
                raise HTTPException(422, 'original error')
            for _ in range(100):
                sleep(.005)
                checkpoint()
            pytest.fail('disconnected request kept calculating')
        return await run_computation(Client(), work)
    assert asyncio.run(scenario(True)).status_code == 499
    with pytest.raises(HTTPException) as error:
        asyncio.run(scenario(False))
    assert error.value.status_code == 422 and error.value.detail == 'original error'
    assert _cancelled.get() is None


def test_no_cancellation_leaks_into_another_thread():
    event = Event()
    token = _cancelled.set(event)
    event.set()
    try:
        with pytest.raises(ComputationCancelled):
            checkpoint()
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(checkpoint).result()
    finally:
        _cancelled.reset(token)


def test_asgi_disconnect_after_body_stops_work():
    import anyio
    from fastapi import FastAPI

    app = FastAPI()
    entered, stopped = Event(), Event()

    @app.post('/work')
    async def endpoint(body: dict, request: Request):
        def work():
            assert body == {'value': 1}
            entered.set()
            try:
                for _ in range(200):
                    sleep(.005)
                    checkpoint()
                pytest.fail('disconnected ASGI work was not stopped')
            finally:
                stopped.set()
        return await run_computation(request, work)

    async def exercise():
        messages = []
        first = True
        async def receive():
            nonlocal first
            if first:
                first = False
                return {'type': 'http.request', 'body': b'{"value":1}', 'more_body': False}
            # is_disconnected polls without blocking. An actual disconnect only
            # arrives after the endpoint has received and parsed its request body.
            if entered.is_set():
                return {'type': 'http.disconnect'}
            await anyio.sleep(10)
        async def send(message):
            messages.append(message)
        scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1',
                 'method': 'POST', 'path': '/work', 'root_path': '', 'query_string': b'',
                 'headers': [(b'content-type', b'application/json')], 'scheme': 'http',
                 'server': ('test', 80), 'client': ('test', 1)}
        await app(scope, receive, send)
        return messages
    messages = asyncio.run(exercise())
    assert entered.is_set() and stopped.is_set()
    assert messages[0]['status'] == 499


def test_cycling_candidates_keep_searches_but_render_only_distinct_paths(monkeypatch):
    from safepath.cycling_router import CyclingRouter

    from .test_cycling_comfort import coordinates

    e = temporal_engine()
    rendered, snapped = [], []
    render, snap = CyclingRouter.render_path, CyclingRouter._snap_candidates
    def rendering(self, path):
        rendered.append(tuple(edge.identifier for edge in path.edges))
        return render(self, path)
    def snapping(self, *args, **kwargs):
        snapped.append(True)
        return snap(self, *args, **kwargs)
    monkeypatch.setattr(CyclingRouter, 'render_path', rendering)
    monkeypatch.setattr(CyclingRouter, '_snap_candidates', snapping)
    result = e.alternatives(coordinates(e.router, 1), coordinates(e.router, 2),
                            {'lighting': 100}, departure_time=WHEN, max_snap_m=0)
    assert result['candidate_searches'] > result['distinct_candidates']
    assert len(rendered) == result['distinct_candidates'] == len(set(rendered))
    assert len(snapped) == 2


def test_reused_baseline_distances_preserve_cycling_eta():
    from .test_cycling_comfort import coordinates

    e = temporal_engine()
    path = e.router.find_path(coordinates(e.router, 1), coordinates(e.router, 2), max_snap_m=0)
    baseline = e.router.render_path(path)
    assert path.distances is not None
    np.testing.assert_array_equal(e.temporal.initial_times(baseline),
                                  e.temporal.initial_times(baseline, path.distances))


def test_postgres_streaming_preserves_file_store_and_snapshot(monkeypatch):
    import psycopg
    import shapely
    original = make_store()
    queries = []
    datasets = [
        [(int(osm), float(lng), float(lat)) for osm, lng, lat in
         zip(original.node_osm_id, original.node_lng, original.node_lat)],
        [(int(u), int(v), float(length), float(lit), float(help_), name, highway,
          shapely.LineString(original.segment_coords(i)).wkb)
         for i, (u, v, length, lit, help_, name, highway) in enumerate(zip(original.seg_u, original.seg_v,
             original.length, original.lit_fraction, original.help_dist, original.name, original.highway))],
        [tuple(p.get(k) for k in ('id', 'kind', 'category', 'name', 'lat', 'lng',
                                  'opening_hours', 'hours_source', 'slots')) for p in original.pois],
        original.links.tolist(),
        [[*point, source] for point, source in zip(original.lamp_lnglat.tolist(), original.lamp_source)],
    ]
    class Cursor:
        def execute(self, query):
            queries.append(query)
        def fetchone(self):
            return ({'meta': original.meta, 'study_area': original.study_area, 'bounds': original.bounds},)
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
    class Connection(Cursor):
        def cursor(self, name=None):
            assert name is None  # all table reads use the streaming helper below
            return Cursor()
    def batches(conn, query):
        queries.append(query)
        rows = datasets.pop(0)
        for i in range(0, len(rows), 2):
            yield rows[i:i + 2]
    monkeypatch.setattr(psycopg, 'connect', lambda _: Connection())
    monkeypatch.setattr(store, '_postgres_batches', batches)
    loaded = store.load_from_postgres('local-test')
    assert queries[0] == 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'
    for key in ('coords', 'length', 'node_osm_id', 'seg_u', 'seg_v', 'coord_offsets', 'links'):
        np.testing.assert_array_equal(getattr(loaded, key), getattr(original, key))
    assert router.plan(loaded, A, B, WHEN, {})['routes'] == router.plan(original, A, B, WHEN, {})['routes']


def test_postgres_cursor_reads_bounded_batches():
    calls = []
    class Cursor:
        def __enter__(self):
            return self
        def __exit__(self, *args):
            calls.append('closed')
        def execute(self, query):
            calls.append(query)
        def fetchmany(self, size):
            calls.append(size)
            return [(1, 2)] if calls.count(size) == 1 else []
    conn = SimpleNamespace(cursor=lambda **kw: Cursor())
    assert list(store._postgres_batches(conn, 'select test', size=2)) == [[(1, 2)]]
    assert calls == ['select test', 2, 2, 'closed']
