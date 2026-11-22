"""Regression cases for directional on-road facilities and curved source lines."""
from dataclasses import replace

import pytest

from pipeline import cycling_matching as matching
from safepath import cycling_comfort as comfort
from safepath.cycling_comfort_model import edge_components, osm_road_facility

from .test_cycling_comfort import by_kind, engine, infrastructure, only, road
from .test_cycling_matching import edge, feature, line, result
from .test_cycling_router import location, router


@pytest.mark.parametrize(('tags', 'forward', 'reverse'), [
    ({'cycleway': 'lane'}, .45, .45), ({'cycleway': 'track'}, .95, .95),
    ({'cycleway:right': 'lane'}, .45, 0), ({'cycleway:left': 'track'}, 0, .95),
    ({'cycleway:both': 'lane'}, .45, .45),
    ({'cycleway': 'track', 'cycleway:right': 'no'}, 0, .95),
    ({'cycleway:right': 'separate'}, 0, 0),
    ({'cycleway:right': 'lane', 'cycleway:right:buffer': '1.2'}, .65, 0),
    ({'cycleway:right': 'lane', 'cycleway:right:buffer': 'no'}, .45, 0),
    ({'cycleway:right': 'protected_lane'}, 1., 0),
    ({'cycleway:right': 'track', 'cycleway:right:oneway': 'no'}, .95, .95),
    ({'cycleway:right': 'lane', 'cycleway:right:oneway': '-1'}, 0, .45),
    ({'cycleway:right': 'lane', 'cycleway:right:oneway': 'unknown'}, 0, 0),
    ({'oneway': 'yes', 'oneway:bicycle': 'no', 'cycleway:left': 'lane'}, .45, 0),
    ({'oneway': '-1', 'oneway:bicycle': 'no', 'cycleway:left': 'track'}, 0, .95),
    ({'oneway': 'yes', 'cycleway': 'opposite_lane'}, 0, .45),
    ({'cycleway:both': 'lane', 'cycleway:both:oneway': 'yes'}, .45, 0),
    ({'junction': 'roundabout', 'cycleway:left': 'lane'}, .45, 0),
])
def test_osm_road_facilities_follow_way_direction_sides_and_overrides(tags, forward, reverse):
    base = router().edges[0]
    for direction, quality in ((1, forward), (-1, reverse)):
        candidate = replace(base, direction=direction, osm_tags=tags)
        assert osm_road_facility(candidate)[0] == quality
        c = edge_components(candidate, road(candidate), infrastructure(direction='unknown'))
        assert c['municipal_fraction'] == 0
        assert c['infrastructure'] == pytest.approx(1 - quality)
        assert c['osm_fraction'] == float(quality > 0)


def test_osm_on_road_lane_changes_comfort_route_without_changing_fastest_or_reverse_credit():
    r = router([(1, 2, {}), (1, 2, {'cycleway:right': 'lane'})])
    e = engine(r)
    forward = by_kind(e.alternatives(location(1), location(2), only('infrastructure_preference'), max_snap_m=0))
    reverse = by_kind(e.alternatives(location(2), location(1), only('infrastructure_preference'), max_snap_m=0))
    assert forward['fastest']['edges'][0]['osm_way_id'] == 100
    assert forward['comfort']['edges'][0]['osm_way_id'] == 101
    assert reverse['comfort']['edges'][0]['osm_way_id'] == 100


@pytest.mark.parametrize(('seconds', 'wording'), [
    (0, 'Similar estimated time;'), (.49, 'Similar estimated time;'), (.5, 'Similar estimated time;'),
    (.51, 'Adds about 1 second '), (1, 'Adds about 1 second '), (1.6, 'Adds about 2 seconds '),
    (59.6, 'Adds about 1 minute '), (60, 'Adds about 1 minute '), (90, 'Adds about 1.5 minutes '),
])
def test_comparison_rounding_and_singular_plural(seconds, wording):
    fastest = dict(edges=[{'cycling_edge_id': 'a'}], duration_s=0,
                   protected_dedicated_distance_m=0, major_road_distance_m=0, stress_exposure_s=1)
    other = dict(fastest, kind='comfort', edges=[{'cycling_edge_id': 'b'}], duration_s=seconds)
    assert comfort.comparison(other, fastest).startswith(wording)


@pytest.mark.parametrize('direction', ['forward', 'reverse'])
def test_facility_direction_uses_local_heading_on_a_hairpin_return_leg(direction):
    facility = feature([(0, 0), (300, 0), (300, 20), (200, 20)], direction=direction,
                       direction_evidence='Explicit synthetic source flow')
    west = edge([(280, 20), (220, 20)])
    east = replace(west, geometry=line([(220, 20), (280, 20)]), u=2, v=1, direction=-1)
    matcher = matching.FacilityMatcher([facility], [west, east])
    permitted, prohibited = (west, east) if direction == 'forward' else (east, west)
    assert matcher.match(permitted)['confirmed_directional_coverage_fraction'] == pytest.approx(1)
    assert matcher.match(prohibited)['status'] == 'no_match'


def test_curved_directed_edge_keeps_all_aligned_parts_around_a_bend():
    facility = feature([(0, 0), (300, 0), (300, 20), (200, 20)], direction='forward',
                       direction_evidence='Explicit synthetic source flow')
    bent = edge([(290, 0), (300, 0), (300, 20), (250, 20)])
    value = result([facility], [bent])
    assert value['confirmed_directional_coverage_fraction'] == pytest.approx(1)


def test_retraced_source_with_conflicting_local_headings_is_not_confirmed():
    facility = feature([(0, 0), (300, 0), (200, 0)], direction='forward',
                       direction_evidence='Explicit synthetic source flow')
    assert result([facility], [edge([(220, 0), (280, 0)])])['status'] == 'no_match'
