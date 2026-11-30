"""Distance-only cycling routes from the explicit Step 3A cache; no API or downloads.

Python coordinates are (latitude, longitude) or {lat, lng}; GeoJSON is [lng, lat].
This baseline snaps to original OSM nodes, never across disconnected components.
"""
from __future__ import annotations

import gc
import json
import math
from collections import Counter, defaultdict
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
from .cycling_runtime import fingerprint
from .cycling_runtime import read as read_runtime
from .cycling_runtime import write as write_runtime
from .cycling_storage import (
    EdgeTable,
    NodeAttributes,
    NodeIds,
    NodeIndex,
    PairIndex,
    edge_column,
    plain_ints,
    pool_tags,
)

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
    endpoint_only: bool


@dataclass(slots=True)
class RoutePath:
    origin: Coordinate
    destination: Coordinate
    start: dict
    end: dict
    nodes: list
    edges: list
    candidates: tuple
    same_location: bool
    start_row: int
    distances: np.ndarray | None


@dataclass(frozen=True)
class SearchGraph:
    csr: object
    weak: np.ndarray
    strong: np.ndarray
    successors: dict


def search_graph(csr):
    """Condense directed reachability once; never run a Dijkstra per snap pair."""
    _, weak = csgraph.connected_components(csr, directed=True, connection='weak')
    _, strong = csgraph.connected_components(csr, directed=True, connection='strong')
    rows = np.repeat(np.arange(csr.shape[0]), np.diff(csr.indptr))
    a, b = strong[rows], strong[csr.indices]
    different = a != b
    successors = defaultdict(set)
    for source, target in zip(a[different], b[different], strict=True):
        successors[int(source)].add(int(target))
    return SearchGraph(csr, weak, strong, dict(successors))


def distance_csr(best, edges, n):
    if not best:
        return sparse.csr_matrix((n, n), dtype=float)
    if isinstance(best, PairIndex):
        # Keys are already in sorted pair order: the same matrix as below without per-pair Python work.
        return sparse.csr_matrix((edge_column(edges, 'length')[best.values], (best.rows(), best.cols())), shape=(n, n))
    pairs = sorted(best)
    rows, columns = np.array(pairs, dtype=np.int32).T
    return sparse.csr_matrix(([edges[best[pair]].length for pair in pairs], (rows, columns)), shape=(n, n))


def best_pairs(row_u, row_v, endpoint_only, lengths, identifier, keys, n):
    """The cheapest edge per directed node pair, through and endpoint-only, as {a * n + b: edge index}.

    Ties break as they always have: shortest, then identifier, then key; the first edge wins. This is
    ``(length, identifier, key) < (...)`` with the identifier text only fetched when lengths tie.
    """
    best, endpoint_best = {}, {}
    for index, (a, b, endpoint) in enumerate(zip(row_u.tolist(), row_v.tolist(), endpoint_only, strict=True)):
        pair = a * n + b
        choices = endpoint_best if endpoint else best
        previous = choices.get(pair)
        if previous is None:
            choices[pair] = index
            continue
        length, other = lengths[index], lengths[previous]
        if length < other or (length == other and (identifier(index), keys[index]) < (identifier(previous), keys[previous])):
            choices[pair] = index
    return best, endpoint_best


class CyclingRouter:
    """Validate once, compile directed CSR once, reuse it for many distance queries.

    All parallel Edge records survive. Only the distance-search CSR chooses a minimum
    for each ordered node pair; reconstruction returns that exact Edge, never a sum.
    """

    def __init__(self, graph, boundary_document, *, _validated=None):
        started = perf_counter()
        try:
            if network.metadata(graph).get('access_policy_version') != network.ACCESS_POLICY_VERSION:
                raise ValueError('Old cache excludes endpoint-access streets; run python -m pipeline.cycling_network build --rebuild')
            # Only the checksummed local derivative may reuse its prior full audit.
            # Direct construction and GraphML cache misses still audit completely.
            self.validation = network.audit(graph, boundary_document) if _validated is None else _validated
            self.coverage = network.study_polygon(boundary_document)
        except Exception as exc:
            raise CyclingCacheInvalid(f'Cycling graph failed Step 3A validation: {exc}') from exc
        validated = perf_counter()
        # Compact storage (cycling_storage) holds the same values as one object per node/edge would.
        compact = getattr(graph, 'compact', None)
        if compact is not None:  # read straight into arrays from the runtime derivative
            self.lnglat = compact.lnglat
            self.node_ids, self.node_index = NodeIds(compact.ids), NodeIndex(compact.ids)
            self.node_attributes = NodeAttributes.from_templates(self.node_index, self.lnglat, compact.node_templates,
                                                                 compact.node_codes)
            n = len(compact.ids)
        else:
            ids = sorted(graph)
            self.lnglat = np.array([(graph.nodes[n]['x'], graph.nodes[n]['y']) for n in ids], dtype=float)
            id_array = plain_ints(ids)
            if id_array is not None:
                self.node_ids, self.node_index = NodeIds(id_array), NodeIndex(id_array)
                self.node_attributes = NodeAttributes(self.node_index, self.lnglat, (graph.nodes[n] for n in ids))
            else:
                self.node_ids = tuple(ids)
                self.node_index = {node: i for i, node in enumerate(ids)}
                self.node_attributes = {node: graph.nodes[node] for node in ids}
            n = len(ids)
            del ids
        self.xy = np.column_stack(network.TO_METRES.transform(self.lnglat[:, 0], self.lnglat[:, 1]))
        self.tree = cKDTree(self.xy)
        edges, rows, best, endpoint_best = (self._compact_edges(compact, n) if compact is not None
                                            else self._compile_edges(graph, n))
        self.edges = edges
        self.edge_for_pair = PairIndex.from_dict(best, n)
        # Exactly one entry per pair: CSR duplicate summation cannot corrupt weights.
        self.csr = distance_csr(self.edge_for_pair, edges, len(self.node_ids))
        self.csr.sort_indices()
        self.public_incident = (self.csr.getnnz(axis=0) + self.csr.getnnz(axis=1)) > 0
        base = self.csr.tocoo(copy=False)
        self.base_arcs = (base.row.copy(), base.col.copy(), base.data.copy())
        for array in self.base_arcs:
            array.flags.writeable = False
        self.search = search_graph(self.csr)
        self.weak_labels = self.search.weak
        self.weak_components = len(np.unique(self.weak_labels))
        self.endpoint_best = PairIndex.from_dict(endpoint_best, n)
        del best, endpoint_best
        endpoint_csr = distance_csr(self.endpoint_best, edges, len(self.node_ids))
        _, self.endpoint_labels = csgraph.connected_components(endpoint_csr, directed=True, connection='weak')
        zones, zone_nodes = defaultdict(list), defaultdict(set)
        for (u, v), index in self.endpoint_best.items():
            zone = int(self.endpoint_labels[u])
            zones[zone].append(index)
            zone_nodes[zone].update((u, v))
        self.endpoint_zones = dict(zones)
        self.endpoint_zone_nodes = dict(zone_nodes)
        self.endpoint_zone_arcs = {}
        self.endpoint_zone_rows = {}
        row_u, row_v = rows
        lengths = edge_column(edges, 'length')
        for zone, indices in zones.items():
            self.endpoint_zone_arcs[zone] = (
                np.array(row_u[indices], dtype=self.csr.indices.dtype),
                np.array(row_v[indices], dtype=self.csr.indices.dtype),
                np.array(lengths[indices], dtype=float))
            self.endpoint_zone_rows[zone] = np.array(sorted(zone_nodes[zone]), dtype=self.csr.indices.dtype)
        self.statistics = dict(validation_seconds=validated - started, indexing_seconds=perf_counter() - validated,
                               nodes=len(self.node_ids), directed_edges=len(edges), csr_arcs=self.csr.nnz)
        self.cache_identity = None

    def _compile_edges(self, graph, n):
        """Every directed edge, in (u, v, key) order, and the cheapest edge per node pair (through and endpoint)."""
        fields = {name: [] for name in ('u', 'v', 'key', 'length', 'identifier', 'source_segment', 'osm_way', 'highway',
                                        'name', 'access_basis', 'ambiguities', 'source_u', 'source_v', 'direction',
                                        'endpoint_only')}
        tags, tag_codes, tag_code_of, tags_by_way, geometries = [], [], {}, {}, []
        for u, v, key, data in sorted(graph.edges(keys=True, data=True)):
            way = int(data['osmid'])
            edge_tags = data['osm_tags']
            pooled = tags_by_way.setdefault(way, edge_tags)
            if pooled == edge_tags:
                edge_tags = pooled
            code = tag_code_of.get(id(edge_tags))
            if code is None:
                code = tag_code_of[id(edge_tags)] = len(tags)
                tags.append(edge_tags)
            tag_codes.append(code)
            geometries.append(data['geometry'])
            for name, value in (('u', u), ('v', v), ('key', key), ('length', float(data['length'])),
                                ('identifier', data['cycling_edge_id']), ('source_segment', data['source_segment_id']),
                                ('osm_way', way), ('highway', data.get('highway', 'unknown')), ('name', data.get('name')),
                                ('access_basis', data['access_basis']), ('ambiguities', tuple(data['ambiguities'])),
                                ('source_u', data['source_u']), ('source_v', data['source_v']),
                                ('direction', data['cycling_direction']),
                                ('endpoint_only', data['access_scope'] == 'endpoint')):
                fields[name].append(value)
        del tags_by_way, tag_code_of
        edges = EdgeTable(Edge, fields, tags, tag_codes, geometries)
        del geometries
        if isinstance(self.node_index, NodeIndex):
            row_u, row_v = self.node_index.rows(edges.column('u')), self.node_index.rows(edges.column('v'))
        else:
            row_u = np.array([self.node_index[u] for u in fields['u']], dtype=np.int64)
            row_v = np.array([self.node_index[v] for v in fields['v']], dtype=np.int64)
        best, endpoint_best = best_pairs(row_u, row_v, fields['endpoint_only'], fields['length'],
                                         fields['identifier'].__getitem__, fields['key'], n)
        return edges, (row_u, row_v), best, endpoint_best

    def _compact_edges(self, compact, n):
        """The same as _compile_edges, from a runtime graph already read into arrays."""
        tags, tag_codes = pool_tags(compact.ints['osm_way'], compact.tag_codes, compact.tags)
        edges = EdgeTable.from_columns(Edge, compact.ints, compact.length, compact.endpoint_only, compact.text,
                                       compact.shared, tags, tag_codes, compact.coords, compact.coord_offsets,
                                       compact.special_geometries)
        row_u, row_v = self.node_index.rows(edges.column('u')), self.node_index.rows(edges.column('v'))
        best, endpoint_best = best_pairs(row_u, row_v, edges.endpoint_only.tolist(), edges.length.tolist(),
                                         edges.identifier, edges.column('key').tolist(), n)
        return edges, (row_u, row_v), best, endpoint_best

    @classmethod
    def from_cache(cls, graph_path=network.GRAPH, boundaries_path=network.BOUNDARIES, *, full_audit=False):
        graph_path, boundaries_path = Path(graph_path), Path(boundaries_path)
        before = cache_signature(graph_path, boundaries_path)
        started = perf_counter()
        try:
            document = json.loads(boundaries_path.read_text(encoding='utf-8'))
            identity = fingerprint(graph_path, boundaries_path)
            cached = None if full_audit else read_runtime(graph_path, identity)
            graph, validation = cached if cached is not None else (load_graph(graph_path), None)
            if network.metadata(graph).get('graph_kind') != 'cycling_riding':
                raise ValueError('Not a built Step 3A cycling graph')
        except Exception as exc:
            raise CyclingCacheInvalid(f'Cannot load the cycling cache: {exc}. Rebuild with: {BUILD_COMMANDS}') from exc
        loaded = perf_counter()
        router = cls(graph, document, _validated=validation)
        cache_hit = cached is not None
        del cached
        compiled = perf_counter()
        cache_warning = None
        if not cache_hit:
            if cache_signature(graph_path, boundaries_path) != before:
                raise CyclingCacheInvalid('Cycling cache changed while loading; retry after the build completes.')
            try:
                write_runtime(graph_path, identity, graph, router.validation)
            except OSError as exc:
                # Read-only deployments can still route using their authoritative graph.
                cache_warning = str(exc)
        # NetworkX cached views form reference cycles. Release the large XML-loader
        # graph after compilation rather than retaining it until a later GC cycle.
        del graph
        gc.collect()
        if cache_signature(graph_path, boundaries_path) != before:
            raise CyclingCacheInvalid('Cycling cache changed while loading; retry after the build completes.')
        router.cache_identity = dict(path=str(graph_path.resolve()), size_bytes=before[0], modified_ns=before[1],
                                     boundary_size_bytes=before[2], boundary_modified_ns=before[3])
        router.statistics.update(graph_loading_seconds=loaded - started, total_loading_seconds=perf_counter() - started,
                                 runtime_cache_hit=cache_hit, runtime_cache_write_warning=cache_warning,
                                 runtime_cache_write_seconds=perf_counter() - compiled if not cache_hit else 0)
        return router

    def _snap_candidates(self, value, *, endpoint, max_snap_m):
        validate_snap_limit(max_snap_m)
        place = Coordinate.parse(value)
        if not self.coverage.covers(Point(place.lng, place.lat)):
            raise OutsideCyclingArea(f'{endpoint} is outside the buffered KWC cycling study area.',
                                     details=dict(endpoint=endpoint))
        xy = network.TO_METRES.transform(place.lng, place.lat)
        # UTM is only a spatial prefilter; the final radius/ranking is geodesic.
        _, nearest = self.tree.query(xy)
        indices = sorted(set(self.tree.query_ball_point(xy, max_snap_m * 1.01 + .01)) | {int(nearest)})
        positions = self.lnglat[indices]
        distances = network.GEOD.inv(np.full(len(indices), place.lng), np.full(len(indices), place.lat),
                                     positions[:, 0], positions[:, 1])[2]
        candidates = sorted(((int(row), float(distance)) for row, distance in zip(indices, distances, strict=True)),
                            key=lambda item: (item[1], self.node_ids[item[0]]))
        row, distance = candidates[0]
        if distance > max_snap_m:
            raise SnapTooFar(f'{endpoint} is {distance:.1f} m from the nearest cycling node; maximum is {max_snap_m:g} m.',
                             details=dict(endpoint=endpoint, nearest_node_id=self.node_ids[row], distance_m=distance,
                                          max_snap_m=float(max_snap_m)))
        return [(row, distance) for row, distance in candidates if distance <= max_snap_m]

    def _snap_record(self, selected, candidates):
        row, distance = selected
        lon, lat = self.lnglat[row]
        alternatives = [dict(node_id=self.node_ids[i], lat=float(self.lnglat[i, 1]), lng=float(self.lnglat[i, 0]),
                             distance_m=d, weak_component=int(self.weak_labels[i])) for i, d in candidates[:4]]
        fallback = row != candidates[0][0]
        return dict(node_id=self.node_ids[row], lat=float(lat), lng=float(lon), distance_m=distance,
                    method='reachable_osm_node' if fallback else 'nearest_osm_node',
                    fallback_used=fallback, nearest_node_id=self.node_ids[candidates[0][0]],
                    nearest_distance_m=candidates[0][1], candidate_count=len(candidates),
                    nearby_node_candidates=alternatives, connector_access_verified=False)

    def snap(self, value, *, endpoint, max_snap_m):
        candidates = self._snap_candidates(value, endpoint=endpoint, max_snap_m=max_snap_m)
        return candidates[0][0], self._snap_record(candidates[0], candidates)

    def _endpoint_search(self, source, target):
        """Only a restricted prefix and suffix may connect to the through network.

        The extra layers represent travel states at the SAME mapped nodes, never
        geographic links. No transition permits re-entering the origin zone after
        using public roads or leaving the destination zone after entering it.
        A junction with ANY public incident edge is a public endpoint, not an
        interior access point, even when that edge is one-way in the other direction.
        """
        n = len(self.node_ids)
        origin_zone, destination_zone = int(self.endpoint_labels[source]), int(self.endpoint_labels[target])
        origin_nodes = self.endpoint_zone_nodes.get(origin_zone, set()) if not self.public_incident[source] else set()
        destination_nodes = self.endpoint_zone_nodes.get(destination_zone, set()) if not self.public_incident[target] else set()
        if not origin_nodes and not destination_nodes:
            return self.search, origin_nodes, destination_nodes
        rows, cols, weights = ([array] for array in self.base_arcs)
        for zone, nodes, layer, entering in ((origin_zone, origin_nodes, 1, False),
                                            (destination_zone, destination_nodes, 2, True)):
            if not nodes:
                continue
            u, v, lengths = self.endpoint_zone_arcs[zone]
            rows.append(layer * n + u)
            cols.append(layer * n + v)
            weights.append(lengths)
            portals = self.endpoint_zone_rows[zone]
            a, b = (portals, layer * n + portals) if entering else (layer * n + portals, portals)
            rows.append(a)
            cols.append(b)
            weights.append(np.zeros(len(portals)))  # Same-node state changes, not physical edges.
        matrix = sparse.csr_matrix((np.concatenate(weights), (np.concatenate(rows), np.concatenate(cols))),
                                   shape=(3 * n, 3 * n))
        return search_graph(matrix), origin_nodes, destination_nodes

    def _select_snaps(self, starts, ends, *, paths=None):
        search, origin_nodes, destination_nodes = self._endpoint_search(starts[0][0], ends[0][0])
        n = len(self.node_ids)

        def state(row, destination=False):
            # A fallback may select a public junction even when the original
            # nearest node was restricted-only. It must enter the through layer.
            if self.public_incident[row]:
                return row
            return row + (2 * n if row in destination_nodes else 0) if destination else row + (n if row in origin_nodes else 0)

        if starts[0][0] == ends[0][0]:
            return starts[0], ends[0], search, state(starts[0][0]), state(ends[0][0], True)

        def representatives(candidates, destination=False):
            # Within one SCC all nodes have the same reachability. Two nearest
            # representatives preserve the best distinct-node pair without NxN trees.
            counts, selected = Counter(), []
            for candidate in candidates:
                component = int(search.strong[state(candidate[0], destination)])
                if counts[component] < 2:
                    counts[component] += 1
                    selected.append(candidate)
            return selected

        memo, feasible = {}, []
        same_weak = search.weak[state(starts[0][0])] == search.weak[state(ends[0][0], True)]
        destinations = representatives(ends, True)
        for a in representatives(starts):
            source = state(a[0])
            component = int(search.strong[source])
            if component not in memo:
                reached, pending = {component}, [component]
                while pending:
                    for next_component in search.successors.get(pending.pop(), ()):
                        if next_component not in reached:
                            reached.add(next_component)
                            pending.append(next_component)
                memo[component] = reached
            for b in destinations:
                if a[0] == b[0]:
                    continue  # Never make a failed nonzero trip succeed by collapsing both snaps.
                if a[0] == ends[0][0] and b[0] == starts[0][0]:
                    continue  # Nor by reversing the requested trip's two endpoints.
                target = state(b[0], True)
                if search.weak[source] != search.weak[target]:
                    continue
                same_weak = True
                if int(search.strong[target]) not in memo[component]:
                    continue
                rank = (a[1] + b[1], max(a[1], b[1]), a[1], self.node_ids[a[0]], self.node_ids[b[0]])
                feasible.append((rank, a, b, source, target))
        if not feasible:
            details = dict(snapped_origin=self._snap_record(starts[0], starts),
                           snapped_destination=self._snap_record(ends[0], ends))
            if same_weak:
                raise NoDirectedCyclingRoute('No candidate pair within max_snap_m has a cycling route in this direction.', details=details)
            raise DisconnectedCyclingNetwork('No candidate pair within max_snap_m connects through the cycling network.', details=details)
        # Prefer changing just one endpoint whenever its other nearest endpoint
        # participates in a reachable pair. Never move a good origin merely to
        # shorten a destination fallback (or vice versa).
        anchored = [pair for pair in feasible if pair[1] == starts[0] or pair[2] == ends[0]]
        if anchored:
            feasible = anchored
        feasible.sort(key=lambda pair: pair[0])
        best = feasible[0]
        if best[1] == starts[0]:
            feasible = [pair for pair in feasible if pair[1] == starts[0]]
        if best[2] == ends[0]:
            feasible = [pair for pair in feasible if pair[2] == ends[0]]
        # Preserve an already reachable nearest pair. For fallback only, compare
        # actual directed network costs among up to eight close alternatives.
        # A 25 m extra-snap budget prevents shortening a route by moving its ends
        # far along the road. SCC representatives bound work on dense fragments.
        if best[1] != starts[0] or best[2] != ends[0]:
            paths = {} if paths is None else paths
            ranked = []
            for pair in feasible[:8]:
                rank, a, b, source, target = pair
                if rank[0] > best[0][0] + 25:
                    continue
                if source not in paths:
                    paths[source] = csgraph.dijkstra(search.csr, directed=True, indices=source,
                                                     return_predecessors=True)
                total = float(paths[source][0][target]) + rank[0]
                ranked.append(((total, rank), pair))
            best = min(ranked, key=lambda item: item[0])[1]
        _, start, end, source, target = best
        return start, end, search, source, target

    def find_path(self, origin, destination, *, max_snap_m=DEFAULT_MAX_SNAP_M, candidates=None):
        validate_snap_limit(max_snap_m)
        origin, destination = Coordinate.parse(origin), Coordinate.parse(destination)
        if candidates is None:
            starts = self._snap_candidates(origin, endpoint='Origin', max_snap_m=max_snap_m)
            ends = self._snap_candidates(destination, endpoint='Destination', max_snap_m=max_snap_m)
        else:
            starts, ends = candidates
        paths = {}
        selected_start, selected_end, search, source, target = self._select_snaps(starts, ends, paths=paths)
        start, end = self._snap_record(selected_start, starts), self._snap_record(selected_end, ends)
        n = len(self.node_ids)
        distances = None
        if selected_start[0] == selected_end[0]:
            nodes, traversed = [selected_start[0]], []
        else:
            selected_path = paths.get(source)
            if selected_path is None:
                selected_path = csgraph.dijkstra(search.csr, directed=True, indices=source, return_predecessors=True)
            distances, predecessors = selected_path
            if not np.isfinite(distances[target]):
                raise NoDirectedCyclingRoute('These nodes share a weak component, but no cycling route exists in this direction.',
                                             details=dict(snapped_origin=start, snapped_destination=end))
            nodes = [target]
            while nodes[-1] != source:
                previous = int(predecessors[nodes[-1]])
                if previous < 0 or len(nodes) > search.csr.shape[0]:
                    raise CyclingCacheInvalid('Invalid cycling predecessor sequence.')
                nodes.append(previous)
            nodes.reverse()
            states, nodes, traversed = nodes, [selected_start[0]], []
            for a, b in zip(states, states[1:]):
                if a // n != b // n:
                    if a % n != b % n:
                        raise CyclingCacheInvalid('Invalid geographic transition in endpoint-access routing.')
                    continue
                lookup = self.edge_for_pair if a // n == 0 else self.endpoint_best
                traversed.append(self.edges[lookup[a % n, b % n]])
                nodes.append(b % n)
        return RoutePath(origin, destination, start, end, nodes, traversed, (starts, ends),
                         selected_start[0] == selected_end[0], selected_start[0],
                         distances if search.csr is self.csr else None)

    def route(self, origin, destination, *, max_snap_m=DEFAULT_MAX_SNAP_M):
        return self.render_path(self.find_path(origin, destination, max_snap_m=max_snap_m))

    def render_path(self, path):
        """Build the unchanged public response only for distinct candidate paths."""
        origin, destination, start, end = path.origin, path.destination, path.start, path.end
        nodes, traversed = path.nodes, path.edges
        coordinates, segments = [], []
        classifications = Counter()
        for edge in traversed:
            # Validate selected permissions as well as the once-per-cache graph audit.
            decision = decide(edge.osm_tags, self.node_attributes[edge.source_u], self.node_attributes[edge.source_v], allow_endpoint=True)
            if edge.direction not in decision.directions or edge.endpoint_only != (edge.direction in decision.endpoint_directions):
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
                                 access_scope='endpoint' if edge.endpoint_only else 'through',
                                 access_basis=edge.access_basis, ambiguities=list(edge.ambiguities),
                                 geometry=dict(type='LineString', coordinates=[list(c) for c in coords])))
        network_distance = sum(edge.length for edge in traversed)
        # Identical requested coordinates require no trip. Different coordinates that
        # snap to one node still report both unverified off-network distances.
        connectors = 0.0 if origin == destination else start['distance_m'] + end['distance_m']
        geometry = (dict(type='LineString', coordinates=coordinates) if traversed else
                    dict(type='Point', coordinates=self.lnglat[path.start_row].tolist()))
        return dict(schema_version=1, mode='cycling', objective='minimum_network_distance',
                    origin=origin.as_dict(), destination=destination.as_dict(), snapped_origin=start, snapped_destination=end,
                    network_distance_m=network_distance, connector_distance_m=connectors,
                    distance_m=network_distance + connectors, same_snapped_location=path.same_location,
                    snapping_fallback_used=start['fallback_used'] or end['fallback_used'],
                    endpoint_access_used=any(edge.endpoint_only for edge in traversed),
                    node_ids=[self.node_ids[i] for i in nodes], edges=segments, edge_count=len(segments),
                    geometry=geometry, highway_distance_m=dict(classifications),
                    graph=dict(content_sha256=self.validation['graph_content_sha256'],
                               provenance=self.validation['provenance'], cache=self.cache_identity,
                               scipy_version=scipy.__version__, networkx_version=nx.__version__),
                    limitations=['Reachability-aware node snapping; off-network connectors are not verified cycling links.',
                                 'Candidate nodes may be on different carriageways or levels; fallback snaps are disclosed.',
                                 'Endpoint customer/delivery access remains subject to site conditions and trip purpose.',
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
