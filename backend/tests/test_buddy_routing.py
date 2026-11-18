"""Compact routing keeps the comfort engine's constraints while avoiding full route plans."""
from datetime import timedelta

import numpy as np
import pytest

from safepath import buddy_routing, router
from safepath.buddy_routing import BuddyWalker
from safepath.config import TZ

from .conftest import A, B, C, make_store
from .test_buddy import WHEN, ZERO


@pytest.mark.parametrize('hour', [13, 23])
@pytest.mark.parametrize('weights', [ZERO, {'lighting': 3, 'businesses': 1, 'police': 0, 'bars': 1}])
@pytest.mark.parametrize('indoor', [False, True])
def test_compact_walk_agrees_with_comfort_route(hour, weights, indoor):
    store = make_store(highway=['corridor' if indoor else 'path', 'footway', 'footway'])
    when = WHEN.astimezone(TZ).replace(hour=hour)
    expected = next(r for r in router.plan(store, A, B, when, weights)['routes'] if r['kind'] == 'comfort')
    actual = BuddyWalker(store).walk(A, B, when, weights, [])
    assert actual['geometry'] == expected['geometry']
    assert actual['distance_m'] == expected['distance_m']
    assert actual['duration_s'] == expected['duration_s']


def test_exclusions_are_checked_even_for_zero_length_legs():
    walker = BuddyWalker(make_store())
    with pytest.raises(router.OutsideStudyArea, match='excluded'):
        walker.walk(A, A, WHEN, ZERO, [A])
    # An excluded garden prevents using C; the direct trail still exists.
    direct = walker.walk(A, B, WHEN, {'lighting': 3}, [C])
    assert direct['distance_m'] == 200


def test_cache_expires_and_report_refresh_invalidates_paths(monkeypatch):
    clock = [0]
    monkeypatch.setattr(buddy_routing, 'monotonic', lambda: clock[0])
    store = make_store()
    walker = BuddyWalker(store)
    original = walker.walk(A, B, WHEN, ZERO, [])
    assert walker.walk(A, B, WHEN, ZERO, []) is original
    clock[0] = walker.CACHE_SECONDS + 1
    assert walker.walk(A, B, WHEN, ZERO, []) is not original
    # Reports make the short trail worse even with personal weights all zero.
    store.report_penalty_night = np.array([10.0, 0.0, 0.0])
    changed = walker.walk(A, B, WHEN, ZERO, [])
    assert changed['distance_m'] == 700
    assert len(walker.walks) == 1


def test_path_and_distance_tree_caches_are_bounded():
    walker = BuddyWalker(make_store())
    walker.MAX_WALKS = walker.MAX_TREES = 2
    for offset, (start, end) in enumerate([(A, B), (B, C), (C, A)]):
        walker.walk(start, end, WHEN + timedelta(minutes=offset), ZERO, [])
    assert len(walker.walks) == len(walker.trees) == 2
