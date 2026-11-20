"""Offline regressions for full captures and Cambridge's actual MapServer schema."""
import json

import pytest
from pyproj import Transformer

from pipeline import cycling, cycling_audit
from pipeline import cycling_infrastructure as infrastructure


def metadata(city='cambridge'):
    oid = 'OBJECTID_1' if city == 'cambridge' else 'OBJECTID'
    fields = [{'name': oid, 'type': 'esriFieldTypeOID'}]
    fields += [{'name': name, 'type': 'esriFieldTypeString'} for name in infrastructure.MUNICIPALITIES[city]]
    if city == 'cambridge':
        fields += [{'name': 'OBJECTID', 'type': 'esriFieldTypeDouble'},
                   {'name': 'ASSET_TYPE', 'type': 'esriFieldTypeString'}]
    return dict(geometryType='esriGeometryPolyline', maxRecordCount=2, fields=fields,
                extent={'spatialReference': {'wkid': 26917}})


def record(oid=1, asset='BIKE-1', category='BIKE LANE', status='IN SERVICE'):
    return dict(attributes={'OBJECTID_1': oid, 'OBJECTID': 90.5, 'ASSSET_ID': asset,
                            'ASSET_TYPE': 'BIKE_ON_ROAD', 'TYPE': category, 'STATUS': status},
                geometry={'paths': [[[-80.27, 43.35], [-80.26, 43.36]]]})


def evidence(count):
    return dict(object_id_field='OBJECTID_1', reported_count=count, complete=True,
                service_url='https://example.test/MapServer/2', item={}, metadata=metadata())


def test_cambridge_metadata_uses_true_oid_without_rewriting_metadata(monkeypatch):
    layer = metadata()
    monkeypatch.setattr(cycling, 'arcgis_json', lambda *_: layer)
    assert cycling.check_layer('example', cycling.LAYERS['cambridge_cycling'][1]) == layer
    assert cycling.object_id_field(layer) == 'OBJECTID_1'
    assert 'objectIdField' not in layer
    monkeypatch.setattr(cycling, 'check_layer', lambda *_: layer)
    assert cycling.main() == 0  # Metadata CLI must also support MapServer's undeclared OID.


def test_ambiguous_or_wrong_oid_is_rejected():
    layer = metadata()
    with pytest.raises(ValueError, match='object ID'):
        cycling.object_id_field({**layer, 'objectIdField': 'OBJECTID'})
    with pytest.raises(ValueError, match='ambiguous'):
        cycling.object_id_field({'fields': layer['fields'] + [{'name': 'OTHER', 'type': 'esriFieldTypeOID'}]})


def test_cambridge_native_projected_multipart_preserved():
    item = record()
    paths = [item['geometry']['paths'][0], [[-80.28, 43.37], [-80.29, 43.38]]]
    project = Transformer.from_crs(4326, 26917, always_xy=True)
    item['geometry']['paths'] = [[list(project.transform(*p)) for p in part] for part in paths]
    features, summary = cycling_audit.audit('cambridge', [(item, 26917)], evidence(1))
    result = features[0]
    assert result['geometry']['type'] == 'MultiLineString'
    for actual, expected in zip(result['geometry']['coordinates'], paths, strict=True):
        for point, expected_point in zip(actual, expected, strict=True):
            assert point == pytest.approx(expected_point, abs=1e-7)
    assert result['properties']['raw_attributes'] == item['attributes']
    assert result['properties']['municipal_record_id'] == 'BIKE-1'
    assert result['properties']['arcgis_object_id'] == 1
    assert result['properties']['is_physically_protected'] is None
    assert summary['response_epsg'] == [26917]


@pytest.mark.parametrize(('category', 'normalized'), [
    ('MULTI-USE PRIMARY', 'multi_use_path'), ('MULTI-USE SECONDARY', 'multi_use_path'),
    ('WIDE SHARED LANE', 'shared_lane'), ('WALKWAY', 'walkway'), ('BRIDGE', 'bridge'),
    ('BOARDWALK STRUCTURE', 'boardwalk'), ('New unpublished label', 'unknown'), (None, 'unknown'),
])
def test_cambridge_categories_keep_connectors_and_unknowns(category, normalized):
    features, _ = cycling_audit.audit('cambridge', [(record(category=category), 4326)], evidence(1))
    assert features[0]['properties']['normalized_category'] == normalized
    assert features[0]['properties']['raw_category'] == category


def test_raised_track_remains_distinct_without_protection_inference():
    assert infrastructure.classify('waterloo', {'ASSET_TYPE': 'Raised Cycle Track'})['normalized_category'] == 'raised_cycle_track'
    assert infrastructure.classify('kitchener', {'SUBCATEGORY': 'CYCLE TRACK'})['normalized_category'] == 'cycle_track'


@pytest.mark.parametrize(('status', 'normalized'), [
    ('IN SERVICE', 'active'), ('Planned', 'planned'), ('Proposed', 'proposed'),
    ('Under Construction', 'under_construction'), ('Retired', 'retired'), ('Removed', 'removed'),
    ('Inactive', 'inactive'), (None, 'unknown'), ('Unverified', 'unknown'),
])
def test_status_is_classified_without_excluding_features(status, normalized):
    features, stats = cycling_audit.audit('cambridge', [(record(status=status), 4326)], evidence(1))
    assert len(features) == 1
    assert features[0]['properties']['normalized_status'] == normalized
    assert stats['normalized_statuses'] == {normalized: 1}


def test_audit_duplicate_assets_missing_fields_and_rejections():
    items = [record(1), record(2), record(3, asset=None, category=None), record(4, asset=-1)]
    items[1]['geometry']['paths'][0][0][0] -= 0.001
    items[2]['geometry'] = None
    items[3]['geometry']['paths'] = [[[0.1, 52.2], [0.2, 52.3]]]
    features, stats = cycling_audit.audit('cambridge', [(r, 4326) for r in items], evidence(4))
    assert len(features) == 2
    assert stats['missing_or_invalid_municipal_ids'] == 2
    assert stats['missing_attributes']['TYPE'] == 1
    assert stats['duplicate_asset_groups'] == [dict(value='BIKE-1', occurrences=2, object_ids=[1, 2], distinct_raw_geometries=2)]
    assert stats['normalized_categories_all_records'] == {'bike_lane': 3, 'unknown': 1}
    assert [r['object_id'] for r in stats['rejected_records']] == [3, 4]
    assert all(r['reason'] for r in stats['rejected_records'])


def test_invalid_crs_is_a_reported_rejection():
    features, stats = cycling_audit.audit('cambridge', [(record(), 999999)], evidence(1))
    assert features == []
    assert len(stats['rejected_records']) == 1


def install_source(monkeypatch, *, changed=False, missing=False, duplicates=False, wrong_item=False):
    """Exercise the real ID batching/page reconciliation with fake ArcGIS responses."""
    index_calls = []
    batches = []
    layer = metadata()

    def query(url, **params):
        if '/sharing/rest/' in url:
            return dict(id=cycling_audit.CAMBRIDGE_ITEM, owner='wrong owner' if wrong_item else 'cambridge.ca',
                        url=cycling.LAYERS['cambridge_cycling'][0])
        if params.get('returnCountOnly'):
            return {'count': 3}
        if params.get('returnIdsOnly'):
            index_calls.append(1)
            return dict(objectIdFieldName='OBJECTID_1', objectIds=[1, 2, 4] if changed and len(index_calls) == 3 else [3, 1, 2])
        ids = list(map(int, params['objectIds'].split(',')))
        batches.append(ids)
        features = [record(i, asset=f'BIKE-{i}') for i in ids]
        if missing:
            features.pop()
        if duplicates:
            features.append(features[0])
        return dict(geometryType='esriGeometryPolyline', spatialReference={'wkid': 4326}, features=features)

    monkeypatch.setattr(cycling_audit, 'check_layer', lambda *_: layer)
    monkeypatch.setattr(infrastructure, 'check_layer', lambda *_: layer)
    monkeypatch.setattr(cycling_audit, 'arcgis_json', query)
    monkeypatch.setattr(infrastructure, 'arcgis_json', query)
    return batches


def test_complete_capture_reconciles_every_id_and_reports_duplicate_responses(monkeypatch):
    batches = install_source(monkeypatch, duplicates=True)
    records, proof = cycling_audit.capture('cambridge', page_size=1000)
    assert batches == [[1, 2], [3]]  # respects service cap
    assert [r['attributes']['OBJECTID_1'] for r, _ in records] == [1, 2, 3]
    assert proof['complete'] and proof['reported_count'] == proof['unique_fetched_object_ids'] == 3
    assert proof['duplicate_feature_rows'] == [1, 3]
    assert len(proof['id_set_sha256']) == 64


def test_pilot_capture_is_explicitly_incomplete_even_if_limit_exceeds_source(monkeypatch):
    install_source(monkeypatch)
    records, proof = cycling_audit.capture('cambridge', 100, max_records=2)
    assert len(records) == 2 and proof['reported_count'] == 3 and not proof['complete']
    assert proof['record_limit'] == 2
    records, proof = cycling_audit.capture('cambridge', 100, max_records=10)
    assert len(records) == 3 and not proof['complete']


@pytest.mark.parametrize(('option', 'message'), [
    ('changed', 'changed or retrieval is incomplete'), ('missing', 'missing object IDs'),
    ('wrong_item', 'verified Ontario GeoHub item'),
])
def test_incomplete_or_unverified_capture_never_claims_success(monkeypatch, option, message):
    install_source(monkeypatch, **{option: True})
    with pytest.raises(ValueError, match=message):
        cycling_audit.capture('cambridge', 100)


@pytest.mark.parametrize('ids', [[1, 1], [1], [1, True]])
def test_source_count_index_must_reconcile(monkeypatch, ids):
    monkeypatch.setattr(cycling_audit, 'arcgis_json', lambda _, **params: {'count': 2} if params.get('returnCountOnly')
                        else {'objectIdFieldName': 'OBJECTID_1', 'objectIds': ids})
    with pytest.raises(ValueError, match='do not reconcile'):
        cycling_audit.source_index('example', 'OBJECTID_1')


def test_failed_full_run_preserves_previous_complete_reports(monkeypatch, tmp_path):
    output, report, human = [tmp_path / name for name in ('export.json', 'report.json', 'report.md')]
    for path in (output, report, human):
        path.write_text('previous complete capture', encoding='utf8')

    def capture(city, _):
        if city == 'kitchener':
            raise TimeoutError('offline')
        return [], evidence(0)

    monkeypatch.setattr(cycling_audit, 'capture', capture)
    monkeypatch.setattr(cycling_audit, 'audit', lambda *_: ([], {}))
    assert cycling_audit.main(['--output', str(output), '--report', str(report), '--markdown', str(human),
                              '--raw-dir', str(tmp_path / 'raw')]) == 1
    assert all(path.read_text(encoding='utf8') == 'previous complete capture' for path in (output, report, human))


def test_overlap_does_not_remove_parallel_or_duplicate_features():
    features, _ = cycling_audit.audit('cambridge', [(record(), 4326)], evidence(1))
    before = json.dumps(features, sort_keys=True)
    result = cycling_audit.overlaps({'first': features, 'second': features})['first/second']
    assert result['pairs_within_5m'] == result['positive_length_intersection_pairs'] == 1
    assert result['pairwise_overlap_m'] > 100
    assert json.dumps(features, sort_keys=True) == before


def test_successful_full_run_publishes_reports_and_keeps_native_raw_geometry(monkeypatch, tmp_path):
    project = Transformer.from_crs(4326, 26917, always_xy=True)
    native = {'paths': [[list(project.transform(-80.27, 43.35)), list(project.transform(-80.26, 43.36))]]}

    def capture(city, _):
        item = record()
        proof = {**evidence(1), 'metadata': metadata(city)}
        if city != 'cambridge':
            asset, category, status = infrastructure.MUNICIPALITIES[city]
            item['attributes'] = {'OBJECTID': 1, asset: 101, category: 'New label', status: 'Planned'}
            proof['object_id_field'] = 'OBJECTID'
        item['geometry'] = native
        return [(item, 26917)], proof

    monkeypatch.setattr(cycling_audit, 'capture', capture)
    output, report, human, raw = [tmp_path / name for name in ('export.json', 'report.json', 'report.md', 'raw')]
    assert cycling_audit.main(['--output', str(output), '--report', str(report), '--markdown', str(human),
                              '--raw-dir', str(raw)]) == 0
    result = json.loads(output.read_text(encoding='utf8'))
    assert len(result['features']) == 3
    assert result['features'][2]['geometry']['coordinates'][0] == pytest.approx([-80.27, 43.35])
    snapshot = json.loads(next(raw.glob('*/cambridge.json')).read_text(encoding='utf8'))
    assert snapshot['records'][0]['feature']['geometry'] == native
    assert snapshot['records'][0]['response_epsg'] == 26917
    assert set(json.loads(report.read_text(encoding='utf8'))['municipalities']) == set(infrastructure.MUNICIPALITIES)
    assert 'Cambridge' in human.read_text(encoding='utf8')


def test_default_audit_reports_stay_in_processed_data(monkeypatch, tmp_path):
    processed = tmp_path / 'processed'
    monkeypatch.setattr(cycling_audit, 'PROCESSED_DIR', processed)
    monkeypatch.setattr(cycling_audit, 'ROOT', tmp_path)
    # Empty but verified captures exercise publication without live HTTP or repository writes.
    def capture(city, _):
        proof = {**evidence(0), 'metadata': metadata(city),
                 'object_id_field': 'OBJECTID_1' if city == 'cambridge' else 'OBJECTID'}
        return [], proof

    monkeypatch.setattr(cycling_audit, 'capture', capture)
    assert cycling_audit.main(['--raw-dir', str(tmp_path / 'raw')]) == 0
    assert (processed / 'CYCLING_AUDIT.json').exists()
    assert (processed / 'CYCLING_AUDIT.md').exists()
    assert not (tmp_path / 'docs').exists()
