"""Deterministic road enrichment checks; no live municipal services or databases."""
import json
from dataclasses import replace

import pytest
from shapely.geometry import LineString, box, mapping

from pipeline import cycling_enrichment as enrichment
from pipeline import cycling_network as network
from pipeline import cycling_traffic as traffic
from safepath.cycling_attributes import CyclingRoadAttributes, road_class, speed_limit, traffic_value

from .test_cycling_router import PLACES, document, location, router


def observation(**changes):
    value = dict(id='test:1', source_key='test', source_organization='Test city', source_dataset='Test AADT',
                 source_url='https://example.invalid', source_record_id=1, road_id='road-1',
                 road_name='Albert Street', road_class_raw='Local', value=1000, raw_value=1000,
                 count_type='aadt', verified_aadt=True, measurement_status='observed', observation_year=2024,
                 directional_coverage='bidirectional_road_total', active=True,
                 geometry=mapping(LineString([(-80.541, 43.45), (-80.536, 43.45)])),
                 crs='EPSG:4326', speed_raw=None, speed_kmh=None, divided=False, level=None)
    return dict(value, **changes)


def road():
    return router([(1, 2, {'name': 'Albert St', 'maxspeed': '30 mph'})]).edges[0]


@pytest.mark.parametrize(('raw', 'category', 'status'), [
    ('primary_link', 'primary', 'known'), ('footway', 'footway', 'known'),
    (['residential', 'residential'], 'residential', 'known'),
    (['residential', 'path'], None, 'multiple'), (None, None, 'missing'), ('mystery', 'other', 'unrecognized'),
])
def test_road_classification_retains_raw_and_handles_lists(raw, category, status):
    result = road_class(raw)
    assert result['raw'] == raw and result['category'] == category and result['status'] == status


@pytest.mark.parametrize(('raw', 'expected'), [
    ('50', 50), (40, 40), ('30 mph', 48.28032), ('50 km/h', 50), ('40 kph', 40),
    (['50', '50 km/h'], 50), ('50;60', None), (['30', '40'], None), ('50;signals', None),
    ('CA:urban', None), ('none', None), ('walk', None), (None, None), (True, None),
    ('-30', None), ('0', None), ('999', None), ('50 @ (Mo-Fr)', None),
])
def test_speed_units_multiple_values_and_unknowns(raw, expected):
    result = speed_limit(raw)
    assert result['kmh'] == expected
    assert result['raw'] == raw


def test_conditional_speed_is_not_claimed_as_current_posted_limit():
    assert speed_limit('50', '30 @ (school_hours)')['kmh'] is None


@pytest.mark.parametrize(('raw', 'expected'), [(0, 0), ('1000', 1000), (None, None), (True, None),
                                             (-1, None), ('no count', None), (float('nan'), None), (float('inf'), None)])
def test_traffic_numeric_validation(raw, expected):
    assert traffic_value(raw) == expected


@pytest.mark.parametrize(('kind', 'expected', 'verified'), [('24 HR AADT', 'aadt', True),
    ('8 HR TMC', 'other_count', False), ('ESTIMATE', 'estimated_aadt', False)])
def test_count_types_years_and_raw_traceability(kind, expected, verified):
    attrs = dict(OBJECTID=1, AADT=1000, AADT_TYPE=kind, AADT_YEAR='2024', STREET='Albert St', FLOW_DIRECTION='TwoWay')
    record = dict(feature=dict(attributes=attrs, geometry=dict(paths=[[list(PLACES[1]), list(PLACES[2])]])), epsg=4326)
    result = traffic.normalize('kitchener', traffic.SOURCES['kitchener'], record, 'OBJECTID')
    assert result['count_type'] == expected and result['verified_aadt'] == verified
    assert result['observation_year'] == 2024 and result['raw_attributes'] == attrs
    assert traffic.observation_year('bad') is None
    assert traffic.observation_year(1704067200000, 'AADT_DATE') == 2024


def test_coordinate_transformation_preserves_municipal_geometry():
    xy = [network.TO_METRES.transform(*point) for point in (PLACES[1], PLACES[2])]
    result = traffic.wgs84_geometry(dict(paths=[[list(point) for point in xy]]), 32617)
    assert result['coordinates'][0] == pytest.approx(PLACES[1])


def test_id_pagination_completeness_and_duplicate_feature_handling(monkeypatch):
    spec = dict(traffic.SOURCES['kitchener'], item=None)
    metadata = dict(maxRecordCount=2, fields=[dict(name='OBJECTID', type='esriFieldTypeOID')])
    monkeypatch.setattr(traffic, 'check_layer', lambda *args: metadata)
    monkeypatch.setattr(traffic, 'source_index', lambda *args: (3, {1, 2, 3}))
    batches = []
    def request(url, **params):
        ids = [int(value) for value in params['objectIds'].split(',')]
        batches.append(ids)
        features = [dict(attributes=dict(OBJECTID=i), geometry=dict(paths=[[PLACES[1], PLACES[2]]])) for i in ids]
        return dict(features=features + features[:1], geometryType='esriGeometryPolyline', spatialReference=dict(wkid=4326))
    monkeypatch.setattr(traffic, 'arcgis_json', request)
    result = traffic.capture(spec)
    assert batches == [[1, 2], [3]] and len(result['records']) == 3
    def incomplete(url, **params):
        page = request(url, **params)
        page['features'] = []
        return page
    monkeypatch.setattr(traffic, 'arcgis_json', incomplete)
    with pytest.raises(ValueError, match='missing object IDs'):
        traffic.capture(spec)


def test_duplicate_observations_are_not_summed_and_conflicts_fail():
    first = observation()
    assert traffic.deduplicate([first, first]) == [first]
    with pytest.raises(ValueError, match='Conflicting'):
        traffic.deduplicate([first, dict(first, value=2000)])


def test_matching_requires_identity_and_alignment_not_just_nearest_geometry():
    edge = road()
    good = observation()
    assert enrichment.TrafficMatcher([good]).match(edge)['observation']['id'] == good['id']
    wrong = observation(road_name='King Street')
    assert enrichment.TrafficMatcher([wrong]).match(edge)['observation'] is None
    crossing = observation(geometry=mapping(LineString([(-80.5395, 43.449), (-80.5395, 43.451)])))
    assert enrichment.TrafficMatcher([crossing]).match(edge)['observation'] is None


@pytest.mark.parametrize('change', [dict(highway='cycleway'), dict(bridge='yes'), dict(tunnel='yes'), dict(layer='1')])
def test_separate_trails_and_grade_separation_do_not_receive_traffic_counts(change):
    edge = road()
    altered = replace(edge, osm_tags=dict(edge.osm_tags, **change))
    assert enrichment.TrafficMatcher([observation()]).match(altered)['status'] == 'rejected'


def test_parallel_divided_and_unknown_direction_records_remain_unassigned():
    edge = road()
    other = observation(id='test:2', road_id='other',
                        geometry=mapping(LineString([(-80.541, 43.45003), (-80.536, 43.45003)])))
    assert enrichment.TrafficMatcher([observation(), other]).match(edge)['status'] == 'ambiguous'
    assert enrichment.TrafficMatcher([observation(divided=True)]).match(edge)['observation'] is None
    assert enrichment.TrafficMatcher([observation(directional_coverage='unknown')]).match(edge)['observation'] is None
    oneway = replace(edge, osm_tags=dict(edge.osm_tags, oneway='yes'))
    assert enrichment.TrafficMatcher([observation()]).match(oneway)['observation'] is None


def test_directional_counts_respect_selected_directed_edge():
    r = router([(1, 2, {'name': 'Albert St'})])
    matcher = enrichment.TrafficMatcher([observation(directional_coverage='forward')])
    assert matcher.match(r.edges[0])['observation']
    assert matcher.match(r.edges[1])['observation'] is None


def test_parallel_osm_roads_compete_for_one_official_centreline():
    edge = road()
    parallel = replace(edge, identifier='parallel', source_segment='parallel', osm_way=999,
                       geometry=LineString([(x, y + .00004) for x, y in edge.geometry.coords]))
    matcher = enrichment.TrafficMatcher([observation()], [edge, parallel])
    assert matcher.match(edge)['observation'] is not None
    assert matcher.match(parallel)['status'] == 'ambiguous'
    assert matcher.match(parallel)['observation'] is None


def test_matching_normalizes_the_current_edge_name_once(monkeypatch):
    edge = road()
    parallel = replace(edge, identifier='parallel', source_segment='parallel', osm_way=999,
                       geometry=LineString([(x, y + .00004) for x, y in edge.geometry.coords]))
    matcher = enrichment.TrafficMatcher([observation(), observation(id='other:1', source_key='other')],
                                       [edge, parallel])
    original = enrichment.names
    calls = []
    def counted(raw):
        calls.append(raw)
        return original(raw)
    monkeypatch.setattr(enrichment, 'names', counted)
    assert matcher.match(edge)['observation'] is not None
    assert calls == [edge.name]


def test_unknown_measurement_method_is_not_reported_as_verified_measured_aadt():
    edge = road()
    match = enrichment.TrafficMatcher([observation(measurement_status='method_unknown')]).match(edge)
    result = enrichment.enriched(edge, match)
    assert result['aadt'] == 1000 and result['aadt_type_verified']
    assert not result['aadt_measurement_verified']
    assert result['availability']['reported_aadt'] and not result['availability']['measured_aadt']


def test_latest_year_is_not_summed_and_conflicting_counts_are_ambiguous():
    first = observation()
    newer = observation(id='other:1', source_key='other', observation_year=2025, value=1200)
    assert enrichment.TrafficMatcher([first, newer]).match(road())['observation']['value'] == 1200
    conflict = dict(newer, observation_year=2024)
    assert enrichment.TrafficMatcher([first, conflict]).match(road())['status'] == 'ambiguous'


def test_boundary_assignment_uses_geography_not_traffic_source():
    polygons = dict(waterloo=box(-80.55, 43.44, -80.53, 43.46), cambridge=box(-80.52, 43.44, -80.50, 43.46))
    assert enrichment.municipality(road(), polygons) == 'waterloo'


def test_full_cache_build_lookup_reuse_invalidation_and_route_preservation(tmp_path, monkeypatch):
    r = router([(1, 2, {'name': 'Albert St'}), (1, 2, {'name': 'Unrelated Rd'})])
    original = r.route(location(1), location(2))
    weights = r.csr.data.copy()
    records, boundaries = tmp_path / 'observations.json', tmp_path / 'boundaries.json'
    records.write_text(json.dumps(dict(sources={}, observations=[observation()])))
    boundaries.write_text(json.dumps(document()))
    output, report = tmp_path / 'attributes.sqlite', tmp_path / 'coverage.json'
    result = enrichment.build(r, observations_path=records, boundaries_path=boundaries, output=output, report_path=report)
    assert result['graph_edges'] == len(r.edges)
    assert result['acquired_observations_by_geography']['boundary']['numeric_count_observations'] == 1
    with CyclingRoadAttributes(r, output, records) as cache:
        for edge in r.edges:
            attrs = cache.get(edge.u, edge.v, edge.key)
            assert attrs['cycling_edge_id'] == edge.identifier
            assert attrs['aadt'] == (1000 if edge.name == 'Albert St' else None)
        assert cache.observation('test:1')['observation_year'] == 2024
        with pytest.raises(KeyError):
            cache.get(99, 100, 0)
    def forbidden(*args):
        raise AssertionError('Cache reuse must not repeat spatial matching')
    monkeypatch.setattr(enrichment.TrafficMatcher, '__init__', forbidden)
    assert enrichment.build(r, observations_path=records, boundaries_path=boundaries, output=output,
                            report_path=report)['cache_reused']
    assert r.route(location(1), location(2)) == original
    assert (r.csr.data == weights).all()
    records.write_text(records.read_text() + '\n')
    with pytest.raises(ValueError, match='stale'):
        CyclingRoadAttributes(r, output, records)


def test_missing_or_corrupt_attributes_fail_explicitly(tmp_path):
    r = router()
    path = tmp_path / 'attributes.sqlite'
    with pytest.raises(ValueError, match='Missing, corrupt or stale'):
        CyclingRoadAttributes(r, path, tmp_path / 'missing.json')
    path.write_text('not sqlite')
    with pytest.raises(ValueError, match='Missing, corrupt or stale'):
        CyclingRoadAttributes(r, path, tmp_path / 'missing.json')


def test_sources_changed_mid_build_do_not_publish_a_stale_cache(tmp_path, monkeypatch):
    r = router([(1, 2, {'name': 'Albert St'})])
    records, boundaries = tmp_path / 'observations.json', tmp_path / 'boundaries.json'
    records.write_text(json.dumps(dict(sources={}, observations=[observation()])))
    boundaries.write_text(json.dumps(document()))
    match = enrichment.TrafficMatcher.match
    def changed(self, edge):
        result = match(self, edge)
        records.write_text(records.read_text() + '\n')
        return result
    monkeypatch.setattr(enrichment.TrafficMatcher, 'match', changed)
    output = tmp_path / 'attributes.sqlite'
    with pytest.raises(ValueError, match='changed while building'):
        enrichment.build(r, observations_path=records, boundaries_path=boundaries, output=output,
                         report_path=tmp_path / 'report.json')
    assert not output.exists()
