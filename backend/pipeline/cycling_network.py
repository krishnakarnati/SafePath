"""Offline cycling graph preparation and audit; deliberately contains no routing.

Run explicitly with ``python -m pipeline.cycling_network {download,build,audit}``.
Walking graphs, database connections and application startup are not involved.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from collections import Counter
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import networkx as nx
import numpy as np
import shapely
from pyproj import Geod, Transformer
from scipy.spatial import cKDTree
from shapely.geometry import LineString, mapping, shape

from pipeline.cycling_access import CONDITIONAL, decide
from safepath.config import PROCESSED_DIR, RAW_DIR, UTM_EPSG

RAW = RAW_DIR / 'cycling_network'
OUTPUT = PROCESSED_DIR / 'cycling_network'
BOUNDARIES = RAW / 'municipal_boundaries.geojson'
CANDIDATES = RAW / 'osm_candidates.graphml'
GRAPH = OUTPUT / 'cycling_network.graphml'
REPORT = OUTPUT / 'audit.json'
BUFFER_M = 500
SCHEMA = 1
ACCESS_POLICY_VERSION = 2
FILTER = '["highway"]["area"!~"yes"]'
CITIES = {'kitchener': 2062153, 'waterloo': 2062154, 'cambridge': 2062152}
GEOD = Geod(ellps='WGS84')
TO_METRES = Transformer.from_crs(4326, UTM_EPSG, always_xy=True)
TO_WGS84 = Transformer.from_crs(UTM_EPSG, 4326, always_xy=True)
WAY_TAGS = set(('bicycle vehicle motor_vehicle foot surface smoothness incline oneway:bicycle '
                'bicycle:oneway bicycle:forward bicycle:backward vehicle:forward vehicle:backward '
                'access:forward access:backward cycleway cycleway:left cycleway:right cycleway:both '
                'cycleway:oneway cycleway:left:oneway cycleway:right:oneway cycleway:both:oneway '
                'cycleway:lanes cycleway:left:lane cycleway:right:lane cycleway:both:lane '
                'cycleway:left:separation cycleway:right:separation cycleway:both:separation '
                'cycleway:separation bicycle:lanes cycleway:buffer cycleway:left:buffer cycleway:right:buffer '
                'sidewalk lit covered tunnel bridge junction service maxspeed name:en width segregated '
                'ramp:bicycle barrier opening_hours construction proposed access:lanes').split()) | CONDITIONAL
NODE_TAGS = {'barrier', 'access', 'vehicle', 'bicycle', 'crossing', 'kerb', 'ford', 'entrance', 'name'} | CONDITIONAL
PROBES = {
    'waterloo_uptown': (-80.5204, 43.4643), 'waterloo_uw': (-80.5421, 43.4728),
    'kitchener_hall': (-80.4925, 43.4510), 'kitchener_boardwalk': (-80.5612, 43.4356),
    'cambridge_hall': (-80.3137, 43.3594), 'cambridge_hespeler': (-80.3100, 43.4299),
}
PROBE_PAIRS = [('waterloo_uptown', 'waterloo_uw'), ('kitchener_hall', 'kitchener_boardwalk'),
               ('cambridge_hall', 'cambridge_hespeler'), ('waterloo_uptown', 'kitchener_hall'),
               ('kitchener_hall', 'cambridge_hall')]


def now():
    return datetime.now(UTC).isoformat()


def transform(geometry, transformer):
    return shapely.transform(geometry, lambda xy: np.column_stack(transformer.transform(xy[:, 0], xy[:, 1])))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    try:
        temporary.write_text(json.dumps(value, indent=2, sort_keys=True, allow_nan=False) + '\n', encoding='utf-8')
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def municipal_geometries(document):
    """Require all three actual OSM municipal relations; never accept a region bounding box."""
    result = {}
    for feature in document.get('features', []):
        props = feature['properties']
        city = props['municipality']
        if city not in CITIES or city in result or props.get('osm_id') != CITIES[city]:
            raise ValueError('Expected exactly the three KWC municipal OSM relations')
        geometry = shape(feature['geometry'])
        if geometry.geom_type not in {'Polygon', 'MultiPolygon'} or geometry.is_empty or not geometry.is_valid:
            raise ValueError(f'Invalid municipal boundary: {city}')
        west, south, east, north = geometry.bounds
        if not (-80.8 < west < east < -80.1 and 43.2 < south < north < 43.7):
            raise ValueError(f'Boundary outside KWC: {city}')
        result[city] = geometry
    if result.keys() != CITIES.keys():
        raise ValueError('Missing a KWC municipality')
    return result


def study_polygon(document):
    merged = shapely.union_all(list(municipal_geometries(document).values()))
    return transform(transform(merged, TO_METRES).buffer(BUFFER_M), TO_WGS84)


def get_boundaries(*, refresh=False):
    if BOUNDARIES.exists() and not refresh:
        document = json.loads(BOUNDARIES.read_text(encoding='utf-8'))
        municipal_geometries(document)
        return document
    import osmnx as ox

    features = []
    for city, relation in CITIES.items():
        # Relation IDs disambiguate Cambridge, Ontario from other cities with that name.
        record = ox.geocode_to_gdf(f'R{relation}', by_osmid=True).iloc[0]
        if 'Ontario' not in record.display_name or 'Canada' not in record.display_name:
            raise ValueError(f'Unexpected boundary: {record.display_name}')
        features.append(dict(type='Feature', geometry=mapping(record.geometry), properties=dict(
            municipality=city, osm_id=int(record.osm_id), osm_type=record.osm_type,
            display_name=record.display_name, acquired_at=now(),
            source='OpenStreetMap administrative boundary via Nominatim')))
    document = dict(type='FeatureCollection', features=features)
    municipal_geometries(document)
    write_json(BOUNDARIES, document)
    return document


def boundary_hash(document):
    # Acquisition timestamp changes should not invalidate an identical geographic boundary.
    content = {city: geometry.wkb_hex for city, geometry in sorted(municipal_geometries(document).items())}
    return hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()


@contextmanager
def acquisition_settings(*, fresh=False, endpoint='https://overpass-api.de/api'):
    """Scope OSMnx globals to this explicit pipeline. Not a concurrent web-request helper.

    The installed OSMnx private request hook is wrapped solely to reject partial/error
    payloads, including cached payloads, before OSMnx can build a plausible partial graph.
    The native OSMnx HTTP client/retry/cache remains in use.
    """
    import osmnx as ox
    from osmnx import _overpass

    updates = dict(use_cache=not fresh, cache_folder=RAW / 'http_cache', all_oneway=True,
                   requests_timeout=180, log_console=True, overpass_url=endpoint,
                   http_user_agent='SafePath/0.1 (University of Waterloo Futures Lab research project)',
                   useful_tags_way=sorted(set(ox.settings.useful_tags_way) | WAY_TAGS),
                   useful_tags_node=sorted(set(ox.settings.useful_tags_node) | NODE_TAGS))
    previous = {key: getattr(ox.settings, key) for key in updates}
    original = _overpass._overpass_request
    responses = []

    def checked(*args, **kwargs):
        payload = original(*args, **kwargs)
        if not isinstance(payload, dict) or not isinstance(payload.get('elements'), list):
            raise ValueError('Malformed Overpass response')
        if payload.get('remark') or payload.get('error'):
            raise ValueError('Overpass returned an incomplete/error response; graph not published')
        responses.append(dict(osm_base=payload.get('osm3s', {}).get('timestamp_osm_base'),
                              elements=len(payload['elements'])))
        return payload

    try:
        for key, value in updates.items():
            setattr(ox.settings, key, value)
        _overpass._overpass_request = checked
        yield responses, updates
    finally:
        _overpass._overpass_request = original
        for key, value in previous.items():
            setattr(ox.settings, key, value)


def metadata(graph):
    try:
        value = json.loads(graph.graph['cycling_metadata'])
        if value['schema_version'] != SCHEMA:
            raise ValueError('Unsupported cycling cache schema')
        return value
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ValueError('Unrecognized cycling cache; explicitly download/build it first') from exc


def load_candidates(path=CANDIDATES):
    import osmnx as ox

    graph = ox.load_graphml(path, edge_dtypes={'oneway': str})
    if metadata(graph).get('source_direction') != 'osmnx_all_oneway':
        raise ValueError('Candidate graph must preserve OSM source directions')
    return graph


def download(document, *, rebuild=False, fresh=False, endpoint='https://overpass-api.de/api'):
    import osmnx as ox

    if CANDIDATES.exists() and not rebuild:
        graph = load_candidates()
        if metadata(graph)['boundary_hash'] != boundary_hash(document):
            raise ValueError('Boundary changed; use download --rebuild')
        return graph
    with acquisition_settings(fresh=fresh, endpoint=endpoint) as (responses, settings):
        graph = ox.graph_from_polygon(study_polygon(document), network_type='bike', custom_filter=FILTER,
                                      simplify=False, retain_all=True, truncate_by_edge=True)
        if not responses or not graph.number_of_edges():
            raise ValueError('No verified OSM network response')
        manifest = dict(schema_version=SCHEMA, source_direction='osmnx_all_oneway', acquired_at=now(),
                        osmnx_version=ox.__version__, source='OpenStreetMap / Overpass',
                        attribution='© OpenStreetMap contributors; ODbL', boundary_hash=boundary_hash(document),
                        municipal_relations=CITIES, boundary_buffer_m=BUFFER_M, custom_filter=FILTER,
                        simplify=False, retain_all=True, truncate_by_edge=True, responses=responses,
                        configuration={key: str(value) if isinstance(value, Path) else value
                                       for key, value in settings.items()})
    graph.graph['cycling_metadata'] = json.dumps(manifest, sort_keys=True)
    save_graph(graph, CANDIDATES)
    return graph


def line_length(geometry):
    return float(GEOD.line_length(*np.asarray(geometry.coords).T[:2]))


def build_graph(raw):
    """Convert original consecutive OSM node segments into permitted riding arcs.

    No simplification, component pruning, intersection snapping or invented links.
    OSM shape nodes remain relevant geometry/connection points for later matching.
    """
    manifest = metadata(raw)
    if manifest.get('source_direction') != 'osmnx_all_oneway':
        raise ValueError('Cannot infer original OSM orientation from an arbitrary graph')
    graph = nx.MultiDiGraph(crs='EPSG:4326')
    excluded, excluded_samples, flags = Counter(), {}, Counter()
    repeats = Counter()
    for u, v, _key, attributes in raw.edges(keys=True, data=True):
        tags = {k: value for k, value in attributes.items()
                if k not in {'length', 'geometry', 'osmid', 'reversed'}}
        # OSMnx all_oneway still reverses ways tagged -1/reverse/T. Undo that first.
        source_u, source_v = (v, u) if tags.get('oneway') in {'-1', 'reverse', 'T'} else (u, v)
        decision = decide(tags, raw.nodes[source_u], raw.nodes[source_v], allow_endpoint=True)
        flags.update(decision.ambiguities)
        if not decision.directions:
            reason = decision.excluded_reason
            excluded[reason] += 1
            sample = excluded_samples.setdefault(reason, [])
            way = int(attributes['osmid'])
            if way not in sample and len(sample) < 10:
                sample.append(way)
            continue
        way = int(attributes['osmid'])
        identity = (way, source_u, source_v)
        ordinal = repeats[identity]
        repeats[identity] += 1
        segment = f'{way}:{source_u}:{source_v}:{ordinal}'
        geometry = attributes.get('geometry')
        if geometry is None:
            geometry = LineString([(raw.nodes[u]['x'], raw.nodes[u]['y']), (raw.nodes[v]['x'], raw.nodes[v]['y'])])
        if source_u != u:
            geometry = LineString(list(geometry.coords)[::-1])
        length = line_length(geometry)
        for direction, basis in zip(decision.directions, decision.bases, strict=True):
            start, end = (source_u, source_v) if direction == 1 else (source_v, source_u)
            for node in (start, end):
                if node not in graph:
                    graph.add_node(node, **raw.nodes[node])
            edge = dict(attributes)
            edge.update(osm_tags=tags, source_u=source_u, source_v=source_v, source_segment_id=segment,
                        cycling_edge_id=f'{segment}:{direction}', cycling_direction=direction,
                        access_basis=basis, ambiguities=list(decision.ambiguities),
                        access_scope='endpoint' if direction in decision.endpoint_directions else 'through',
                        oneway=len(decision.directions) == 1, reversed=direction == -1, length=length,
                        geometry=geometry if direction == 1 else LineString(list(geometry.coords)[::-1]))
            graph.add_edge(start, end, **edge)
    if not graph.number_of_edges():
        raise ValueError('No permitted cycling edges; cache not published')
    components = list(nx.weakly_connected_components(graph))
    labels = {node: index for index, component in enumerate(components) for node in component}
    filter_gaps, gap_samples = Counter(), []
    for u, v, attributes in raw.edges(data=True):
        if u in labels and v in labels and labels[u] != labels[v]:
            reason = decide(attributes, raw.nodes[u], raw.nodes[v], allow_endpoint=True).excluded_reason
            filter_gaps[reason or 'unexpected_eligible_gap'] += 1
            if len(gap_samples) < 20:
                gap_samples.append(dict(osmid=int(attributes['osmid']), u=u, v=v, reason=reason,
                                        highway=attributes.get('highway'), bicycle=attributes.get('bicycle')))
    manifest = {**manifest, 'built_at': now(), 'graph_kind': 'cycling_riding',
                'access_policy_version': ACCESS_POLICY_VERSION,
                'length_method': 'WGS84 ellipsoidal geodesic over oriented OSM node geometry',
                'source_nodes': raw.number_of_nodes(), 'source_segments': raw.number_of_edges(),
                'excluded_source_segments': dict(excluded), 'excluded_sample_osm_ways': excluded_samples,
                'ambiguous_source_segments': dict(flags), 'eligible_source_segments': sum(repeats.values()),
                'excluded_noncycling_nodes': raw.number_of_nodes() - graph.number_of_nodes(),
                'candidate_weak_components': nx.number_weakly_connected_components(raw),
                'filtered_segments_between_retained_components': dict(filter_gaps),
                'filter_gap_samples': gap_samples}
    graph.graph['cycling_metadata'] = json.dumps(manifest, sort_keys=True)
    return graph


def save_graph(graph, path):
    import osmnx as ox

    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    try:
        ox.save_graphml(graph, temporary)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def load_graph(path=GRAPH):
    import osmnx as ox

    graph = ox.load_graphml(path, edge_dtypes={'source_u': int, 'source_v': int, 'cycling_direction': int})
    if metadata(graph).get('graph_kind') != 'cycling_riding':
        raise ValueError('Not a built cycling graph')
    return graph


def audit(graph, document=None):
    """Same integrity checks for fresh and reloaded graphs; no path searches."""
    if not isinstance(graph, nx.MultiDiGraph) or not graph.is_directed() or str(graph.graph.get('crs')).upper() != 'EPSG:4326':
        raise ValueError('Expected a directed WGS84 MultiDiGraph')
    manifest = metadata(graph)
    if manifest.get('access_policy_version', 1) not in (1, ACCESS_POLICY_VERSION):
        raise ValueError('Unsupported cycling access policy; rebuild the cycling graph')
    if not graph.number_of_edges():
        raise ValueError('Empty cycling graph')
    digest = hashlib.sha256()
    missing, classes, bicycle, access, directions, ambiguity = (Counter() for _ in range(6))
    segments, ways, edge_ids = {}, set(), set()
    scope_counts, scope_lengths, through_nodes = Counter(), Counter(), set()
    bounds = [math.inf, math.inf, -math.inf, -math.inf]
    for node, attributes in sorted(graph.nodes(data=True)):
        x, y = float(attributes['x']), float(attributes['y'])
        if not math.isfinite(x + y) or not (-180 <= x <= 180 and -90 <= y <= 90):
            raise ValueError(f'Invalid coordinates: {node}')
        bounds = [min(bounds[0], x), min(bounds[1], y), max(bounds[2], x), max(bounds[3], y)]
        digest.update(json.dumps([node, attributes], sort_keys=True, default=str).encode())
    total = 0.0
    for u, v, key, edge in sorted(graph.edges(keys=True, data=True)):
        geometry, length = edge.get('geometry'), edge.get('length')
        missing['geometry'] += geometry is None
        missing['length'] += length is None
        if geometry is None or geometry.geom_type != 'LineString' or geometry.is_empty or not geometry.is_valid:
            raise ValueError(f'Invalid or missing edge geometry: {u}, {v}, {key}')
        expected = line_length(geometry)
        if length is None or not math.isfinite(length) or length <= 0 or not math.isclose(length, expected, rel_tol=1e-8, abs_tol=1e-5):
            raise ValueError(f'Invalid/inconsistent geodesic length: {u}, {v}, {key}')
        for point, node in ((geometry.coords[0], u), (geometry.coords[-1], v)):
            if not np.allclose(point[:2], (graph.nodes[node]['x'], graph.nodes[node]['y']), atol=1e-7, rtol=0):
                raise ValueError(f'Geometry direction/endpoints disagree: {u}, {v}, {key}')
        su, sv, direction = edge['source_u'], edge['source_v'], edge['cycling_direction']
        endpoint_policy = manifest.get('access_policy_version', 1) == ACCESS_POLICY_VERSION
        allowed = decide(edge['osm_tags'], graph.nodes[su], graph.nodes[sv], allow_endpoint=endpoint_policy)
        if direction not in allowed.directions or (u, v) != ((su, sv) if direction == 1 else (sv, su)):
            raise ValueError(f'Prohibited or incorrectly directed cycling edge: {u}, {v}, {key}')
        if edge['oneway'] != (len(allowed.directions) == 1) or edge['access_basis'] != allowed.bases[allowed.directions.index(direction)]:
            raise ValueError('Cycling access/direction metadata disagrees with policy')
        if endpoint_policy and edge.get('access_scope') != ('endpoint' if direction in allowed.endpoint_directions else 'through'):
            raise ValueError('Cycling endpoint-access scope disagrees with policy')
        scope = edge.get('access_scope', 'through')
        scope_counts[scope] += 1
        scope_lengths[scope] += length
        if scope == 'through':
            through_nodes.update((u, v))
        if edge['cycling_edge_id'] in edge_ids:
            raise ValueError('Duplicate cycling edge identity')
        edge_ids.add(edge['cycling_edge_id'])
        ways.add(int(edge['osmid']))
        segments.setdefault(edge['source_segment_id'], length)
        total += length
        classes[edge.get('highway', 'unknown')] += 1
        bicycle[edge['osm_tags'].get('bicycle', 'unknown')] += 1
        access[edge['osm_tags'].get('access', 'unknown')] += 1
        directions['one_way_arcs' if edge['oneway'] else 'two_way_arcs'] += 1
        ambiguity.update(edge['ambiguities'])
        for field in ('bicycle', 'access', 'surface', 'maxspeed', 'name'):
            missing[field] += field not in edge['osm_tags']
        digest.update(json.dumps([u, v, key, {k: value.wkt if k == 'geometry' else value for k, value in edge.items()}],
                                 sort_keys=True, default=str).encode())
    weak = sorted(nx.weakly_connected_components(graph), key=len, reverse=True)
    strong = sorted(nx.strongly_connected_components(graph), key=len, reverse=True)
    through_graph = nx.subgraph_view(graph, filter_node=lambda node: node in through_nodes,
                                    filter_edge=lambda u, v, key: graph.edges[u, v, key].get('access_scope', 'through') == 'through')
    through_weak = sorted(nx.weakly_connected_components(through_graph), key=len, reverse=True)
    through_strong = sorted(nx.strongly_connected_components(through_graph), key=len, reverse=True)
    result = dict(schema_version=SCHEMA, provenance=manifest, nodes=graph.number_of_nodes(),
                  directed_edges=graph.number_of_edges(), unique_osm_ways=len(ways), physical_segments=len(segments),
                  directed_length_km=total / 1000, physical_length_km=sum(segments.values()) / 1000,
                  bounds=bounds, weak_components=len(weak), strong_components=len(strong),
                  largest_weak_nodes=len(weak[0]), largest_strong_nodes=len(strong[0]),
                  largest_weak_percent=100 * len(weak[0]) / len(graph), largest_strong_percent=100 * len(strong[0]) / len(graph),
                  disconnected_weak_components=len(weak) - 1, isolated_nodes=len(list(nx.isolates(graph))),
                  weak_component_sizes=dict(Counter(map(len, weak))), strong_component_sizes=dict(Counter(map(len, strong))),
                  highway_directed_edges=dict(classes), bicycle_tags_directed_edges=dict(bicycle),
                  general_access_directed_edges=dict(access), directions=dict(directions), missing_attributes=dict(missing),
                  ambiguous_directed_edges=sum(bool(e['ambiguities']) for _, _, e in graph.edges(data=True)),
                  ambiguity_flags_directed_edges=dict(ambiguity), graph_content_sha256=digest.hexdigest())
    result.update(access_scope_directed_edges=dict(scope_counts),
                  access_scope_directed_length_km={scope: length / 1000 for scope, length in scope_lengths.items()},
                  through_nodes=len(through_nodes), through_weak_components=len(through_weak),
                  through_strong_components=len(through_strong),
                  through_largest_weak_nodes=len(through_weak[0]) if through_weak else 0,
                  through_largest_strong_nodes=len(through_strong[0]) if through_strong else 0)
    if document is not None:
        if manifest['boundary_hash'] != boundary_hash(document):
            raise ValueError('Cached graph belongs to different municipal boundaries')
        cities = municipal_geometries(document)
        points = shapely.points([(attrs['x'], attrs['y']) for _, attrs in graph.nodes(data=True)])
        result['municipal_nodes'] = {city: int(shapely.covers(boundary, points).sum()) for city, boundary in cities.items()}
        result['nodes_outside_municipal_union'] = int((~shapely.covers(shapely.union_all(list(cities.values())), points)).sum())
        result['connectivity_probes'] = (connectivity_probes(through_graph, through_weak, through_strong)
                                         if through_nodes else dict(unavailable='No through-accessible nodes'))
        result['connectivity_probes']['access_scope'] = 'through_only'
    return result


def connectivity_probes(graph, weak, strong):
    node_ids = list(graph)
    xy = np.array(TO_METRES.transform(*np.array([(graph.nodes[n]['x'], graph.nodes[n]['y']) for n in node_ids]).T)).T
    tree = cKDTree(xy)
    weak_labels = {node: i for i, component in enumerate(weak) for node in component}
    strong_labels = {node: i for i, component in enumerate(strong) for node in component}
    probes = {}
    for name, (lon, lat) in PROBES.items():
        distance, index = tree.query(TO_METRES.transform(lon, lat))
        node = node_ids[int(index)]
        probes[name] = dict(node=node, snap_distance_m=float(distance),
                            weak_component=weak_labels[node], strong_component=strong_labels[node])
    comparisons = []
    for a, b in PROBE_PAIRS:
        start, end = probes[a], probes[b]
        close = max(start['snap_distance_m'], end['snap_distance_m']) <= 150
        comparisons.append(dict(start=a, end=b, both_within_150m=close,
                                same_weak_component=start['weak_component'] == end['weak_component'],
                                mutual_directed_reachability=close and start['strong_component'] == end['strong_component']))
    return dict(method='nearest eligible OSM nodes; component membership only; no shortest-path calculation',
                locations=probes, comparisons=comparisons)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('download', 'build', 'audit'))
    parser.add_argument('--rebuild', action='store_true', help='explicitly rebuild the selected cache')
    parser.add_argument('--fresh-osm', action='store_true', help='bypass OSMnx HTTP cache (download --rebuild only)')
    parser.add_argument('--refresh-boundaries', action='store_true', help='re-fetch municipal relations (download only)')
    parser.add_argument('--endpoint', default='https://overpass-api.de/api', help='Overpass API base URL (download only)')
    args = parser.parse_args()
    if (args.fresh_osm or args.refresh_boundaries) and args.command != 'download':
        parser.error('Network refresh flags are only supported by download')
    if args.fresh_osm and not args.rebuild:
        parser.error('--fresh-osm requires --rebuild')
    if args.command != 'download' and not BOUNDARIES.exists():
        parser.error('No local municipal boundaries; run download first')
    document = get_boundaries(refresh=args.refresh_boundaries)
    if args.command == 'download':
        graph = download(document, rebuild=args.rebuild, fresh=args.fresh_osm, endpoint=args.endpoint)
        print(json.dumps(dict(candidate_nodes=len(graph), source_segments=graph.number_of_edges(), path=str(CANDIDATES)), indent=2))
        return
    if args.command == 'build' and (args.rebuild or not GRAPH.exists()):
        raw = load_candidates()
        if metadata(raw)['boundary_hash'] != boundary_hash(document):
            raise ValueError('Candidate boundaries changed; download --rebuild first')
        graph = build_graph(raw)
        del raw
        fresh_report = audit(graph, document)
        # Validate the temporary serialized artifact before replacing any existing cache.
        pending = GRAPH.with_name('cycling_network.pending.graphml')
        try:
            save_graph(graph, pending)
            del graph
            graph = load_graph(pending)
            report = audit(graph, document)
            if report != fresh_report:
                raise ValueError('GraphML round trip changed graph content or validation results')
            os.replace(pending, GRAPH)
            report['serialization_roundtrip_verified'] = True
        finally:
            pending.unlink(missing_ok=True)
    else:
        graph = load_graph()
        report = audit(graph, document)
    write_json(REPORT, report)
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
