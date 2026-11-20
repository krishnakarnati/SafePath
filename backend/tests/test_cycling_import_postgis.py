"""Opt-in integration tests: the importer verifies the disposable Docker target first."""
import os
from contextlib import contextmanager

import psycopg
import pytest

from pipeline import cycling_import as importer

from .test_cycling_import import captured

pytestmark = pytest.mark.skipif(not (os.getenv(importer.TEST_DSN_ENV) and os.getenv('SAFEPATH_CYCLING_TEST_CONTAINER')),
                                reason='Requires explicitly verified disposable cycling test database')


@pytest.fixture
def db():
    with importer.connect_test(os.environ[importer.TEST_DSN_ENV], os.environ['SAFEPATH_CYCLING_TEST_CONTAINER']) as conn:
        with conn.transaction(force_rollback=True):
            yield conn


@pytest.mark.parametrize('city', importer.MUNICIPALITIES)
def test_database_upserts_updates_and_retained_partial_records(db, city):
    records, proof = captured(city, complete=True)
    first = importer.import_city(db, city, records, proof, batch_size=1)
    assert first['inserted'] == first['committed'] == 3 and first['retrieval_complete']
    second = importer.import_city(db, city, records, proof)
    assert second['unchanged'] == 3 and second['inserted'] == second['updated'] == 0
    records[0][0]['attributes']['fixture_update'] = True
    records[0][0]['geometry']['paths'][0][0][0] -= 0.001
    third = importer.import_city(db, city, records, proof)
    assert third['updated'] == 1 and third['unchanged'] == 2 and third['inserted'] == 0
    partial_proof = {**proof, 'complete': False, 'unique_fetched_object_ids':1}
    partial = importer.import_city(db, city, records[:1], partial_proof)
    assert not partial['retrieval_complete'] and partial['retained_not_seen'] == 2
    assert db.execute('select count(*) as n from cycling.infrastructure_features').fetchone()['n'] == 3


def test_failed_later_batch_rolls_back_entire_city(db, monkeypatch):
    records, proof = captured(complete=True)
    prepare = importer.prepare_rows

    def corrupt(*args):
        rows = prepare(*args)
        rows[1]['normalized_status'] = 'constraint-violation'
        return rows

    monkeypatch.setattr(importer, 'prepare_rows', corrupt)
    result = importer.import_city(db, 'waterloo', records, proof, batch_size=1)
    assert result['failed_records'] == 3 and result['committed'] == result['inserted'] == 0
    assert '23514' in result['error']
    for table in ('sources','import_runs','infrastructure_features'):
        assert db.execute(f'select count(*) as n from cycling.{table}').fetchone()['n'] == 0


def test_dry_run_performs_no_database_writes(db):
    records, proof = captured()
    result = importer.import_city(db, 'waterloo', records, proof, dry_run=True)
    assert result['would_insert'] == 3 and result['committed'] == 0
    for table in ('sources','import_runs','infrastructure_features'):
        assert db.execute(f'select count(*) as n from cycling.{table}').fetchone()['n'] == 0


def test_dry_run_connection_is_server_enforced_read_only():
    with importer.connect_test(os.environ[importer.TEST_DSN_ENV], os.environ['SAFEPATH_CYCLING_TEST_CONTAINER'], True) as conn:
        assert conn.execute('show default_transaction_read_only').fetchone()['default_transaction_read_only'] == 'on'
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            conn.execute("insert into cycling.sources(source_key,publisher,dataset_kind,source_url) values ('x','x','infrastructure','x')")


def test_missing_geometry_unknown_category_and_raw_payload_are_stored(db):
    records, proof = captured('cambridge', count=1)
    records[0][0]['geometry'] = None
    records[0][0]['attributes']['TYPE'] = 'Unknown future category'
    result = importer.import_city(db, 'cambridge', records, proof)
    assert result['missing_geometries'] == 1 and result['committed'] == 1
    row = db.execute('select *,st_srid(geom) as srid from cycling.infrastructure_features').fetchone()
    assert row['geom'] is None and row['geometry_status'] == 'missing'
    assert row['normalized_category'] == 'unknown' and row['is_physically_protected'] is None
    assert row['raw_attributes']['TYPE'] == 'Unknown future category'


def test_lost_commit_acknowledgement_is_not_reported_as_a_confirmed_rollback(db, monkeypatch):
    transaction = db.transaction
    depth = 0

    @contextmanager
    def lose_reply_after_transaction():
        nonlocal depth
        outermost = depth == 0
        depth += 1
        try:
            with transaction():
                yield
            if outermost:
                raise psycopg.OperationalError('Simulated lost COMMIT response')
        finally:
            depth -= 1

    monkeypatch.setattr(db, 'transaction', lose_reply_after_transaction)
    records, proof = captured(complete=True)
    result = importer.import_city(db, 'waterloo', records, proof, batch_size=1)
    assert result['committed'] is None and result['commit_outcome'] == 'unknown'
    assert result['attempted_import_id'] and not result['retrieval_complete']
    assert db.execute('select count(*) as n from cycling.infrastructure_features').fetchone()['n'] == 3
