"""Three backend cycling alternatives using existing route reconstruction/access.

The shared distance router is never mutated. Request-local views substitute only
computed costs and exact parallel-edge choices; snapping stays fixed to Fastest.
"""
from __future__ import annotations

from collections import Counter
from functools import lru_cache
from pathlib import Path
from threading import Lock
from time import perf_counter
from types import SimpleNamespace

import numpy as np
import orjson
from scipy import sparse

from . import cycling_attributes as roads
from . import cycling_facilities as facilities
from .computation import checkpoint
from .cycling_comfort_model import (
    DEFAULT_POLICY,
    CyclingComfortPolicy,
    CyclingPreferences,
    edge_components,
    stress_components,
)
from .cycling_router import (
    DEFAULT_MAX_SNAP_M,
    CyclingCacheInvalid,
    CyclingDataUnavailable,
    CyclingRouter,
    get_cycling_router,
)

LABELS = dict(fastest='Fastest', balanced='Balanced', comfort='Most comfortable')


class PairChoices:
    def __init__(self, lookup, selected):
        self.lookup, self.selected = lookup, selected

    def __getitem__(self, pair):
        return int(self.selected[self.lookup[pair]])


class PairGroups:
    """Precompiled unique directed pairs, retaining all exact parallel candidates."""

    def __init__(self, router, endpoint):
        eligible = [i for i, e in enumerate(router.edges) if e.endpoint_only == endpoint]
        # Match distance-router ties by identifier, not incidental source key order.
        eligible.sort(key=lambda i: (router.edges[i].u, router.edges[i].v,
                                     router.edges[i].identifier, router.edges[i].key))
        self.indices = np.array(eligible, dtype=np.int64)
        self.positions = np.arange(len(eligible), dtype=np.int64)
        pairs = [(router.node_index[router.edges[i].u], router.node_index[router.edges[i].v]) for i in self.indices]
        self.starts = np.array([i for i, pair in enumerate(pairs) if i == 0 or pair != pairs[i - 1]], dtype=np.int64)
        unique = [pairs[i] for i in self.starts]
        self.rows = np.array([u for u, _ in unique], dtype=router.csr.indices.dtype)
        self.cols = np.array([v for _, v in unique], dtype=router.csr.indices.dtype)
        self.lookup = {pair: i for i, pair in enumerate(unique)}
        self.counts = np.diff(np.r_[self.starts, len(pairs)]) if pairs else np.array([], dtype=int)

    def choose(self, costs):
        if not len(self.indices):
            return np.array([], dtype=float), PairChoices(self.lookup, self.indices)
        values = costs[self.indices]
        minimum = np.minimum.reduceat(values, self.starts)
        positions = np.minimum.reduceat(np.where(values == np.repeat(minimum, self.counts),
                                                 self.positions, len(self.indices)), self.starts)
        return minimum, PairChoices(self.lookup, self.indices[positions])


class WeightedRouterView(CyclingRouter):
    """Request-local cost view; inherits legal-access handling and route rendering."""

    def __init__(self, engine, costs, baseline):
        self.__dict__.update(engine.router.__dict__)
        values, self.edge_for_pair = engine.through.choose(costs)
        endpoint_values, self.endpoint_best = engine.endpoint.choose(costs)
        self.base_arcs = (engine.through.rows, engine.through.cols, values)
        self.csr = sparse.csr_matrix((values, (engine.through.rows, engine.through.cols)),
                                     shape=engine.router.csr.shape)
        self.search = SimpleNamespace(csr=self.csr)
        self.endpoint_zone_arcs = {zone: (u, v, endpoint_values[engine.zone_groups[zone]])
                                   for zone, (u, v, _) in engine.router.endpoint_zone_arcs.items()}
        self.fixed_start = self.node_index[baseline['snapped_origin']['node_id']]
        self.fixed_end = self.node_index[baseline['snapped_destination']['node_id']]

    def _select_snaps(self, starts, ends, *, paths=None):
        start = next(c for c in starts if c[0] == self.fixed_start)
        end = next(c for c in ends if c[0] == self.fixed_end)
        search, origin_nodes, destination_nodes = self._endpoint_search(self.fixed_start, self.fixed_end)
        n = len(self.node_ids)
        source = self.fixed_start + (n if self.fixed_start in origin_nodes else 0)
        target = self.fixed_end + (2 * n if self.fixed_end in destination_nodes else 0)
        return start, end, search, source, target


class CyclingComfortRouter:
    """Immutable reusable numeric components; SQLite is closed before routing."""

    def __init__(self, router, attribute_rows, *, policy=DEFAULT_POLICY, _components=None):
        self.temporal = None
        self.router = router
        self.policy = CyclingComfortPolicy.model_validate(policy)
        self.through, self.endpoint = PairGroups(router, False), PairGroups(router, True)
        self.zone_groups = {zone: np.array([self.endpoint.lookup[int(u), int(v)] for u, v in zip(rows, cols)], dtype=int)
                            for zone, (rows, cols, _) in router.endpoint_zone_arcs.items()}
        self.lengths = np.array([e.length for e in router.edges], dtype=float)
        self.times = self.lengths / (self.policy.cycling_speed_kmh / 3.6)
        if _components is not None:
            self.components = _components
        else:
            self.components = {}
            for i, (edge, (road, infrastructure)) in enumerate(zip(router.edges, attribute_rows, strict=True)):
                values = edge_components(edge, road, infrastructure)
                if not self.components:
                    self.components = {key: np.empty(len(router.edges), dtype=float) for key in values}
                for key, value in values.items():
                    if not np.isfinite(value):
                        raise CyclingCacheInvalid(f'Nonfinite cycling component {key} on {edge.identifier}')
                    self.components[key][i] = value
        self.index = {(e.u, e.v, e.key): i for i, e in enumerate(router.edges)}
        for array in (self.lengths, self.times, *self.components.values()):
            array.flags.writeable = False

    @classmethod
    def from_caches(cls, router, *, policy=DEFAULT_POLICY):
        from . import cycling_comfort_model as model
        from .array_cache import read_arrays, write_arrays
        from .cycling_runtime import digest
        def stream(road_cache, infrastructure_cache):
            query = 'SELECT u,v,edge_key,attributes FROM edges ORDER BY u,v,edge_key'
            for road, infra in zip(road_cache.connection.execute(query), infrastructure_cache.connection.execute(query), strict=True):
                if road[:3] != infra[:3]:
                    raise CyclingCacheInvalid('Cycling attribute caches disagree on exact edge keys')
                yield road[:3], (orjson.loads(road[3]), orjson.loads(infra[3]))

        with roads.CyclingRoadAttributes(router) as road_cache, facilities.CyclingInfrastructureAttributes(router) as infra_cache:
            # The authoritative cache constructors above still validate sources and edge counts.
            # A derivative only skips repeated JSON parsing/component calculation.
            identity = None
            path = Path(roads.CACHE).with_name('comfort_components.npz')
            try:
                identity = dict(schema=1, graph=router.validation['graph_content_sha256'],
                                road=digest(roads.CACHE), infrastructure=digest(facilities.CACHE),
                                code=[digest(__file__), digest(model.__file__), digest(roads.__file__),
                                      digest(facilities.__file__)])
            except OSError:
                pass  # Injected/in-memory caches and read-only environments remain supported.
            names = tuple(edge_components(router.edges[0], {}, {})) if router.edges else ()
            if identity is not None:
                components = read_arrays(path, identity, names, len(router.edges))
                if components is not None:
                    return cls(router, (), policy=policy, _components=components)
            def rows():
                for edge, (key, attributes) in zip(router.edges, stream(road_cache, infra_cache), strict=True):
                    if key != (edge.u, edge.v, edge.key):
                        raise CyclingCacheInvalid('Cycling attribute cache does not match routing edge order')
                    yield attributes
            result = cls(router, rows(), policy=policy)
            if identity is not None:
                # Do not publish a derivative of files replaced midway through the scan.
                if digest(roads.CACHE) == identity['road'] and digest(facilities.CACHE) == identity['infrastructure']:
                    write_arrays(path, identity, result.components)
            return result

    def _metrics(self, route, stress, route_stress=None):
        ids = np.array([self.index[e['u'], e['v'], e['key']] for e in route['edges']], dtype=int)
        lengths, c = self.lengths[ids], self.components
        network = float(lengths.sum())

        def distance(key):
            return float(np.dot(lengths, c[key][ids]))

        def share(key):
            return float(np.clip(distance(key) / network, 0., 1.)) if network else 0.

        def known_mean(value, mask):
            known = distance(mask)
            return float(np.dot(lengths, c[value][ids] * c[mask][ids]) / known) if known else None

        route = dict(route)
        route['geojson_geometry'] = route['geometry']
        route['geometry'] = (route['geometry']['coordinates'] if route['geometry']['type'] == 'LineString'
                             else [route['geometry']['coordinates']])
        network_seconds = network / (self.policy.cycling_speed_kmh / 3.6)
        connector_seconds = route['connector_distance_m'] / self.policy.connector_speed_mps
        route_stress = stress[ids] if route_stress is None else route_stress
        exposure = float(np.dot(self.times[ids], route_stress))
        route.update(network_duration_s=network_seconds, connector_duration_s=connector_seconds,
                     duration_s=network_seconds + connector_seconds, estimated_time=True,
                     stress_exposure_s=exposure, modeled_stress=exposure / network_seconds if network_seconds else 0.,
                     comfort_score=1 - (exposure / network_seconds if network_seconds else 0.),
                     infrastructure_distance_m=distance('infrastructure_fraction'),
                     infrastructure_share=share('infrastructure_fraction'),
                     confirmed_municipal_infrastructure_distance_m=distance('municipal_fraction'),
                     protected_dedicated_distance_m=distance('protected_dedicated_fraction'),
                     major_road_distance_m=distance('major'),
                     reported_aadt_distance_weighted_mean=known_mean('aadt_value', 'aadt_known'),
                     known_reported_traffic_distance_m=distance('aadt_known'),
                     known_posted_speed_mean_kmh=known_mean('posted_kmh', 'speed_known'),
                     data_coverage=dict(road_classification_share=share('road_known'),
                         reported_aadt_share=share('aadt_known'), measured_aadt_share=share('measured_aadt'),
                         posted_speed_share=share('speed_known'), traffic_proxy_share=1 - share('aadt_known') if network else 0,
                         speed_proxy_share=1 - share('speed_known') if network else 0,
                         confirmed_municipal_infrastructure_share=share('municipal_fraction'),
                         unconfirmed_municipal_infrastructure_share=share('uncertain_municipal_fraction'),
                         osm_facility_share=share('osm_fraction')))
        route['segments'] = [dict(id=edge['cycling_edge_id'], coords=edge['geometry']['coordinates'],
                                  length_m=edge['length_m'], name=edge['name'], score=float(1 - value),
                                  penalties={key: float(c[key][i]) for key in ('traffic', 'high_speed', 'residential', 'infrastructure')})
                             for edge, i, value in zip(route['edges'], ids, route_stress, strict=True)]
        streets = Counter()
        for edge in route['edges']:
            if edge['name']:
                streets[str(edge['name'])] += edge['length_m']
        route['main_streets'] = [name for name, _ in streets.most_common(3)]
        warnings = list(route['limitations'])
        if network and share('aadt_known') < 1 - 1e-9:
            warnings.append('Reported AADT is incomplete; traffic stress uses separately identified road-class proxies.')
        if distance('aadt_known') > distance('measured_aadt') + 1e-6:
            warnings.append('Reported AADT collection methods are not fully verified as measured counts.')
        if network and share('speed_known') < 1 - 1e-9:
            warnings.append('Posted vehicle speeds are incomplete; speed stress uses road-class proxies, not invented limits.')
        if distance('uncertain_municipal_fraction'):
            warnings.append('Unconfirmed municipal matches, including unknown direction, receive no confirmed infrastructure benefit.')
        if distance('municipal_ambiguous'):
            warnings.append('Ambiguous municipal infrastructure is excluded from confirmed coverage.')
        if network and share('municipal_fraction') < 1 - 1e-9:
            warnings.append('Unmatched municipal infrastructure is unknown, not proof of absence; OSM evidence is reported separately.')
        route['warnings'] = warnings
        return route

    def alternatives(self, origin, destination, preferences=None, *, max_snap_m=DEFAULT_MAX_SNAP_M, departure_time=None):
        checkpoint()
        started = perf_counter()
        preferences = CyclingPreferences.model_validate({} if preferences is None else preferences)
        stress = stress_components(self.components, preferences)
        baseline_path = self.router.find_path(origin, destination, max_snap_m=max_snap_m)
        baseline = self.router.render_path(baseline_path)
        from .router import local_time

        when = local_time(departure_time)
        temporal = self.temporal
        evaluations = {}
        def measure(result):
            if temporal is None:
                measured = self._metrics(result, stress)
                measured['time_aware'] = None
                measured['warnings'].append('Cycling lighting/business attribution is unavailable; these factors are not scored.')
                return measured
            ids, eta = temporal.route_times(result)
            evaluation = temporal.evaluate(when, eta, ids)
            evaluations[tuple(e['cycling_edge_id'] for e in result['edges'])] = (ids, evaluation)
            measured = self._metrics(result, stress, temporal.stress(stress[ids], preferences, evaluation))
            measured['time_aware'] = temporal.metrics(measured, evaluation)
            measured['warnings'].extend(measured['time_aware']['limitations'])
            for segment, dark, lit, count in zip(measured['segments'], evaluation['dark'], temporal.lit[ids], evaluation['counts'], strict=True):
                segment.update(dark_fraction=float(dark), streetlight_proximity=float(lit), expected_open_businesses=int(count))
            return measured
        fastest = measure(baseline)
        initial_eta = temporal.initial_times(baseline, baseline_path.distances) if temporal is not None else None
        initial_stress = temporal.stress(stress, preferences, temporal.evaluate(when, initial_eta)) if temporal is not None else stress
        searches = 0
        candidates = [fastest]
        p = self.policy
        scales = sorted({p.balanced_weight / 4, p.balanced_weight / 2, p.balanced_weight,
                         p.comfort_weight / 2, p.comfort_weight})
        if np.any(initial_stress) and fastest['network_distance_m']:
            signatures = {tuple(e['cycling_edge_id'] for e in fastest['edges'])}
            for scale in scales:
                if scale == 0:
                    continue
                estimated_stress = initial_stress.copy()
                previous = None
                # Bounded refinement: estimates generate candidates, but selection
                # uses actual UTC elapsed times on each candidate, never static ETA claims.
                for _iteration in range(3 if temporal is not None and (preferences.lighting or preferences.businesses) else 1):
                    checkpoint()
                    costs = self.times * (1 + scale * estimated_stress)
                    if not np.all(np.isfinite(costs)) or np.any(costs < 0):
                        raise CyclingCacheInvalid('Cycling routing costs must be finite and nonnegative')
                    view = WeightedRouterView(self, costs, baseline)
                    path = view.find_path(origin, destination, max_snap_m=max_snap_m, candidates=baseline_path.candidates)
                    searches += 1
                    signature = tuple(e.identifier for e in path.edges)
                    if signature not in signatures:
                        signatures.add(signature)
                        candidates.append(measure(view.render_path(path)))
                    if temporal is None or signature == previous:
                        break
                    previous = signature
                    ids, evaluation = evaluations[signature]
                    estimated_stress[ids] = temporal.stress(stress[ids], preferences, evaluation)
        selected = []
        for kind in ('fastest', 'balanced', 'comfort'):
            scale = 0 if kind == 'fastest' else p.balanced_weight if kind == 'balanced' else p.comfort_weight
            ratio = p.balanced_max_detour_ratio if kind == 'balanced' else p.comfort_max_detour_ratio
            cap = p.balanced_max_extra_s if kind == 'balanced' else p.comfort_max_extra_s
            extra = (min(fastest['duration_s'] * ratio, cap) * preferences.route_directness / 100
                     if kind != 'fastest' else 0.)
            valid = [r for r in candidates if r['duration_s'] <= fastest['duration_s'] + extra + 1e-8]
            best = fastest if kind == 'fastest' else min(valid, key=lambda r: (r['network_duration_s'] + scale * r['stress_exposure_s'],
                                            r['duration_s'], tuple(e['cycling_edge_id'] for e in r['edges'])))
            route = dict(best, kind=kind, label=LABELS[kind], objective='estimated_time' if kind == 'fastest' else 'time_and_modeled_comfort',
                         extra_duration_s=max(0., best['duration_s'] - fastest['duration_s']),
                         extra_distance_m=max(0., best['distance_m'] - fastest['distance_m']),
                         max_extra_duration_s=extra, detour_limit_respected=best['duration_s'] <= fastest['duration_s'] + extra + 1e-8,
                         objective_cost_s=best['network_duration_s'] + scale * best['stress_exposure_s'])
            route['reason'] = comparison(route, fastest)
            selected.append(route)
        for route in selected:
            signature = [e['cycling_edge_id'] for e in route['edges']]
            route['same_as'] = [other['kind'] for other in selected if other['kind'] != route['kind'] and
                                [e['cycling_edge_id'] for e in other['edges']] == signature]
        return dict(schema_version=1, mode='cycling', routes=selected, preferences=preferences.model_dump(),
                    default_route_kinds=['fastest', 'comfort'], optional_route_kinds=['balanced'],
                    snapped=dict(origin=baseline['snapped_origin'], destination=baseline['snapped_destination']),
                    model=dict(policy=p.model_dump(), time_basis='Estimated fixed cycling speed; unverified connectors estimated at walking speed.',
                               comfort_basis='Preference-weighted modeled stress; not a safety guarantee.',
                               detour_strategy='Five weighted scales, up to three temporal refinements each, actual-time candidate evaluation and explicit detour caps.'),
                    candidate_searches=searches,
                    distinct_candidates=len(candidates), compute_ms=(perf_counter() - started) * 1000)


def comparison(route, fastest):
    if route.get('kind') == 'fastest':
        return 'Lowest estimated cycling time at the modeled cycling speed.'
    if [e['cycling_edge_id'] for e in route['edges']] == [e['cycling_edge_id'] for e in fastest['edges']]:
        return 'Same route as Fastest; no better modeled option was found within your detour limit.'
    changes = []
    dedicated = route['protected_dedicated_distance_m'] - fastest['protected_dedicated_distance_m']
    major = fastest['major_road_distance_m'] - route['major_road_distance_m']
    if dedicated >= 50:
        changes.append(f'uses {dedicated / 1000:.1f} km more protected lanes or cycling paths')
    if major >= 50:
        changes.append(f'avoids {major / 1000:.1f} km of major roads')
    temporal, base_temporal = route.get('time_aware'), fastest.get('time_aware')
    if temporal and base_temporal:
        if temporal['dark_streetlight_proximity_share'] > base_temporal['dark_streetlight_proximity_share'] + .03:
            changes.append('has more streetlight proximity during dark portions of the ride')
        extra_open = temporal['expected_open_businesses'] - base_temporal['expected_open_businesses']
        if extra_open > 0:
            changes.append(f'passes {extra_open} more businesses expected open when reached')
    if not changes and route['stress_exposure_s'] < fastest['stress_exposure_s'] - 1e-6:
        changes.append('reduces modeled stress for your preferences')
    if not changes:
        changes.append('balances estimated time and your comfort preferences')
    seconds = max(0, route['duration_s'] - fastest['duration_s'])
    rounded_seconds = round(seconds)
    if rounded_seconds >= 60:
        minutes = round(seconds / 60, 1)
        time = f"{minutes:g} {'minute' if minutes == 1 else 'minutes'}"
    else:
        time = f"{rounded_seconds} {'second' if rounded_seconds == 1 else 'seconds'}"
    return (f"Adds about {time} and {' and '.join(changes)}." if rounded_seconds > 0 else
            f"Similar estimated time; {' and '.join(changes)}.")


_lock = Lock()


def _signature():
    from pipeline.cycling_network import BOUNDARIES

    try:
        return tuple((str(path), Path(path).stat().st_size, Path(path).stat().st_mtime_ns)
                     for path in (roads.CACHE, roads.OBSERVATIONS, facilities.CACHE, facilities.SOURCES, BOUNDARIES))
    except OSError as exc:
        raise CyclingDataUnavailable('Prepare local Steps 4/5 data and run python -m pipeline.cycling_enrichment build '
                                    'and python -m pipeline.cycling_matching build; routing never downloads data.') from exc


@lru_cache(maxsize=1)
def _cached_engine(router, signature, policy):
    result = CyclingComfortRouter.from_caches(router, policy=policy)
    if _signature() != signature:
        raise CyclingCacheInvalid('Cycling attribute files changed during loading; retry after their build completes')
    return result


def get_cycling_comfort_router(*, policy=DEFAULT_POLICY, store=None):
    router = get_cycling_router()
    policy = CyclingComfortPolicy.model_validate(policy)
    with _lock:
        engine = _cached_engine(router, _signature(), policy)
        if store is not None and (engine.temporal is None or engine.temporal.store is not store):
            from .cycling_temporal import CyclingTemporal

            engine.temporal = CyclingTemporal.from_store(engine, store)
        return engine


def calculate_cycling_alternatives(origin, destination, preferences=None, *, engine=None, max_snap_m=DEFAULT_MAX_SNAP_M, departure_time=None):
    # Reject preferences/coordinates before potentially expensive cache loading.
    from .cycling_router import Coordinate, validate_snap_limit

    validate_snap_limit(max_snap_m)
    preferences = CyclingPreferences.model_validate({} if preferences is None else preferences)
    origin, destination = Coordinate.parse(origin), Coordinate.parse(destination)
    return (engine or get_cycling_comfort_router()).alternatives(origin, destination, preferences, max_snap_m=max_snap_m, departure_time=departure_time)
