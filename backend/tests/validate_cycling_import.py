"""Opt-in, real-source Step 2B.2 validation. Owns and cleans one disposable Docker container.

From backend: uv run python tests/validate_cycling_import.py
No Supabase credentials or DATABASE_URL are used. Requires a running local Docker server.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

# Support both `python tests/...py` and pytest's usual backend-root module path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.cycling_audit import capture, write_json
from pipeline.cycling_import import TEST_DSN_ENV, connect_test, import_city
from safepath.config import PROCESSED_DIR

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / 'backend'
IMAGE = 'postgis/postgis:16-3.5'
SCHEMA_SQL = ROOT / 'supabase/migrations/20261119000000_cycling_foundation.sql'


def run(*args, input_text=None, env=None, allow_failure=False):
    process = subprocess.run(args, cwd=BACKEND, input=input_text, text=True,
                             capture_output=True, env=env, timeout=600)
    if env and env.get('POSTGRES_PASSWORD'):
        process.stdout = process.stdout.replace(env['POSTGRES_PASSWORD'], '[REDACTED]')
        process.stderr = process.stderr.replace(env['POSTGRES_PASSWORD'], '[REDACTED]')
    if process.returncode and not allow_failure:
        # Do not include command arguments or arbitrary libpq/SQL diagnostics in the exception.
        raise RuntimeError(f'{args[0]} validation subprocess failed (exit {process.returncode})')
    return process


def main():
    token, password = uuid4().hex, uuid4().hex
    container = 'safepath-cycling-import-' + token[:12]
    env = {k:v for k,v in os.environ.items() if not k.startswith('PG') and k != 'DATABASE_URL'}
    env['POSTGRES_PASSWORD'] = password
    report = dict(started_at=datetime.now(UTC).isoformat(), image=IMAGE, container=container,
                  success=False, phases={}, cleanup=False, schema_sql=str(SCHEMA_SQL.relative_to(ROOT)),
                  schema_sql_sha256=hashlib.sha256(SCHEMA_SQL.read_bytes()).hexdigest())
    created = False

    def sql(statement, db='postgres'):
        return run('docker','exec','-i',container,'psql','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At',
                   input_text=statement).stdout.strip()

    def connection_env(db):
        return {**env, TEST_DSN_ENV: f'host=127.0.0.1 port={port} dbname={db} user=cycling_importer password={password}',
                'SAFEPATH_CYCLING_TEST_CONTAINER': container}

    def cli(phase, extra):
        print(f'Validating {phase}...', flush=True)
        process = run(sys.executable,'-m','pipeline.cycling_import','--docker-container',container,*extra,env=live_env,
                      allow_failure=True)
        try:
            result = json.loads(process.stdout)
        except ValueError:
            raise RuntimeError(f'{phase}: importer did not return a JSON report') from None
        report['phases'][phase] = result
        if process.returncode or not result['success']:
            raise RuntimeError(f'{phase}: importer failed; see sanitized phase report')
        return result

    try:
        run('docker','info','--format','{{.ServerVersion}}')
        run('docker','run','--name',container,'--label','safepath.cycling-test=true',
            '--label',f'safepath.cycling-test-token={token}', '--tmpfs','/var/lib/postgresql/data:rw,size=512m',
            '-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD','-d',IMAGE,env=env)
        created = True
        for _ in range(60):
            if run('docker','exec',container,'pg_isready','-h','127.0.0.1','-U','postgres',allow_failure=True).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError('Disposable database did not become ready')
        info = json.loads(run('docker','inspect',container).stdout)[0]
        port = info['NetworkSettings']['Ports']['5432/tcp'][0]['HostPort']
        report['image_id'] = info['Image']
        sql("CREATE ROLE anon NOSUPERUSER NOBYPASSRLS; CREATE ROLE authenticated NOSUPERUSER NOBYPASSRLS; "
            "CREATE ROLE service_role NOSUPERUSER NOBYPASSRLS; "
            f"CREATE ROLE cycling_importer LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '{password}'; "
            "GRANT service_role TO cycling_importer;")
        run('docker','cp',str(SCHEMA_SQL),container+':/tmp/migration.sql')
        run('docker','cp',str(ROOT/'supabase/tests/cycling_foundation.sql'),container+':/tmp/check.sql')
        unit_db, live_db = f'cycling_test_{token[:12]}_unit', f'cycling_test_{token[:12]}_live'
        for db in (unit_db, live_db):
            run('docker','exec',container,'createdb','-U','postgres','-T','template0',db)
            sql(f"COMMENT ON DATABASE {db} IS 'safepath disposable cycling test:{token}';",db)
            if db == unit_db:
                sql('CREATE SCHEMA extensions; CREATE EXTENSION postgis WITH SCHEMA extensions; '
                    'GRANT USAGE ON SCHEMA extensions TO service_role;',db)
            run('docker','exec',container,'psql','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-f','/tmp/migration.sql')
            run('docker','exec',container,'psql','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-f','/tmp/check.sql')
        report['migration_and_rls_checks'] = 'passed in public and extensions layouts'
        unit_env, live_env = connection_env(unit_db), connection_env(live_db)
        tests = run(sys.executable,'-m','pytest','tests/test_cycling_import_postgis.py','-q','--tb=short',env=unit_env,allow_failure=True)
        report['integration_tests'] = tests.stdout
        if tests.returncode:
            raise RuntimeError('Importer integration tests failed; see test output in report')
        report['versions'] = sql('SELECT version(); SELECT postgis_full_version();',live_db)
        dry = cli('dry_run', ['--limit','30','--dry-run'])
        assert sql('SELECT count(*) FROM cycling.sources;',live_db) == '0'
        assert all(c['committed'] == 0 for c in dry['municipalities'].values())
        pilot = cli('pilot', ['--limit','30','--batch-size','10'])
        assert all(c['inserted'] == 30 and not c['retrieval_complete'] for c in pilot['municipalities'].values())
        repeat = cli('pilot_repeat', ['--limit','30','--batch-size','10'])
        assert all(c['inserted'] == 0 and c['committed'] == 30 for c in repeat['municipalities'].values())
        records, proof = capture('waterloo',10,max_records=2)
        original = copy.deepcopy(records)
        records[0][0]['attributes']['controlled_fixture_update'] = True
        records[0][0]['geometry']['paths'][0][0][0] -= 0.00001
        with connect_test(live_env[TEST_DSN_ENV],container) as conn:
            updated = import_city(conn,'waterloo',records,proof,batch_size=1)
            restored = import_city(conn,'waterloo',original,proof,batch_size=1)
            report['controlled_update'] = dict(changed=updated,restored=restored)
            assert updated['updated'] == restored['updated'] == 1
            assert updated['inserted'] == restored['inserted'] == 0
        cli('full', ['--full','--batch-size','100'])
        final = cli('full_repeat', ['--full','--batch-size','100'])
        assert all(c['inserted'] == 0 for c in final['municipalities'].values())
        with connect_test(live_env[TEST_DSN_ENV],container) as conn:
            rows = conn.execute("""select source_key,count(*) as rows,count(distinct source_record_id) as unique_ids,
                count(distinct arcgis_object_id) as unique_oids,
                count(*) filter(where geom is not null and st_isvalid(geom) and st_srid(geom)=4326) as valid_geometries,
                count(*) filter(where st_intersects(geom,st_makeenvelope(-80.8,43.2,-80.15,43.7,4326))) as spatial_hits,
                count(*) filter(where is_physically_protected is not null) as inferred_protection
                from cycling.infrastructure_features group by source_key order by source_key""").fetchall()
            report['database_validation'] = rows
            for row in rows:
                city = row['source_key'].removesuffix('_cycling')
                expected = final['municipalities'][city]
                assert row['rows'] == expected['source_count'] + expected['retained_not_seen']
                assert row['unique_ids'] == row['unique_oids'] == row['rows']
                assert row['valid_geometries'] == row['spatial_hits'] == row['rows']
                assert row['inferred_protection'] == 0
            report['database_categories'] = conn.execute('select source_key,normalized_category,count(*) as records '
                'from cycling.infrastructure_features group by source_key,normalized_category order by source_key,normalized_category').fetchall()
            for result in final['municipalities'].values():
                actual = {r['normalized_category']:r['records'] for r in report['database_categories'] if r['source_key'] == result['source_key']}
                assert actual == result['categories']
            report['source_attribution'] = conn.execute('select source_key,publisher,arcgis_item_id,attribution,licence_url '
                'from cycling.sources order by source_key').fetchall()
        report['cycling_tables'] = sql("SELECT string_agg(tablename, ',' ORDER BY tablename) "
                                      "FROM pg_tables WHERE schemaname='cycling';",live_db)
        assert report['cycling_tables'] == 'import_runs,infrastructure_features,sources'
        print('Running complete backend suite and Ruff...',flush=True)
        suite = run(sys.executable,'-m','pytest','-q','--tb=short',env=unit_env,allow_failure=True)
        lint = run(sys.executable,'-m','ruff','check','.',env=unit_env,allow_failure=True)
        report['backend_tests'], report['ruff'] = suite.stdout, lint.stdout
        if suite.returncode or lint.returncode:
            raise RuntimeError('Backend suite or Ruff failed; see report')
        report['success'] = True
    except Exception as exc:
        report['error'] = str(exc) if isinstance(exc, (AssertionError,RuntimeError)) else type(exc).__name__
    finally:
        if created:
            inspected = run('docker','inspect',container,allow_failure=True)
            if inspected.returncode == 0:
                owned = json.loads(inspected.stdout)[0]
                if owned['Config']['Labels'].get('safepath.cycling-test-token') == token:
                    report['cleanup'] = run('docker','rm','-f',owned['Id'],allow_failure=True).returncode == 0
        report['finished_at'] = datetime.now(UTC).isoformat()
        write_json(PROCESSED_DIR/'CYCLING_IMPORT_VALIDATION.json',report)
    print(json.dumps({'success':report['success'],'cleanup':report['cleanup'],
                      'report':str(PROCESSED_DIR/'CYCLING_IMPORT_VALIDATION.json'),'error':report.get('error')},indent=2))
    return 0 if report['success'] and report['cleanup'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
