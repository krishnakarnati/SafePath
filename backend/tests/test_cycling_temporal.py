"""Deterministic temporal cycling costs; no live opening-hours dependencies."""
from datetime import UTC, datetime
from types import SimpleNamespace

import numpy as np
import pytest
import shapely

from safepath import opening_hours as oh
from safepath.config import TZ
from safepath.cycling_comfort_model import CyclingPreferences
from safepath.cycling_temporal import CyclingTemporal
from safepath.router import at_elapsed, sun_times
from safepath.store import _to_utm

from .test_cycling_comfort import by_kind, coordinates, engine, only, trip_graph


def temporal_engine(hours='Mo-Su 08:00-23:00'):
    e = engine(trip_graph())
    # Three independent fictional businesses on the side street, with explicit hours.
    store = SimpleNamespace(pois=[dict(kind='business', opening_hours=hours) for _ in range(3)],
        poi_slots=np.array([oh.parse(hours) for _ in range(3)]), poi_hours_known=np.ones(3, dtype=bool))
    lit = np.array([float(edge.highway == 'cycleway') for edge in e.router.edges])
    rows = [i for i, edge in enumerate(e.router.edges) if {edge.u, edge.v} == {3, 4}]
    link_rows = np.repeat(rows, 3)
    e.temporal = CyclingTemporal(e, store, lit, np.ones(len(lit)), link_rows,
                                 np.tile(np.arange(3), len(rows)), np.full(len(link_rows), .5))
    return e


def routes(e, when, prefs):
    return by_kind(e.alternatives(coordinates(e.router, 1), coordinates(e.router, 2), prefs,
                                 max_snap_m=0, departure_time=when))


def test_lighting_changes_real_optimization_only_after_dark_and_off_disables_it():
    e = temporal_engine()
    day = datetime(2026, 11, 20, 12, tzinfo=TZ)
    dark = day.replace(hour=21)
    preferences = only('lighting', directness=50)
    assert routes(e, day, preferences)['comfort']['node_ids'] == [1, 2]
    night = routes(e, dark, preferences)
    assert night['comfort']['node_ids'] == [1, 3, 4, 2]
    assert routes(e, dark, only('lighting', 0))['comfort']['node_ids'] == [1, 2]
    assert night['fastest']['node_ids'] == [1, 2]
    assert night['comfort']['detour_limit_respected']
    assert night['comfort']['time_aware']['dark_share'] == pytest.approx(1)
    assert all(0 <= segment['score'] <= 1 for r in night.values() for segment in r['segments'])


def test_open_businesses_change_routes_at_pass_time_and_unknown_hours_are_not_open():
    e = temporal_engine()
    preferences = only('businesses', directness=50)
    open_trip = routes(e, datetime(2026, 11, 20, 22, 59, 20, tzinfo=TZ), preferences)
    assert open_trip['comfort']['node_ids'] == [1, 3, 4, 2]
    assert open_trip['comfort']['time_aware']['expected_open_businesses'] == 3
    assert 'businesses expected open' in open_trip['comfort']['reason']
    assert 'summary' not in open_trip['comfort']
    closing = routes(e, datetime(2026, 11, 20, 22, 59, 50, tzinfo=TZ), preferences)
    assert closing['comfort']['node_ids'] == [1, 2], 'shops close before the side street is reached'
    e.temporal.store.poi_hours_known[:] = False
    unknown = routes(e, datetime(2026, 11, 20, 21, tzinfo=TZ), preferences)
    assert unknown['comfort']['node_ids'] == [1, 2]
    assert unknown['comfort']['time_aware']['expected_open_businesses'] == 0
    assert routes(e, datetime(2026, 11, 20, 21, tzinfo=TZ), only('businesses', 0))['comfort']['node_ids'] == [1, 2]


@pytest.mark.parametrize('event', ['dawn', 'dusk'])
def test_daylight_transition_is_evaluated_along_the_edge(event):
    e = temporal_engine()
    when = at_elapsed(sun_times(datetime(2026, 11, 20).date())[event], -5)
    direct = routes(e, when, only('lighting'))['fastest']
    metric = direct['time_aware']
    assert 0 < metric['dark_share'] < 1
    assert metric['twilight_share'] > 0
    assert metric['dark_share'] + metric['twilight_share'] + metric['daylight_share'] == pytest.approx(1)


@pytest.mark.parametrize('when', [datetime(2026, 11, 1, 1, 59, 55, tzinfo=TZ),
                                 datetime(2026, 3, 8, 1, 59, 55, tzinfo=TZ),
                                 datetime(2026, 11, 20, 23, 59, 55, tzinfo=TZ)])
def test_arrival_uses_real_elapsed_time_across_dst_and_midnight(when):
    e = temporal_engine('Mo-Su 00:00-24:00')
    result = routes(e, when, only('lighting'))['fastest']
    arrival = datetime.fromisoformat(result['time_aware']['arrival_time'])
    assert (arrival.astimezone(UTC) - when.astimezone(UTC)).total_seconds() == pytest.approx(result['duration_s'], abs=1e-5)
    assert result['time_aware']['departure_time'] == when.isoformat()


def test_midnight_business_opening_and_holiday_override():
    e = temporal_engine('Mo-Su 00:00-00:15')
    result = routes(e, datetime(2026, 11, 20, 23, 59, 50, tzinfo=TZ), only('businesses'))
    assert result['comfort']['time_aware']['expected_open_businesses'] == 3
    e = temporal_engine('Mo-Su 00:00-24:00; PH off')
    assert routes(e, datetime(2026, 12, 25, 12, tzinfo=TZ), only('businesses'))['comfort']['time_aware']['expected_open_businesses'] == 0


def test_missing_lighting_is_neutral_and_strength_is_progressive():
    e = temporal_engine()
    t = e.temporal
    t.light_known[:] = False
    ids = np.array([0])
    evaluation = t.evaluate(datetime(2026, 11, 20, 21, tzinfo=TZ), np.array([0.]), ids)
    assert evaluation['lighting_penalty'][0] == .5
    penalties = [t.stress(np.array([0.]), CyclingPreferences(**only('lighting', v)), evaluation)[0]
                 for v in (0, 25, 60, 100)]
    assert penalties == sorted(penalties) and penalties[0] == 0
    assert np.isfinite(penalties).all()
    business_penalties = [t.stress(np.array([0.]), CyclingPreferences(**only('businesses', v)), evaluation)[0]
                          for v in (0, 25, 60, 100)]
    assert business_penalties == sorted(business_penalties) and business_penalties[0] == 0


def test_coincident_evidence_matches_but_parallel_cycleway_and_crossing_do_not(tmp_path):
    e = engine(trip_graph())
    original = next(edge for edge in e.router.edges if (edge.u, edge.v) == (1, 2))
    line = shapely.transform(original.geometry, _to_utm, interleaved=False)
    store = SimpleNamespace(segment_tree=shapely.STRtree([line]), lit_fraction=np.array([.8]),
                            links=np.empty((0, 3)), pois=[], poi_kind=np.array([]))
    lit, known, _, _, _ = CyclingTemporal.match(e, store)
    direct = next(i for i, edge in enumerate(e.router.edges) if (edge.u, edge.v) == (1, 2))
    parallel = next(i for i, edge in enumerate(e.router.edges) if (edge.u, edge.v) == (3, 4))
    assert lit[direct] == .8 and known[direct]
    assert lit[parallel] == 0 and not known[parallel]
    assert sum(known) == 2  # Both exact legal directions, not intersecting side roads.


def test_shared_snapshot_cache_reused_and_stale_or_corrupt_data_rebuilt(tmp_path, monkeypatch):
    e = engine(trip_graph())
    store = SimpleNamespace(coords=np.array([[0., 0.]]), coord_offsets=np.array([0, 1]),
        lit_fraction=np.array([0.]), links=np.empty((0, 3)), pois=[],
        poi_slots=np.zeros((0, oh.SLOTS_PER_WEEK), dtype=bool), poi_hours_known=np.array([], dtype=bool))
    calls = []
    def match(engine, store):
        calls.append(1)
        n = len(engine.router.edges)
        return np.zeros(n), np.zeros(n, dtype=bool), np.array([], dtype=int), np.array([], dtype=int), np.array([])
    monkeypatch.setattr(CyclingTemporal, 'match', staticmethod(match))
    cache = tmp_path / 'temporal.npz'
    CyclingTemporal.from_store(e, store, cache)
    CyclingTemporal.from_store(e, store, cache)
    assert len(calls) == 1
    store.lit_fraction[0] = 1
    CyclingTemporal.from_store(e, store, cache)
    assert len(calls) == 2
    cache.write_bytes(b'broken')
    CyclingTemporal.from_store(e, store, cache)
    assert len(calls) == 3


def test_separate_cycleway_does_not_inherit_carriageway_evidence_inside_tolerance():
    e = engine(trip_graph(height=2))
    original = next(edge for edge in e.router.edges if (edge.u, edge.v) == (1, 2))
    line = shapely.transform(original.geometry, _to_utm, interleaved=False)
    store = SimpleNamespace(segment_tree=shapely.STRtree([line]), lit_fraction=np.array([1.]),
        highway=['primary'], links=np.empty((0, 3)), pois=[], poi_kind=np.array([]))
    lit, known, _, _, _ = CyclingTemporal.match(e, store)
    for i, edge in enumerate(e.router.edges):
        if edge.highway == 'cycleway':
            assert lit[i] == 0 and not known[i]


def test_fully_dark_or_lit_route_shares_stay_in_api_bounds_after_float_rounding():
    e = temporal_engine()
    # Actual finite lengths whose dot product with ones rounds above their sum.
    e.lengths = np.array([236.0480897374345, 103.1660342307158, 396.058242610681,
        154.97227080241026, 66.5150956795899, 401.5910144850748, 917.9550430877189, 800.4523514958086])
    t = e.temporal
    assert len(e.lengths) == len(t.lit)
    t.lit[:] = 1
    t.light_known[:] = True
    t.counts[:] = 1
    evaluation = t.evaluate(datetime(2026, 11, 20, 21, tzinfo=TZ), np.zeros(len(e.lengths)))
    result = t.metrics({'duration_s': 30}, evaluation)
    for key in ('dark_share', 'lighting_evidence_share', 'streetlight_proximity_share',
                'dark_streetlight_proximity_share', 'business_association_share'):
        assert result[key] == 1, f'{key} must be valid for the frontend response validator'


def test_fully_daylight_edges_have_exactly_zero_darkness_despite_elapsed_subtraction():
    e = temporal_engine()
    eta = np.arange(len(e.times)) * 137.321 + .123456789
    result = e.temporal.evaluate(datetime(2026, 11, 22, 11, 30, tzinfo=TZ), eta)
    assert np.array_equal(result['dark'], np.zeros(len(e.times)))
    assert np.array_equal(result['lighting_penalty'], np.zeros(len(e.times)))


@pytest.mark.parametrize('fraction', [.01, .2, .49, .5, 1.])
def test_any_positive_lamp_evidence_scores_better_than_unknown_coverage(fraction):
    e = temporal_engine()
    t = e.temporal
    t.lit[:2] = [fraction, 0]
    t.light_known[:2] = [True, False]
    evaluation = t.evaluate(datetime(2026, 11, 22, 21, tzinfo=TZ), np.zeros(2), np.array([0, 1]))
    assert evaluation['lighting_penalty'][0] == pytest.approx(.5 * (1 - fraction))
    assert evaluation['lighting_penalty'][1] == .5
    for strength in (25, 60, 100):
        stress = t.stress(np.zeros(2), CyclingPreferences(**only('lighting', strength)), evaluation)
        assert stress[0] < stress[1]
        assert np.all((stress >= 0) & (stress <= 1))
    off = t.stress(np.zeros(2), CyclingPreferences(**only('lighting', 0)), evaluation)
    assert np.array_equal(off, np.zeros(2))


def test_most_comfortable_does_not_prefer_unknown_path_to_twenty_percent_lamp_evidence():
    e = engine(trip_graph(height=1))
    store = temporal_engine().temporal.store
    lit = np.array([.2 if edge.highway == 'primary' else 0. for edge in e.router.edges])
    known = lit > 0
    e.temporal = CyclingTemporal(e, store, lit, known, [], [], [])
    result = routes(e, datetime(2026, 11, 22, 21, tzinfo=TZ), only('lighting', directness=50))
    assert result['comfort']['node_ids'] == [1, 2]
    assert result['comfort']['detour_limit_respected']
    assert result['fastest']['node_ids'] == [1, 2]


def test_explicit_no_lighting_remains_worse_than_unknown_not_positive_evidence():
    e = temporal_engine()
    t = e.temporal
    t.lit[:2] = 0
    t.light_known[:2] = [True, False]
    evaluation = t.evaluate(datetime(2026, 11, 22, 21, tzinfo=TZ), np.zeros(2), np.array([0, 1]))
    assert evaluation['lighting_penalty'].tolist() == [1., .5]
