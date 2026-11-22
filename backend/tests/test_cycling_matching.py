"""Offline facility matching tests with synthetic metre-based geometries."""
import json
from dataclasses import replace

import pytest
from shapely.geometry import LineString, MultiLineString, mapping

from pipeline import cycling_matching as matching
from pipeline import cycling_network as network
from safepath.cycling_facilities import CyclingInfrastructureAttributes

from .test_cycling_router import document, location, router

ORIGIN = network.TO_METRES.transform(-80.54, 43.45)


def line(points):
    return LineString([network.TO_WGS84.transform(ORIGIN[0] + x, ORIGIN[1] + y) for x, y in points])


def edge(points=((0, 0), (100, 0)), **changes):
    base = router([(1, 2, {'name': 'Albert Street'})]).edges[0]
    return replace(base, geometry=line(points), **changes)


def feature(points=((0, 0), (100, 0)), **changes):
    return dict(dict(id='waterloo:1', municipality='waterloo', category='painted_bike_lane',
                     status='active', road_name='Albert St', geometry=mapping(line(points)),
                     direction='unknown', direction_evidence=None), **changes)


def result(features=None, edges=None):
    edges = [edge()] if edges is None else edges
    return matching.FacilityMatcher([feature()] if features is None else features, edges).match(edges[0])


@pytest.mark.parametrize(('city', 'category', 'expected'), [
    ('waterloo', 'Conventional Bike Lane', 'painted_bike_lane'),
    ('waterloo', 'Buffered Bike Lane', 'buffered_bike_lane'),
    ('waterloo', 'Signed Route with Mixed Traffi', 'shared_roadway'),
    ('waterloo', 'Separated Bike Lane', 'protected_bike_lane'),
    ('waterloo', 'Raised Cycle Track', 'cycle_track'),
    ('kitchener', 'BICYCLE LANE (CONTRAFLOW)', 'painted_bike_lane'),
    ('kitchener', 'CYCLE TRACK', 'cycle_track'),
    ('kitchener', 'LINK (PEDESTRIAN)', 'unknown'),
    ('cambridge', 'MULTI-USE PRIMARY', 'multi_use_path'),
    ('cambridge', 'MULTI-USE SECONDARY', 'multi_use_path'),
    ('cambridge', 'PARK', 'unknown'), ('cambridge', 'BRIDGE', 'unknown'),
    ('cambridge', 'WIDE SHARED LANE', 'shared_roadway'),
    ('cambridge', 'PAVED SHOULDER', 'other_bicycle_facility'),
    ('cambridge', 'invented protected road', 'unknown'),
])
def test_explicit_dataset_specific_types_and_original_provenance(city, category, expected):
    _, field, status_field = matching.MUNICIPALITIES[city]
    attrs = {field: category, status_field: 'Active', 'OBJECTID': 1, 'OBJECTID_1': 1}
    raw = dict(attributes=attrs, geometry=dict(paths=[list(map(list, line([(0, 0), (100, 0)]).coords))]))
    value = matching.normalize(city, raw, 4326)
    assert value['category'] == expected
    assert value['original_facility_type'] == category
    assert value['raw_geometry'] == raw['geometry'] and value['raw_attributes'] == attrs
    assert value['direction'] == 'unknown'
    assert value['source_record_id'] == 1 and value['municipality'] == city


def test_projected_crs_conversion_and_multipart_preserves_original():
    paths = [[[ORIGIN[0], ORIGIN[1]], [ORIGIN[0] + 30, ORIGIN[1]]],
             [[ORIGIN[0] + 60, ORIGIN[1]], [ORIGIN[0] + 100, ORIGIN[1]]]]
    raw = dict(attributes=dict(OBJECTID=7, ASSET_TYPE='Conventional Bike Lane', LIFECYCLESTATUS='Active'),
               geometry=dict(paths=paths))
    value = matching.normalize('waterloo', raw, 32617)
    assert value['geometry']['type'] == 'MultiLineString'
    assert value['geometry']['coordinates'][0][0] == pytest.approx([-80.54, 43.45])
    assert value['raw_geometry'] == raw['geometry'] and value['source_epsg'] == 32617
    value['geometry'] = mapping(MultiLineString([line([(0, 0), (30, 0)]), line([(60, 0), (100, 0)])]))
    match = result([value])
    assert match['matched_length_m'] == pytest.approx(70, abs=.01)
    assert len(match['matches'][0]['intervals_m']) == 2


def test_alignment_and_crossings_are_not_proximity_matches():
    assert result()['status'] == 'matched'
    assert result([feature([(50, -100), (50, 100)])])['status'] == 'no_match'
    assert result([feature([(0, 20), (100, 20)])])['status'] == 'no_match'
    assert result([feature(road_name='King Street')])['status'] == 'ambiguous'


def test_partial_length_does_not_extend_past_source_endpoints():
    value = result([feature([(20, 0), (70, 0)])])
    assert value['coverage_fraction'] == pytest.approx(.5, abs=.001)
    assert value['matched_length_m'] == pytest.approx(50, abs=.01)
    assert value['matches'][0]['intervals_m'][0] == pytest.approx([20, 70], abs=.01)


def test_empty_intersections_and_zero_length_parts_never_create_nan_coverage():
    assert matching.line_parts(LineString()) == []
    assert matching.line_parts(LineString([(0, 0), (0, 0)])) == []
    assert result([feature([(110, 0), (200, 0)])])['status'] == 'no_match'
    curved = feature(geometry=mapping(LineString([
        *line([(0, 0), (50, 0)]).coords,
        *line([(50, 50), (100, 50)]).coords,
    ])))
    value = result([curved])
    assert value['matched_length_m'] == pytest.approx(50, abs=.02)
    assert 0 <= value['coverage_fraction'] <= 1
    with pytest.raises(ValueError, match='Nonfinite'):
        matching.intervals_union([[float('nan'), 1]])


def test_duplicate_and_overlapping_features_do_not_double_count():
    first = feature([(0, 0), (70, 0)])
    second = feature([(30, 0), (100, 0)], id='waterloo:2')
    value = result([first, first, second])
    assert len(value['matches']) == 2
    assert value['coverage_fraction'] == pytest.approx(1)
    assert value['matched_length_m'] == pytest.approx(100, abs=.01)
    with pytest.raises(ValueError, match='duplicate source ID'):
        result([first, dict(first, category='shared_roadway')])


def test_multiple_types_on_separate_sections_and_conflicting_overlap():
    first = feature([(0, 0), (40, 0)])
    second = feature([(50, 0), (100, 0)], id='waterloo:2', category='buffered_bike_lane')
    value = result([first, second])
    assert set(value['categories']) == {'painted_bike_lane', 'buffered_bike_lane'}
    assert value['coverage_fraction'] == pytest.approx(.9, abs=.001)
    value = result([feature(), feature(id='waterloo:2', category='shared_roadway')])
    assert value['status'] == 'ambiguous' and value['coverage_fraction'] == 0
    assert {m['reason'] for m in value['ambiguous']} == {'conflicting_categories'}


def test_parallel_roads_are_ambiguous_and_exact_keys_preserved():
    first = edge(key=3)
    parallel = edge([(0, 3), (100, 3)], key=8, source_segment='other', osm_way=777)
    assert result(edges=[first, parallel])['status'] == 'ambiguous'
    assert result(edges=[first])['key'] == 3
    same_geometry_other_key = replace(first, key=4, source_segment='other-key')
    assert result(edges=[first, same_geometry_other_key])['status'] == 'ambiguous'


def test_separated_path_never_labels_nearby_motor_road_as_protected():
    road = edge()
    path = edge([(0, 3), (100, 3)], key=8, source_segment='path', highway='cycleway')
    facility = feature([(0, 3), (100, 3)], category='protected_bike_lane')
    matcher = matching.FacilityMatcher([facility], [road, path])
    assert matcher.match(road)['status'] == 'no_match'
    assert matcher.match(path)['status'] == 'matched'


@pytest.mark.parametrize('tags', [dict(bridge='yes'), dict(tunnel='yes'), dict(layer='1')])
def test_grade_separation_is_uncertain_without_municipal_level_evidence(tags):
    value = result(edges=[edge(osm_tags=tags)])
    assert value['status'] == 'ambiguous'
    assert value['ambiguous'][0]['reason'] == 'unverified_grade_separation'


@pytest.mark.parametrize('structure', ['BRIDGE', 'OVERPASS', 'UNDERPASS', 'NA (VIRTUAL LINK)'])
def test_source_structures_cannot_be_assigned_to_an_untagged_surface_road(structure):
    value = result([feature(raw_attributes={'FEATURE_TYPE': structure})])
    assert value['status'] == 'ambiguous' and value['coverage_fraction'] == 0


def test_explicit_direction_and_unknown_direction_are_distinct():
    forward = edge()
    reverse = replace(forward, geometry=line([(100, 0), (0, 0)]), u=2, v=1, direction=-1)
    f = feature(direction='forward', direction_evidence='test source explicit digitized direction')
    matcher = matching.FacilityMatcher([f], [forward, reverse])
    assert matcher.match(forward)['confirmed_directional_coverage_fraction'] == pytest.approx(1)
    assert matcher.match(reverse)['status'] == 'no_match'
    f['direction'] = 'bidirectional'
    matcher = matching.FacilityMatcher([f], [forward, reverse])
    assert matcher.match(reverse)['coverage_fraction'] == pytest.approx(1)
    f['direction'] = 'unknown'
    matcher = matching.FacilityMatcher([f], [forward, reverse])
    for e in (forward, reverse):
        assert matcher.match(e)['confirmed_directional_coverage_fraction'] == 0
        assert matcher.match(e)['matches'][0]['directional_applicability'] == 'unknown'


def test_inactive_unknown_missing_and_osm_tags_remain_separate():
    for f in (feature(status='planned'), feature(category='unknown')):
        assert result([f])['status'] == 'no_match'
    value = result([], [edge(osm_tags={'cycleway:right': 'lane', 'bicycle': 'yes'})])
    assert value['status'] == 'no_match' and value['coverage_fraction'] == 0
    assert value['osm_cycling_tags'] == {'cycleway:right': 'lane', 'bicycle': 'yes'}


def setup_cache(tmp_path):
    r = router([(1, 2, {'name': 'Albert Street'})])
    f = feature(geometry=mapping(r.edges[0].geometry))
    sources = tmp_path / 'sources.json'
    boundaries = tmp_path / 'boundaries.json'
    sources.write_text(json.dumps(dict(features=[f], municipalities={
        city: dict(available=True, fetched=int(city == 'waterloo'), valid=int(city == 'waterloo'))
        for city in matching.MUNICIPALITIES})))
    boundaries.write_text(json.dumps(document()))
    options = dict(sources_path=sources, boundaries_path=boundaries, output=tmp_path / 'cache.sqlite',
                   report_path=tmp_path / 'coverage.json')
    return r, options


def test_cache_exact_lookups_reuse_invalidation_and_unchanged_routes(tmp_path, monkeypatch):
    r, options = setup_cache(tmp_path)
    before = r.route(location(1), location(2))
    matching.build(r, **options)
    with CyclingInfrastructureAttributes(r, options['output'], options['sources_path'], options['boundaries_path']) as cache:
        for e in r.edges:
            value = cache.get(e.u, e.v, e.key)
            assert (value['u'], value['v'], value['key']) == (e.u, e.v, e.key)
        assert cache.feature('waterloo:1')['id'] == 'waterloo:1'
        with pytest.raises(KeyError):
            cache.get(0, 0, 99)
    assert r.route(location(1), location(2)) == before
    monkeypatch.setattr(matching.FacilityMatcher, 'match', lambda *args: pytest.fail('must reuse cache'))
    assert matching.build(r, **options)['cache_reused']
    options['sources_path'].write_text(options['sources_path'].read_text() + '\n')
    with pytest.raises(ValueError, match='stale'):
        CyclingInfrastructureAttributes(r, options['output'], options['sources_path'], options['boundaries_path'])


def test_cache_missing_source_coverage_and_graph_invalidation(tmp_path):
    r, options = setup_cache(tmp_path)
    options['sources_path'].write_text(json.dumps(dict(features=[], municipalities={})))
    matching.build(r, **options)
    with CyclingInfrastructureAttributes(r, options['output'], options['sources_path'], options['boundaries_path']) as cache:
        e = r.edges[0]
        assert cache.get(e.u, e.v, e.key)['status'] == 'unavailable_or_outside_coverage'
    r.validation['graph_content_sha256'] = 'changed'
    with pytest.raises(ValueError, match='stale'):
        CyclingInfrastructureAttributes(r, options['output'], options['sources_path'], options['boundaries_path'])


def test_sources_changed_during_build_are_not_published(tmp_path, monkeypatch):
    r, options = setup_cache(tmp_path)
    original = matching.FacilityMatcher.match
    def changed(self, e):
        options['sources_path'].write_text(options['sources_path'].read_text() + '\n')
        return original(self, e)
    monkeypatch.setattr(matching.FacilityMatcher, 'match', changed)
    with pytest.raises(ValueError, match='changed during'):
        matching.build(r, **options)
    assert not options['output'].exists()


def test_full_capture_required_and_raw_data_retained(tmp_path):
    raw = tmp_path / 'capture'
    raw.mkdir()
    f = feature()
    report = tmp_path / 'audit.json'
    report.write_text(json.dumps(dict(raw_capture_directory=str(raw))))
    for city in matching.MUNICIPALITIES:
        _, category_field, status_field = matching.MUNICIPALITIES[city]
        record = dict(attributes={category_field: 'Bike Lane', status_field: 'Active',
                                 'OBJECTID': 1, 'OBJECTID_1': 1},
                      geometry=dict(paths=[f['geometry']['coordinates']]))
        payload = dict(evidence=dict(complete=True, reported_count=1, finished_at='2026-11-21',
                                     service_url='https://example.invalid', metadata={}, item={}),
                       records=[dict(feature=record, response_epsg=4326)])
        (raw / f'{city}.json').write_text(json.dumps(payload))
    output = tmp_path / 'normalized.json'
    value = matching.acquire(report_path=report, output=output)
    assert len(value['features']) == 3
    assert all(source['fetched'] == 1 for source in value['municipalities'].values())
    payload['evidence']['complete'] = False
    (raw / 'waterloo.json').write_text(json.dumps(payload))
    before = output.read_bytes()
    with pytest.raises(ValueError, match='incomplete/pilot'):
        matching.acquire(report_path=report, output=output)
    assert output.read_bytes() == before


def test_corrupt_or_incomplete_cache_is_rejected(tmp_path):
    import sqlite3

    r, options = setup_cache(tmp_path)
    matching.build(r, **options)
    with sqlite3.connect(options['output']) as connection:
        connection.execute('DELETE FROM edges')
    with pytest.raises(ValueError, match='corrupt'):
        CyclingInfrastructureAttributes(r, options['output'], options['sources_path'], options['boundaries_path'])
