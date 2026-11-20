import json
import re
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import pytest
from shapely import from_wkb

from pipeline import cycling_import as importer


def captured(city='waterloo', count=3, *, complete=False, source_count=10):
    asset, category, status = importer.MUNICIPALITIES[city]
    oid = 'OBJECTID_1' if city == 'cambridge' else 'OBJECTID'
    labels = {'waterloo': 'Raised Cycle Track', 'kitchener': 'BICYCLE LANE (SEPARATED)', 'cambridge': 'MULTI-USE PRIMARY'}
    records = [(dict(attributes={oid: i, asset: f'ASSET-{i}' if city == 'cambridge' else i + 100,
                                category: labels[city], status: 'Planned'},
                     geometry={'paths': [[[-80.5, 43.4], [-80.49, 43.41]]]}), 4326) for i in range(1, count + 1)]
    proof = dict(object_id_field=oid, unique_fetched_object_ids=count, reported_count=count if complete else source_count,
                 complete=complete, service_url='https://example.invalid', item={},
                 metadata={'extent': {'spatialReference': {'wkid': 4326}}})
    return records, proof


def docker_info():
    return dict(Config={'Labels': {importer.TEST_LABEL: 'true', importer.TOKEN_LABEL: 'a' * 32},
                        'Env': ['PGDATA=/var/lib/postgresql/data']}, State={'Running': True}, Mounts=[],
                HostConfig={'Privileged': False, 'Tmpfs': {'/var/lib/postgresql/data': 'rw,size=512m'}},
                NetworkSettings={'Ports': {'5432/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '55499'}]}})


DSN = 'host=127.0.0.1 port=55499 dbname=cycling_test_unit user=cycling_importer password=secret-marker'


@pytest.fixture(autouse=True)
def no_libpq_overrides(monkeypatch):
    for key in ('PGSERVICE','PGSERVICEFILE','PGSYSCONFDIR','PGOPTIONS','PGHOSTADDR','PGPASSFILE','PGPASSWORD'):
        monkeypatch.delenv(key, raising=False)


@pytest.mark.parametrize('city', importer.MUNICIPALITIES)
def test_all_adapters_preserve_identity_geometry_and_classification(city):
    records, proof = captured(city)
    rows = importer.prepare_rows(city, records, proof)
    row = rows[0]
    assert row['raw_attributes'] == records[0][0]['attributes']
    assert row['raw_geometry'] == records[0][0]['geometry']
    assert row['municipal_asset_id'] == ('ASSET-1' if city == 'cambridge' else '101')
    assert row['arcgis_object_id'] == 1
    assert row['normalized_category'] == {'waterloo':'raised_cycle_track','kitchener':'separated_bike_lane','cambridge':'multi_use_path'}[city]
    assert row['normalized_status'] == 'planned'
    assert row['is_physically_protected'] is None
    assert row['source_updated_at'] is None
    geometry = from_wkb(row['geom_wkb'])
    assert geometry.geom_type == 'MultiLineString' and geometry.is_valid
    assert list(geometry.geoms[0].coords) == [(-80.5, 43.4), (-80.49, 43.41)]


def test_multipart_unknown_labels_optional_fields_and_source_dates():
    records, proof = captured('kitchener', 1)
    record = records[0][0]
    record['geometry']['paths'].append([[-80.48,43.42],[-80.47,43.43]])
    record['attributes'].update(SUBCATEGORY='new label', STATUS=None, UPDATE_DATE=1700000000000)
    row = importer.prepare_rows('kitchener', records, proof)[0]
    assert len(from_wkb(row['geom_wkb']).geoms) == 2
    assert row['normalized_category'] == row['normalized_status'] == 'unknown'
    assert row['source_updated_at'].year == 2023


@pytest.mark.parametrize(('geometry', 'state'), [(None,'missing'), ({'paths':[]},'missing'),
    ({'paths':[[[0,52],[0.1,52.1]]]},'rejected'), (['bad shape'],'rejected')])
def test_missing_and_invalid_geometry_kept_as_raw(geometry, state):
    records, proof = captured(count=1)
    records[0][0]['geometry'] = geometry
    row = importer.prepare_rows('waterloo', records, proof)[0]
    assert row['geometry_status'] == state and row['geom_wkb'] is None
    assert row['raw_geometry'] == geometry and row['geometry_rejection_reason']


def test_duplicate_and_missing_identifiers_use_explicit_oid_fallbacks():
    records, proof = captured()
    for record, _ in records:
        record['attributes']['ASSET_ID'] = 100
    records[-1][0]['attributes']['ASSET_ID'] = None
    rows = importer.prepare_rows('waterloo', records, proof)
    assert [key for key, _, _ in importer.plan_rows(rows, [])] == ['oid:1','oid:2','oid:3']


def test_changes_detected_without_changing_primary_key():
    records, proof = captured(count=1)
    row = importer.prepare_rows('waterloo', records, proof)[0]
    old = {**row, 'source_record_id':'asset:101'}
    assert importer.plan_rows([row], [old])[0][2] == 'unchanged'
    changed = {**row, 'raw_attributes': {**row['raw_attributes'], 'STREET':'Changed'}}
    assert importer.plan_rows([changed], [old])[0][::2] == ('asset:101','updated')
    moved = {**row, 'geom_wkb': from_wkb(row['geom_wkb']).reverse().wkb}
    assert importer.plan_rows([moved], [old])[0][2] == 'updated'
    with pytest.raises(ValueError, match='identity'):
        importer.plan_rows([{**row, 'municipal_asset_id':'other'}], [old])
    with pytest.raises(ValueError, match='new object ID'):
        importer.plan_rows([{**row, 'arcgis_object_id':99}], [old])
    protected = {**old, 'is_physically_protected':True}
    _, retained, action = importer.plan_rows([row], [protected])[0]
    assert retained['is_physically_protected'] is True and action == 'unchanged'


def test_incomplete_or_duplicate_source_records_fail_before_database_use():
    records, proof = captured(count=2, complete=True)
    with pytest.raises(ValueError, match='reconcile'):
        importer.prepare_rows('waterloo', records[:1], proof)
    records[1][0]['attributes']['OBJECTID'] = 1
    with pytest.raises(ValueError, match='reconcile'):
        importer.prepare_rows('waterloo', records, proof)


@pytest.mark.parametrize('dsn', ['', 'postgresql://user:secret@db.abc.supabase.co/db',
    'host=localhost port=55499 dbname=cycling_test_unit user=cycling_importer',
    DSN + ' hostaddr=8.8.8.8', DSN + ' service=production', DSN.replace('55499','5432'),
    DSN.replace('cycling_test_unit','production'), DSN.replace('cycling_importer','postgres')])
def test_bad_targets_refused_without_contacting_docker_or_database(monkeypatch, dsn):
    monkeypatch.setattr(importer.subprocess, 'run', lambda *_a, **_k: pytest.fail('Docker must not be contacted'))
    with pytest.raises(importer.SafetyError) as error:
        importer.test_target(dsn, 'test-container')
    assert 'secret' not in str(error.value)


def test_valid_target_must_match_loopback_docker_port_and_tmpfs(monkeypatch):
    info = docker_info()
    monkeypatch.setattr(importer.subprocess, 'run', lambda *_a, **_k: SimpleNamespace(stdout=json.dumps([info])))
    params, token = importer.test_target(DSN, 'test-container')
    assert params['host'] == '127.0.0.1' and token == 'a' * 32
    info['Mounts'] = [{'Type':'bind','Source':'real-data'}]
    with pytest.raises(importer.SafetyError, match='tmpfs'):
        importer.test_target(DSN, 'test-container')


def test_libpq_environment_cannot_redirect_connection(monkeypatch):
    monkeypatch.setenv('PGSERVICE', 'production')
    with pytest.raises(importer.SafetyError, match='overrides'):
        importer.test_target(DSN, 'test-container')


def test_production_default_is_ignored_and_credentials_never_printed(monkeypatch, capsys):
    monkeypatch.setenv('DATABASE_URL', 'postgresql://secret-marker@production/db')
    monkeypatch.delenv(importer.TEST_DSN_ENV, raising=False)
    assert importer.main(['--docker-container','test']) == 1
    output = capsys.readouterr().out
    assert 'secret-marker' not in output and 'explicit test DSN' in output


def test_cambridge_attribution_is_preserved():
    _, proof = captured('cambridge')
    assert 'Open Government Licence – City of Cambridge' in importer.source_values('cambridge', proof)[9]


def test_failed_fetch_cannot_start_a_city_import(monkeypatch, capsys):
    monkeypatch.setattr(importer, 'connect_test', lambda *_: nullcontext(None))

    def offline(*_a, **_k):
        raise TimeoutError('secret-marker must never appear in output')

    monkeypatch.setattr(importer, 'capture', offline)
    monkeypatch.setattr(importer, 'import_city', lambda *_a, **_k: pytest.fail('Cannot import an incomplete fetch'))
    assert importer.main(['--docker-container','test']) == 1
    output = capsys.readouterr().out
    report = json.loads(output)
    assert report['failed_municipality'] == 'waterloo' and report['error'] == 'TimeoutError'
    assert report['municipalities'] == {} and 'secret-marker' not in output


def test_library_entrypoint_cannot_bypass_target_verification():
    records, proof = captured()
    with pytest.raises(importer.SafetyError, match='connect_test'):
        importer.import_city(None, 'waterloo', records, proof)


def test_restored_migration_matches_the_reviewed_three_table_schema():
    root = Path(__file__).resolve().parents[2]
    name = '20261119000000_cycling_foundation.sql'
    migration = (root / 'supabase/migrations' / name).read_text(encoding='utf8')
    proposal = (root / 'supabase/proposals' / name).read_text(encoding='utf8')
    assert set(re.findall(r'create table cycling\.(\w+)', migration)) == {
        'sources', 'import_runs', 'infrastructure_features',
    }
    # Comments may describe different deployment status; the actual DDL must not drift.
    def ddl(text):
        return ' '.join(re.sub(r'--[^\n]*', '', text).split())

    assert ddl(migration) == ddl(proposal)
