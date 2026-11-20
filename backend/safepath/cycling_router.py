"""Distance-only cycling routes from the explicit Step 3A cache; no API or downloads.

Python coordinates are (latitude, longitude) or {lat, lng}; GeoJSON is [lng, lat].
This baseline snaps to original OSM nodes, never across disconnected components.
"""
from __future__ import annotations

import gc
import json
import math
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from numbers import Real
from pathlib import Path
from threading import Lock
from time import perf_counter

import networkx as nx
import numpy as np
import scipy
from scipy import sparse
from scipy.sparse import csgraph
from scipy.spatial import cKDTree
from shapely.geometry import Point

from pipeline import cycling_network as network
from pipeline.cycling_access import decide

from .cycling_cache import load_graph

DEFAULT_MAX_SNAP_M = 150.0
BUILD_COMMANDS = ('cd backend; uv sync --extra pipeline; '
                  'uv run python -m pipeline.cycling_network download; '
                  'uv run python -m pipeline.cycling_network build --rebuild')


class CyclingError(ValueError):
    code = 'cycling_error'

    def __init__(self, message, *, details=None):
        super().__init__(message)
        self.details = details or {}


class InvalidCoordinates(CyclingError):
    code = 'invalid_coordinates'


class CyclingDataUnavailable(CyclingError):
    code = 'cycling_data_unavailable'


class CyclingCacheInvalid(CyclingError):
    code = 'cycling_cache_invalid'


class OutsideCyclingArea(CyclingError):
    code = 'outside_cycling_area'


class SnapTooFar(CyclingError):
    code = 'snap_too_far'


class DisconnectedCyclingNetwork(CyclingError):
    code = 'disconnected_cycling_network'


class NoDirectedCyclingRoute(CyclingError):
    code = 'no_directed_cycling_route'


@dataclass(frozen=True, slots=True)
class Coordinate:
    lat: float
    lng: float

    @classmethod
    def parse(cls, value):
        try:
            if isinstance(value, cls):
                lat, lng = value.lat, value.lng
            elif isinstance(value, dict):
                lat, lng = value['lat'], value['lng']
            else:
                lat, lng = value
            if any(isinstance(v, bool) or not isinstance(v, Real) or not math.isfinite(v) for v in (lat, lng)):
                raise ValueError
            if not (-90 <= lat <= 90 and -180 <= lng <= 180):
                raise ValueError
            return cls(float(lat), float(lng))
        except (ValueError, TypeError, KeyError) as exc:
            raise InvalidCoordinates('Use finite (latitude, longitude) coordinates, or {lat, lng}.') from exc

    def as_dict(self):
        return dict(lat=self.lat, lng=self.lng)


def oriented_geometry(geometry, start, end):
    """Orient real stored geometry; refuse gaps instead of inventing straight links."""
    if geometry is None or geometry.geom_type != 'LineString' or geometry.is_empty or not geometry.is_valid:
        raise CyclingCacheInvalid('Missing or invalid cycling edge geometry.')
    coords = list(geometry.coords)

    def same(a, b):
        return len(a) == 2 and all(math.isfinite(x) for x in a) and tuple(a) == tuple(b)

    if same(coords[0], start) and same(coords[-1], end):
        return coords
    if same(coords[-1], start) and same(coords[0], end):
        return coords[::-1]
    raise CyclingCacheInvalid('Cycling route geometry is discontinuous with its graph endpoints.')


def validate_snap_limit(value):
    if isinstance(value, bool) or not isinstance(value, Real) or not math.isfinite(value) or value < 0:
        raise InvalidCoordinates('max_snap_m must be a finite nonnegative distance in metres.')


@dataclass(frozen=True, slots=True)
class Edge:
    u: int
    v: int
    key: int
    length: float
    geometry: object
    identifier: str
    source_segment: str
    osm_way: int
    highway: str
    name: str | None
    access_basis: str
    ambiguities: tuple
    osm_tags: dict
    source_u: int
    source_v: int
    direction: int


class CyclingRouter:
    """Validate once, compile directed CSR once, reuse it for many distance queries.

    All parallel Edge records survive. Only the distance-search CSR chooses a minimum
    for each ordered node pair; reconstruction returns that exact Edge, never a sum.
    """

    def __init__(self, graph, boundary_document):
        started = perf_counter()
        try:
            self.validation = network.audit(graph, boundary_document)
            self.coverage = network.study_polygon(boundary_document)
        except Exception as exc:
            raise CyclingCacheInvalid(f'Cycling graph failed Step 3A validation: {exc}') from exc
        validated = perf_counter()
        self.node_ids = tuple(sorted(graph))
        self.node_index = {node: i for i, node in enumerate(self.node_ids)}
        self.node_attributes = {node: graph.nodes[node] for node in self.node_ids}
        self.lnglat = np.array([(graph.nodes[n]['x'], graph.nodes[n]['y']) for n in self.node_ids], dtype=float)
        self.xy = np.column_stack(network.TO_METRES.transform(self.lnglat[:, 0], self.lnglat[:, 1]))
        self.tree = cKDTree(self.xy)
        edges, tags_by_way, best = [], {}, {}
        for u, v, key, data in sorted(graph.edges(keys=True, data=True)):
            way = int(data['osmid'])
            tags = data['osm_tags']
            pooled = tags_by_way.setdefault(way, tags)
            if pooled == tags:
                tags = pooled
            edge = Edge(u, v, key, float(data['length']), data['geometry'], data['cycling_edge_id'],
                        data['source_segment_id'], way, data.get('highway', 'unknown'), data.get('name'),
                        data['access_basis'], tuple(data['ambiguities']), tags,
                        data['source_u'], data['source_v'], data['cycling_direction'])
            index = len(edges)
            edges.append(edge)
            pair = (self.node_index[u], self.node_index[v])
            previous = best.get(pair)
            if previous is None or (edge.length, edge.identifier, edge.key) < (
                    edges[previous].length, edges[previous].identifier, edges[previous].key):
                best[pair] = index
        self.edges = tuple(edges)
        self.edge_for_pair = best
        rows, columns = zip(*sorted(best), strict=True)
        weights = [edges[best[pair]].length for pair in sorted(best)]
        # Exactly one entry per pair: CSR duplicate summation cannot corrupt weights.
        self.csr = sparse.csr_matrix((weights, (rows, columns)), shape=(len(self.node_ids), len(self.node_ids)))
        self.csr.sort_indices()
        self.weak_components, self.weak_labels = csgraph.connected_components(self.csr, directed=True, connection='weak')
        self.statistics = dict(validation_seconds=validated - started, indexing_seconds=perf_counter() - validated,
                               nodes=len(self.node_ids), directed_edges=len(edges), csr_arcs=self.csr.nnz)
        self.cache_identity = None

    @classmethod
    def from_cache(cls, graph_path=network.GRAPH, boundaries_path=network.BOUNDARIES):
        graph_path, boundaries_path = Path(graph_path), Path(boundaries_path)
        before = cache_signature(graph_path, boundaries_path)
        started = perf_counter()
        try:
            document = json.loads(boundaries_path.read_text(encoding='utf-8'))
            graph = load_graph(graph_path)
            if network.metadata(graph).get('graph_kind') != 'cycling_riding':
                raise ValueError('Not a built Step 3A cycling graph')
        except Exception as exc:
            raise CyclingCacheInvalid(f'Cannot load the cycling cache: {exc}. Rebuild with: {BUILD_COMMANDS}') from exc
        loaded = perf_counter()
        router = cls(graph, document)
        # NetworkX cached views form reference cycles. Release the large XML-loader
        # graph after compilation rather than retaining it until a later GC cycle.
        del graph
        gc.collect()
        if cache_signature(graph_path, boundaries_path) != before:
            raise CyclingCacheInvalid('Cycling cache changed while loading; retry after the build completes.')
        router.cache_identity = dict(path=str(graph_path.resolve()), size_bytes=before[0], modified_ns=before[1],
                                     boundary_size_bytes=before[2], boundary_modified_ns=before[3])
        router.statistics.update(graph_loading_seconds=loaded - started, total_loading_seconds=perf_counter() - started)
        return router

    def snap(self, value, *, endpoint, max_snap_m):
        place = Coordinate.parse(value)
        if not self.coverage.covers(Point(place.lng, place.lat)):
            raise OutsideCyclingArea(f'{endpoint} is outside the buffered KWC cycling study area.')
        xy = network.TO_METRES.transform(place.lng, place.lat)
        distances, indices = self.tree.query(xy, k=min(8, len(self.node_ids)))
        candidates = sorted(zip(np.atleast_1d(distances), np.atleast_1d(indices)),
                            key=lambda item: (float(item[0]), self.node_ids[int(item[1])]))
        _, row = candidates[0]
        row = int(row)
        alternatives = []
        for projected, index in candidates:
            index = int(index)
            lon, lat = self.lnglat[index]
            distance = float(network.GEOD.inv(place.lng, place.lat, lon, lat)[2])
            if projected <= candidates[0][0] + 5 and distance <= max_snap_m:
                alternatives.append(dict(node_id=self.node_ids[index], lat=float(lat), lng=float(lon),
                                         distance_m=distance, weak_component=int(self.weak_labels[index])))
        lon, lat = self.lnglat[row]
        distance = float(network.GEOD.inv(place.lng, place.lat, lon, lat)[2])
        if distance > max_snap_m:
            raise SnapTooFar(f'{endpoint} is {distance:.1f} m from the nearest cycling node; maximum is {max_snap_m:g} m.',
                             details=dict(endpoint=endpoint, nearest_node_id=self.node_ids[row], distance_m=distance,
                                          max_snap_m=float(max_snap_m)))
        return row, dict(node_id=self.node_ids[row], lat=float(lat), lng=float(lon), distance_m=distance,
                         method='nearest_osm_node', nearby_node_candidates=alternatives[:4],
                         connector_access_verified=False)

    def route(self, origin, destination, *, max_snap_m=DEFAULT_MAX_SNAP_M):
        validate_snap_limit(max_snap_m)
        origin, destination = Coordinate.parse(origin), Coordinate.parse(destination)
        source, start = self.snap(origin, endpoint='Origin', max_snap_m=max_snap_m)
        target, end = self.snap(destination, endpoint='Destination', max_snap_m=max_snap_m)
        if self.weak_labels[source] != self.weak_labels[target]:
            raise DisconnectedCyclingNetwork('Nearest cycling nodes belong to disconnected components; no alternative snap or artificial link was used.',
                                             details=dict(snapped_origin=start, snapped_destination=end))
        if source == target:
            nodes = [source]
        else:
            distances, predecessors = csgraph.dijkstra(self.csr, directed=True, indices=source, return_predecessors=True)
            if not np.isfinite(distances[target]):
                raise NoDirectedCyclingRoute('These nodes share a weak component, but no cycling route exists in this direction.',
                                             details=dict(snapped_origin=start, snapped_destination=end))
            nodes = [target]
            while nodes[-1] != source:
                previous = int(predecessors[nodes[-1]])
                if previous < 0 or len(nodes) > len(self.node_ids):
                    raise CyclingCacheInvalid('Invalid cycling predecessor sequence.')
                nodes.append(previous)
            nodes.reverse()
        traversed = [self.edges[self.edge_for_pair[a, b]] for a, b in zip(nodes, nodes[1:])]
        coordinates, segments = [], []
        classifications = Counter()
        for edge in traversed:
            # Validate selected permissions as well as the once-per-cache graph audit.
            decision = decide(edge.osm_tags, self.node_attributes[edge.source_u], self.node_attributes[edge.source_v])
            if edge.direction not in decision.directions:
                raise CyclingCacheInvalid(f'Cycling permission changed for edge {edge.identifier}.')
            start_xy = self.lnglat[self.node_index[edge.u]]
            end_xy = self.lnglat[self.node_index[edge.v]]
            coords = oriented_geometry(edge.geometry, start_xy, end_xy)
            if coordinates and tuple(coordinates[-1]) != tuple(coords[0]):
                raise CyclingCacheInvalid('Route geometry is discontinuous; no connector was invented.')
            for coordinate in coords:
                pair = [float(coordinate[0]), float(coordinate[1])]
                if not coordinates or pair != coordinates[-1]:
                    coordinates.append(pair)
            classifications[edge.highway] += edge.length
            segments.append(dict(u=edge.u, v=edge.v, key=edge.key, cycling_edge_id=edge.identifier,
                                 source_segment_id=edge.source_segment, osm_way_id=edge.osm_way,
                                 length_m=edge.length, highway=edge.highway, name=edge.name,
                                 access_basis=edge.access_basis, ambiguities=list(edge.ambiguities),
                                 geometry=dict(type='LineString', coordinates=[list(c) for c in coords])))
        network_distance = sum(edge.length for edge in traversed)
        # Identical requested coordinates require no trip. Different coordinates that
        # snap to one node still report both unverified off-network distances.
        connectors = 0.0 if origin == destination else start['distance_m'] + end['distance_m']
        geometry = (dict(type='LineString', coordinates=coordinates) if traversed else
                    dict(type='Point', coordinates=self.lnglat[source].tolist()))
        return dict(schema_version=1, mode='cycling', objective='minimum_network_distance',
                    origin=origin.as_dict(), destination=destination.as_dict(), snapped_origin=start, snapped_destination=end,
                    network_distance_m=network_distance, connector_distance_m=connectors,
                    distance_m=network_distance + connectors, same_snapped_location=source == target,
                    node_ids=[self.node_ids[i] for i in nodes], edges=segments, edge_count=len(segments),
                    geometry=geometry, highway_distance_m=dict(classifications),
                    graph=dict(content_sha256=self.validation['graph_content_sha256'],
                               provenance=self.validation['provenance'], cache=self.cache_identity,
                               scipy_version=scipy.__version__, networkx_version=nx.__version__),
                    limitations=['Node snapping; off-network connectors are distances only, not verified cycling links.',
                                 'Nearest nodes may belong to different carriageways, levels or disconnected paths.',
                                 'OSM access assumptions apply; turn restrictions are not evaluated.'])


def cache_signature(graph_path, boundaries_path):
    try:
        graph, boundaries = Path(graph_path).stat(), Path(boundaries_path).stat()
        return graph.st_size, graph.st_mtime_ns, boundaries.st_size, boundaries.st_mtime_ns
    except OSError as exc:
        raise CyclingDataUnavailable(f'Cycling graph or boundaries unavailable. Build explicitly with: {BUILD_COMMANDS}') from exc


_cache_lock = Lock()


@lru_cache(maxsize=1)
def _cached_router(graph_path, boundaries_path, signature):
    return CyclingRouter.from_cache(graph_path, boundaries_path)


def get_cycling_router(graph_path=network.GRAPH, boundaries_path=network.BOUNDARIES):
    graph_path, boundaries_path = Path(graph_path).resolve(), Path(boundaries_path).resolve()
    with _cache_lock:
        return _cached_router(graph_path, boundaries_path, cache_signature(graph_path, boundaries_path))


def calculate_cycling_route(origin, destination, *, router=None, max_snap_m=DEFAULT_MAX_SNAP_M):
    # Reject malformed inputs before an expensive first cache load.
    origin, destination = Coordinate.parse(origin), Coordinate.parse(destination)
    validate_snap_limit(max_snap_m)
    return (router if router is not None else get_cycling_router()).route(origin, destination, max_snap_m=max_snap_m)
