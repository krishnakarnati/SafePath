"""Conservative cycling attribution from the existing walking snapshot, cached locally.

Only geometrically coincident walking/cycling paths transfer evidence. Nearby
parallel paths do not inherit lighting or business access. Proximity is evidence,
never a claim of illumination or direct business access.
"""
from __future__ import annotations

import hashlib
from datetime import timedelta
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile

import numpy as np
import orjson
import shapely
from scipy.sparse.csgraph import dijkstra

from .config import PROCESSED_DIR
from .router import _holiday_openings, at_elapsed, departure_info, local_time, moments, sun_times
from .store import _to_utm

CACHE = PROCESSED_DIR / 'cycling_temporal.npz'


@lru_cache(maxsize=32)
def temporal_departure(when, days):
    return departure_info(when, days_ahead=days)


class CyclingTemporal:
    def __init__(self, engine, store, lit, light_known, rows, pois, fractions):
        self.engine, self.store = engine, store
        self.lit = np.asarray(lit, dtype=float)
        self.light_known = np.asarray(light_known, dtype=bool)
        self.rows, self.pois = np.asarray(rows, dtype=int), np.asarray(pois, dtype=int)
        self.fractions = np.asarray(fractions, dtype=float)
        self.edge_rows = np.array([engine.router.node_index[e.u] for e in engine.router.edges])
        self.counts = np.bincount(self.rows, minlength=len(self.lit))
        self.link_order = np.argsort(self.rows, kind='stable')
        self.link_offsets = np.r_[0, np.cumsum(self.counts)]

    @classmethod
    def from_store(cls, engine, store, cache=CACHE):
        digest = hashlib.sha256()
        digest.update(Path(__file__).read_bytes())
        digest.update(str(engine.router.validation['graph_content_sha256']).encode())
        for array in (store.coords, store.coord_offsets, store.lit_fraction, store.links):
            digest.update(np.ascontiguousarray(array).tobytes())
        digest.update(orjson.dumps(store.pois))
        identity = digest.hexdigest()
        n = len(engine.router.edges)
        try:
            with np.load(cache, allow_pickle=False) as saved:
                if str(saved['identity']) != identity:
                    raise ValueError('Stale temporal attribution')
                arrays = [saved[k] for k in ('lit', 'known', 'rows', 'pois', 'fractions')]
                lit, known, rows, pois, fractions = arrays
                if (lit.shape != (n,) or known.shape != (n,) or rows.ndim != 1 or
                        rows.dtype.kind not in 'iu' or pois.dtype.kind not in 'iu' or
                        not (rows.shape == pois.shape == fractions.shape) or
                        np.any((rows < 0) | (rows >= n)) or np.any((pois < 0) | (pois >= len(store.pois))) or
                        not np.isfinite(lit).all() or np.any((lit < 0) | (lit > 1)) or
                        not np.isfinite(fractions).all() or np.any((fractions < 0) | (fractions > 1))):
                    raise ValueError('Invalid temporal attribution')
                return cls(engine, store, *arrays)
        except (OSError, ValueError, KeyError, EOFError, BadZipFile):
            pass
        arrays = cls.match(engine, store)
        # Cache failure must not make otherwise usable routing unavailable.
        try:
            cache = Path(cache)
            cache.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=cache.parent, suffix='.npz', delete=False) as temp:
                temporary = Path(temp.name)
                np.savez_compressed(temp, identity=identity, **dict(zip(
                    ('lit', 'known', 'rows', 'pois', 'fractions'), arrays, strict=True)))
            temporary.replace(cache)
        except OSError:
            if 'temporary' in locals():
                temporary.unlink(missing_ok=True)
        return cls(engine, store, *arrays)

    @staticmethod
    def match(engine, store):
        edges = engine.router.edges
        n = len(edges)
        lines = shapely.transform(np.array([e.geometry for e in edges], dtype=object), _to_utm, interleaved=False)
        # Compare five local positions, so a road crossing or parallel track cannot
        # borrow evidence merely because its midpoint is near a lit walking street.
        samples = [shapely.line_interpolate_point(lines, f, normalized=True) for f in (0, .25, .5, .75, 1)]
        pairs = store.segment_tree.query_nearest(samples[2], max_distance=3, all_matches=True)
        matched = np.full(n, -1, dtype=int)
        if pairs.size:
            cycle, walk = pairs
            walk_lines = store.segment_tree.geometries[walk]
            distances = np.maximum.reduce([shapely.distance(sample[cycle], walk_lines) for sample in samples])
            paths = {'cycleway', 'footway', 'path', 'pedestrian'}
            walking_highways = getattr(store, 'highway', None)
            for i in np.argsort(distances, kind='stable'):
                # A separate cycleway cannot borrow nearby carriageway evidence,
                # even when both geometries happen to be inside the 3 m tolerance.
                if walking_highways is not None and ((edges[cycle[i]].highway in paths) != (walking_highways[walk[i]] in paths)):
                    continue
                if distances[i] <= 3 and matched[cycle[i]] == -1:
                    matched[cycle[i]] = walk[i]
        lit = np.zeros(n)
        known = np.zeros(n, dtype=bool)
        same = matched >= 0
        lit[same] = np.clip(store.lit_fraction[matched[same]], 0, 1)
        known[same] = lit[same] > 0  # No poles recorded is NOT known darkness.
        for i, edge in enumerate(edges):
            tag = str(edge.osm_tags.get('lit', '')).lower()
            if tag in ('yes', 'no'):
                lit[i], known[i] = float(tag == 'yes'), True
        # Reuse the walking business associations, but award each POI to ONE
        # physical cycling edge (both legal travel directions may use that edge).
        linked = {}
        for walk, poi, _distance in store.links:
            poi = int(poi)
            if store.poi_kind[poi] == 'business':
                linked.setdefault(int(walk), set()).add(poi)
        choices = {}
        coordinates = np.array([[p['lng'], p['lat']] for p in store.pois]).reshape(-1, 2)
        points = shapely.points(np.column_stack(_to_utm(coordinates[:, 0], coordinates[:, 1])))
        for row in np.flatnonzero(same):
            edge = edges[row]
            physical = (min(edge.u, edge.v), max(edge.u, edge.v), edge.osm_way)
            for poi in sorted(linked.get(int(matched[row]), ())):
                distance = float(shapely.distance(points[poi], lines[row]))
                if distance > 20:
                    continue
                candidate = (distance, physical)
                if poi not in choices or candidate < choices[poi]:
                    choices[poi] = candidate
        rows, pois, fractions = [], [], []
        for row in np.flatnonzero(same):
            edge = edges[row]
            physical = (min(edge.u, edge.v), max(edge.u, edge.v), edge.osm_way)
            for poi in sorted(linked.get(int(matched[row]), ())):
                if poi in choices and physical == choices[poi][1]:
                    rows.append(row)
                    pois.append(poi)
                    fractions.append(float(shapely.line_locate_point(lines[row], points[poi], normalized=True)))
        return lit, known, np.asarray(rows, dtype=int), np.asarray(pois, dtype=int), np.asarray(fractions)

    def initial_times(self, baseline, distances=None):
        router = self.engine.router
        start = router.node_index[baseline['snapped_origin']['node_id']]
        if distances is None:
            distances = dijkstra(router.csr, directed=True, indices=start)
        eta = distances[self.edge_rows] / (self.engine.policy.cycling_speed_kmh / 3.6)
        eta[~np.isfinite(eta)] = 0  # Endpoint-only paths are corrected by actual-route refinement.
        # Origin connector only: the destination connector happens after all edges.
        origin_seconds = baseline['snapped_origin']['distance_m'] / self.engine.policy.connector_speed_mps
        return eta + origin_seconds

    def evaluate(self, departure, eta, indices=None):
        ids = np.arange(len(self.lit)) if indices is None else np.asarray(indices, dtype=int)
        duration = self.engine.times[ids]
        # Exact overlap with civil daylight, including rides crossing dawn/dusk.
        dep = temporal_departure(local_time(departure), max(2, int((eta + duration).max(initial=0) // 86400) + 1))
        daylight_s = np.zeros(len(ids))
        for start, end in dep.daylight:
            # Preserve exact full-daylight durations instead of subtracting large
            # elapsed values: cancellation can otherwise create tiny fake darkness.
            fully_daylight = (eta >= start) & (eta + duration <= end)
            daylight_s += np.where(fully_daylight, duration,
                np.maximum(0, np.minimum(eta + duration, end) - np.maximum(eta, start)))
        dark = np.clip(1 - np.divide(daylight_s, duration, out=np.ones(len(ids)), where=duration > 0), 0, 1)
        twilight_s = np.zeros(len(ids))
        for day in range(len(dep.daylight)):
            solar = sun_times(dep.when.date() + timedelta(days=day))
            for a, b in ((solar['dawn'], solar['sunrise']), (solar['sunset'], solar['dusk'])):
                start, end = a.timestamp() - dep.when.timestamp(), b.timestamp() - dep.when.timestamp()
                twilight_s += np.maximum(0, np.minimum(eta + duration, end) - np.maximum(eta, start))
        twilight = np.minimum(1 - dark, np.clip(np.divide(twilight_s, duration, out=np.zeros(len(ids)), where=duration > 0), 0, 1))
        slots, _ = moments(dep, eta + duration / 2)
        # Unknown coverage is neutral (0.5). Any positive lamp evidence improves
        # on neutral; an explicit OSM lit=no (known with zero coverage) stays 1.
        # Positive proximity never guarantees actual illumination.
        evidence_penalty = np.where(self.lit[ids] > 0, .5 * (1 - self.lit[ids]), 1.)
        light_penalty = dark * np.where(self.light_known[ids], evidence_penalty, .5)
        positions = {int(edge): row for row, edge in enumerate(ids)} if indices is not None else None
        if positions is None:
            links = np.arange(len(self.rows))
            link_rows = self.rows
        else:
            chunks = [self.link_order[self.link_offsets[row]:self.link_offsets[row + 1]] for row in positions]
            links = np.sort(np.concatenate(chunks)) if chunks else np.array([], dtype=int)
            link_rows = np.array([positions[int(self.rows[i])] for i in links], dtype=int)
        poi = self.pois[links]
        encounter = eta[link_rows] + duration[link_rows] * self.fractions[links]
        encounter_slots, _ = moments(dep, encounter)
        opened = self.store.poi_slots[poi, encounter_slots].copy()
        # Existing holiday-aware evaluator, including PH overrides and DST.
        _holiday_openings(self.store, dep, encounter, np.arange(len(poi)), poi, opened)
        opened &= self.store.poi_hours_known[poi]
        counts = np.bincount(link_rows, weights=opened, minlength=len(ids))
        signal = np.minimum(counts, 3) / 3
        return dict(ids=ids, dark=dark, twilight=twilight, lighting_penalty=light_penalty,
                    business_penalty=1 - signal, counts=counts, link_rows=link_rows, pois=poi,
                    opened=opened, encounter=encounter, departure=dep, slots=slots)

    @staticmethod
    def stress(base, preferences, evaluation):
        # Bounded convex combination, never negative; original static model and
        # distance weights remain unchanged when the two new controls are Off.
        light, business = .25 * preferences.lighting / 100, .20 * preferences.businesses / 100
        return (base + light * evaluation['lighting_penalty'] + business * evaluation['business_penalty']) / (1 + light * evaluation['dark'] + business)

    def route_times(self, route):
        ids = np.array([self.engine.index[e['u'], e['v'], e['key']] for e in route['edges']], dtype=int)
        origin = route['snapped_origin']['distance_m'] / self.engine.policy.connector_speed_mps
        eta = origin + np.r_[0, np.cumsum(self.engine.times[ids])[:-1]] if len(ids) else np.array([])
        return ids, eta

    def metrics(self, route, evaluation):
        ids = evaluation['ids']
        lengths = self.engine.lengths[ids]
        total = float(lengths.sum())
        def share(values):
            # Dot products and sums round differently: fully dark/lit can be 1+epsilon.
            return float(np.clip(np.dot(lengths, values) / total, 0., 1.)) if total else 0.
        # A business is counted only once, when actually open on the route.
        businesses = {int(poi) for poi, opened in zip(evaluation['pois'], evaluation['opened'], strict=True) if opened}
        unknown = {int(poi) for poi in evaluation['pois'] if not self.store.poi_hours_known[poi]}
        dep = evaluation['departure']
        arrival = at_elapsed(dep.when, route['duration_s'])
        return dict(departure_time=dep.when.isoformat(), arrival_time=arrival.isoformat(),
                    dark_share=share(evaluation['dark']), twilight_share=share(evaluation['twilight']),
                    daylight_share=share(1 - evaluation['dark'] - evaluation['twilight']), lighting_evidence_share=share(self.light_known[ids]),
                    streetlight_proximity_share=share(self.lit[ids]),
                    dark_streetlight_proximity_share=share(self.lit[ids] * evaluation['dark']),
                    expected_open_businesses=len(businesses), unknown_hours_businesses=len(unknown),
                    business_association_share=share(self.counts[ids] > 0),
                    unknown_lighting_share=share(~self.light_known[ids]),
                    time_basis='UTC elapsed riding time, Toronto daylight and weekly opening-hours snapshot; PH overrides honored.',
                    limitations=['Lighting proximity does not guarantee illumination. Unmatched/parallel paths have unknown coverage.',
                                 'Business proximity does not establish direct access. Unknown hours are never counted open.',
                                 'Opening hours use the existing 15-minute weekly model and may be outdated.',
                                 'Reported AADT and vehicle-speed evidence remain static; no hourly traffic forecast.',
                                 'Bounded iterative candidates are evaluated at their actual traversal times; not a globally optimal time-dependent search.'])
