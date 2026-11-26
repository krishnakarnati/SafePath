"""Compact comfort walks for matching: one alternative, without building three full routes.

Distance trees are reusable ETA estimates on the immutable walking graph. Each walk runs
only the comfort search (plus the router's building-lock refinements when necessary).
Completed walks, including peer baselines, are cached by exact time, weights and exclusions.
"""
from collections import OrderedDict
from threading import RLock
from time import monotonic

import numpy as np
from scipy.sparse import csgraph, csr_matrix

from . import router, scoring
from .config import AVOID_CLEARANCE_M, DEFAULT_WEIGHTS, FACTOR_KEYS, MAX_SNAP_DISTANCE_M, WALK_SPEED_MPS
from .store import project_points


class BuddyWalker:
    CACHE_SECONDS = 60
    MAX_WALKS = 128
    MAX_TREES = 12

    def __init__(self, store):
        self.store = store
        self.walks = OrderedDict()
        self.trees = OrderedDict()
        self.lock = RLock()
        self.reports = (store.report_penalty_night, store.report_penalty_day, store.recent)
        self.revision = 0

    def _tree(self, source):
        with self.lock:
            if source in self.trees:
                self.trees.move_to_end(source)
                return self.trees[source]
        graph = csr_matrix((np.maximum(self.store.length[self.store.graph_edge], 1e-6),
                            self.store.graph.indices, self.store.graph.indptr),
                           shape=self.store.graph.shape, copy=False)
        result = csgraph.dijkstra(graph, directed=True, indices=source, return_predecessors=True)
        with self.lock:
            self.trees[source] = result
            self.trees.move_to_end(source)
            while len(self.trees) > self.MAX_TREES:
                self.trees.popitem(last=False)
        return result

    def walk(self, start, end, when, weights, avoid):
        when = router.local_time(when)
        normalized = {k: float(weights.get(k, DEFAULT_WEIGHTS[k])) for k in FACTOR_KEYS}
        with self.lock:
            current = (self.store.report_penalty_night, self.store.report_penalty_day, self.store.recent)
            if any(a is not b for a, b in zip(current, self.reports)):
                self.reports = current
                self.walks.clear()
                self.revision += 1
            key = (tuple(start), tuple(end), when.timestamp(), tuple(normalized.items()),
                   tuple(sorted(tuple(p) for p in avoid)), self.revision)
            cached = self.walks.get(key)
            if cached and cached[0] > monotonic():
                self.walks.move_to_end(key)
                return cached[1]
            self.walks.pop(key, None)
        result = self._calculate(start, end, when, normalized, avoid)
        with self.lock:
            self.walks[key] = (monotonic() + self.CACHE_SECONDS, result)
            while len(self.walks) > self.MAX_WALKS:
                self.walks.popitem(last=False)
        return result

    def _calculate(self, start, end, when, weights, avoid):
        store = self.store
        try:
            source, start_distance = store.snap(*start)
            target, end_distance = store.snap(*end)
        except ValueError as exc:
            raise router.OutsideStudyArea('This place is outside the walking network.') from exc
        if max(start_distance, end_distance) > MAX_SNAP_DISTANCE_M:
            raise router.OutsideStudyArea('This place is outside the walking network.')
        blocked, avoid_xy = store.avoided_segments(avoid, AVOID_CLEARANCE_M)
        if len(avoid_xy):
            endpoints = np.vstack([store.node_xy[[source, target]], project_points([start, end])])
            if np.any(np.linalg.norm(endpoints[:, None] - avoid_xy[None, :], axis=2) <= AVOID_CLEARANCE_M):
                raise router.OutsideStudyArea('No shared route respects the excluded places.')
        if source == target:
            return dict(distance_m=0, duration_s=0,
                        geometry=[[float(store.node_lng[source]), float(store.node_lat[source])]], segments=[])
        distance, predecessors = self._tree(source)
        if predecessors[target] < 0:
            raise router.OutsideStudyArea('No walking route connects these two places.')
        fastest = [target]
        while fastest[-1] != source:
            fastest.append(int(predecessors[fastest[-1]]))
        fastest.reverse()
        bound = np.array([i for i, _ in router._path_segments(store, fastest)], dtype=int)
        if blocked[bound].any():
            bound = None
        dep = router.departure_info(when)
        state = router.segment_state(store, None, router.eta_estimate(store, distance), dep)
        costs = scoring.edge_costs(store.length, state.penalties, router._weights(weights, 'comfort'))
        nodes = router.route_around_buildings(store, source, target, costs,
                                             router.locked_estimate(store, distance, dep), dep,
                                             bound, blocked=blocked)
        geometry, segments, total = [], [], 0.0
        for index, reverse in router._path_segments(store, nodes):
            coords = store.segment_coords(index)
            coords = np.round(coords[::-1] if reverse else coords, 7).tolist()
            geometry.extend(coords if not geometry else coords[1:])
            length = float(store.length[index])
            total += length
            segments.append(dict(id=store.seg_id[index], coords=coords, length_m=round(length, 1)))
        return dict(distance_m=round(total, 1), duration_s=round(total / WALK_SPEED_MPS),
                    geometry=geometry, segments=segments)
