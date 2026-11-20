"""Cycling infrastructure importer, restricted to verified disposable local Docker databases.

No DATABASE_URL fallback, schema deployment, source deletion, or graph/traffic ingestion.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4
from weakref import WeakSet

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pyproj.exceptions import ProjError
from shapely.geometry import MultiLineString, shape

from pipeline.cycling_audit import capture, lifecycle, write_json
from pipeline.cycling_infrastructure import MUNICIPALITIES, classify, wgs84_geometry

TEST_DSN_ENV = 'SAFEPATH_CYCLING_TEST_DATABASE_URL'
TEST_LABEL = 'safepath.cycling-test'
TOKEN_LABEL = 'safepath.cycling-test-token'
_VERIFIED_CONNECTIONS = WeakSet()
JSON_COLUMNS = {'raw_attributes', 'raw_geometry', 'source_spatial_reference'}
CONTENT = ('arcgis_object_id', 'municipal_asset_id', 'raw_category', 'normalized_category',
           'raw_status', 'normalized_status', 'is_physically_protected', 'road_segment_reference',
           'raw_attributes', 'raw_geometry', 'source_spatial_reference', 'geom_wkb',
           'geometry_status', 'geometry_rejection_reason', 'source_updated_at')
DB_COLUMNS = ', '.join('geom' if c == 'geom_wkb' else c for c in CONTENT)
VALUE_SQL = ', '.join('ST_GeomFromWKB(%s, 4326)' if c == 'geom_wkb' else '%s' for c in CONTENT)
UPSERT = f"""
insert into cycling.infrastructure_features as current
  (source_key, source_record_id, {DB_COLUMNS}, import_id)
values (%s, %s, {VALUE_SQL}, %s)
on conflict (source_key, source_record_id) do update set
  {', '.join(f'{"geom" if c == "geom_wkb" else c} = excluded.{"geom" if c == "geom_wkb" else c}' for c in CONTENT)},
  import_id = excluded.import_id, last_seen_at = now(),
  last_imported_at = case when %s then now() else current.last_imported_at end
"""
EXISTING = ', '.join("ST_AsBinary(geom, 'NDR') as geom_wkb" if c == 'geom_wkb' else c for c in CONTENT)


class SafetyError(ValueError):
    """A controlled message that never includes the supplied DSN."""


class ImportValidationError(ValueError):
    """A controlled reconciliation error, safe to include in an import report."""


def test_target(dsn: str, container: str) -> tuple[dict, str]:
    """Verify local transport against Docker, before opening any database connection."""
    __tracebackhide__ = True
    if not dsn or not container:
        raise SafetyError('An explicit test DSN and --docker-container are required')
    if any(os.environ.get(k) for k in ('PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR', 'PGOPTIONS',
                                       'PGHOSTADDR', 'PGPASSFILE', 'PGPASSWORD')):
        raise SafetyError('Unset libpq service/options/password environment overrides for this test')
    try:
        params = conninfo_to_dict(dsn)
    except psycopg.Error:
        raise SafetyError('Invalid test connection string') from None
    allowed = {'host', 'hostaddr', 'port', 'dbname', 'user', 'password', 'sslmode', 'connect_timeout'}
    if set(params) - allowed or params.get('host') != '127.0.0.1' or params.get('hostaddr', '127.0.0.1') != '127.0.0.1':
        raise SafetyError('Only explicit 127.0.0.1 TCP test targets and approved connection options are allowed')
    if (not params.get('port', '').isdigit() or params['port'] == '5432'
            or not params.get('dbname', '').startswith('cycling_test_')
            or params.get('user') != 'cycling_importer'):
        raise SafetyError('Use a mapped test port, cycling_test_* database and cycling_importer role')
    try:
        result = subprocess.run(['docker', 'inspect', '--type', 'container', container],
                                capture_output=True, text=True, timeout=10, check=True)
        info = json.loads(result.stdout)[0]
        labels = info['Config'].get('Labels') or {}
        token = labels.get(TOKEN_LABEL, '')
        bindings = info['NetworkSettings']['Ports'].get('5432/tcp') or []
        pgdata = next((v.partition('=')[2] for v in info['Config']['Env'] if v.startswith('PGDATA=')), '')
        if (labels.get(TEST_LABEL) != 'true' or len(token) < 24 or not info['State']['Running']
                or info['HostConfig']['Privileged'] or info.get('Mounts')
                or pgdata not in (info['HostConfig'].get('Tmpfs') or {})
                or not bindings or any(b['HostIp'] != '127.0.0.1' for b in bindings)
                or not any(b['HostPort'] == params['port'] for b in bindings)):
            raise SafetyError('Container must be labelled, running, unprivileged, loopback-only and use disposable tmpfs data')
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError) as exc:
        if isinstance(exc, SafetyError):
            raise
        raise SafetyError('Cannot verify the isolated Docker test target') from None
    return {**params, 'password': params.get('password', ''), 'sslmode': 'disable', 'connect_timeout': 5}, token


def connect_test(dsn: str, container: str, dry_run: bool = False):
    __tracebackhide__ = True
    params, token = test_target(dsn, container)
    options = '-c search_path=cycling,public,extensions'
    if dry_run:
        options += ' -c default_transaction_read_only=on'
    conn = psycopg.connect(**params, autocommit=True, row_factory=dict_row, options=options)
    try:
        with conn.cursor() as cur:
            cur.execute("""select current_database() as db, current_user as role,
                r.rolsuper, r.rolbypassrls, pg_has_role(current_user, 'service_role', 'MEMBER') as backend,
                shobj_description(d.oid, 'pg_database') as marker
                from pg_roles r, pg_database d where r.rolname = current_user and d.datname = current_database()""")
            actual = cur.fetchone()
            if (not actual or actual['db'] != params['dbname'] or actual['role'] != 'cycling_importer'
                    or actual['rolsuper'] or actual['rolbypassrls'] or not actual['backend']
                    or actual['marker'] != f'safepath disposable cycling test:{token}'):
                raise SafetyError('Database identity, test marker or non-bypass backend role check failed')
            cur.execute("""select count(*) as tables from pg_class c join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='cycling' and c.relname in ('sources','import_runs','infrastructure_features')
                and c.relkind='r' and c.relrowsecurity and c.relowner <> (select oid from pg_roles where rolname=current_user)""")
            if cur.fetchone()['tables'] != 3:
                raise SafetyError('The cycling migration must exist with RLS and a separate owner')
        _VERIFIED_CONNECTIONS.add(conn)
        return conn
    except Exception:
        conn.close()
        raise


def asset_id(value):
    if type(value) is int and value >= 0 or isinstance(value, str) and value.strip():
        return str(value)
    return None


def record_row(city: str, record: dict, epsg: int, oid_field: str) -> dict:
    attrs = record.get('attributes')
    if not isinstance(attrs, dict) or type(attrs.get(oid_field)) is not int:
        raise ImportValidationError('Record has no valid source object ID')
    properties = classify(city, attrs)
    raw_geometry = record.get('geometry')
    reason, wkb, state = None, None, 'valid'
    try:
        geometry = shape(wgs84_geometry(raw_geometry, epsg))
        if geometry.geom_type == 'LineString':
            geometry = MultiLineString([geometry])
        wkb = geometry.wkb
    except (ValueError, ProjError, OverflowError) as exc:
        state = 'missing' if raw_geometry is None or isinstance(raw_geometry, dict) and not raw_geometry.get('paths') else 'rejected'
        reason = str(exc)
    updated = None
    # UPDATE_DATE is an ArcGIS date (epoch milliseconds), not an installation date.
    value = attrs.get('UPDATE_DATE') if city == 'kitchener' else None
    if type(value) in (int, float):
        try:
            updated = datetime.fromtimestamp(value / 1000, UTC)
        except (ValueError, OverflowError, OSError):
            pass
    return dict(arcgis_object_id=attrs[oid_field], municipal_asset_id=asset_id(properties['municipal_record_id']),
                raw_category=properties['raw_category'], normalized_category=properties['normalized_category'],
                raw_status=properties['status'], normalized_status=lifecycle(properties['status']),
                is_physically_protected=None, road_segment_reference=asset_id(attrs.get('ROADSEGMENTID')),
                raw_attributes=attrs, raw_geometry=raw_geometry,
                source_spatial_reference=(raw_geometry.get('spatialReference') if isinstance(raw_geometry, dict) else None)
                or {'wkid': epsg}, geom_wkb=wkb, geometry_status=state,
                geometry_rejection_reason=reason, source_updated_at=updated)


def prepare_rows(city, records, proof):
    rows = [record_row(city, record, epsg, proof['object_id_field']) for record, epsg in records]
    ids = [row['arcgis_object_id'] for row in rows]
    if len(ids) != len(set(ids)) or len(ids) != proof['unique_fetched_object_ids']:
        raise ImportValidationError('Source records do not reconcile with verified unique fetched IDs')
    if proof['complete'] and len(rows) != proof['reported_count']:
        raise ImportValidationError('Complete source count does not reconcile')
    return rows


def plan_rows(rows, existing):
    """Keep established keys; fail ambiguous republishing rather than silently merging assets."""
    by_oid = {r['arcgis_object_id']: r for r in existing}
    by_asset = defaultdict(list)
    for row in existing:
        if row['municipal_asset_id'] is not None:
            by_asset[row['municipal_asset_id']].append(row)
    counts = Counter(row['municipal_asset_id'] for row in rows)
    planned = []
    keys = set()
    for row in rows:
        old = by_oid.get(row['arcgis_object_id'])
        civic = row['municipal_asset_id']
        if old:
            if old['municipal_asset_id'] is not None and old['municipal_asset_id'] != civic:
                raise ImportValidationError('Object ID changed its municipal identity; explicit source reconciliation is required')
            key = old['source_record_id']
            # Municipal categories cannot overwrite protection established by other evidence.
            row = {**row, 'is_physically_protected': old['is_physically_protected']}
        else:
            if civic is not None and by_asset[civic]:
                raise ImportValidationError('Municipal ID appears under a new object ID; explicit source reconciliation is required')
            key = f'asset:{civic}' if civic is not None and counts[civic] == 1 else f'oid:{row["arcgis_object_id"]}'
        if key in keys:
            raise ImportValidationError('Ambiguous source record identity')
        keys.add(key)
        action = 'inserted' if old is None else ('unchanged' if all(old[c] == row[c] for c in CONTENT) else 'updated')
        planned.append((key, row, action))
    return planned


def source_values(city, proof):
    metadata, item = proof['metadata'], proof['item']
    reference = metadata.get('sourceSpatialReference') or metadata.get('extent', {}).get('spatialReference', {})
    licences = {'cambridge': 'https://maps.cambridge.ca/images/opendata/Open%20data%20licence.pdf',
                'kitchener': 'https://www.kitchener.ca/council-and-city-administration/data-and-maps/open-data-licence/'}
    attribution = item.get('accessInformation') or f'City of {city.title()}'
    if city == 'cambridge':
        attribution = 'Contains information licensed under the Open Government Licence – City of Cambridge. ' + attribution
    return (f'{city}_cycling', f'City of {city.title()}', city, proof['service_url'], item.get('id'),
            proof['object_id_field'], MUNICIPALITIES[city][0], reference.get('latestWkid', reference.get('wkid')),
            licences.get(city), attribution, Jsonb({'layer': metadata, 'item': item}),
            json.dumps(metadata.get('editingInfo'), sort_keys=True))


def import_city(conn, city, records, proof, *, batch_size=100, dry_run=False):
    if not isinstance(conn, psycopg.Connection) or conn not in _VERIFIED_CONNECTIONS:
        raise SafetyError('Use connect_test to verify the disposable target before importing')
    if batch_size < 1:
        raise ValueError('Batch size must be positive')
    rows = prepare_rows(city, records, proof)
    source = f'{city}_cycling'
    stats = dict(source_key=source, mode='full' if proof['complete'] else 'pilot', source_count=proof['reported_count'],
                 fetched=len(rows), valid_geometries=sum(r['geometry_status'] == 'valid' for r in rows),
                 rejected_geometries=sum(r['geometry_status'] == 'rejected' for r in rows),
                 missing_geometries=sum(r['geometry_status'] == 'missing' for r in rows),
                 missing_municipal_ids=sum(r['municipal_asset_id'] is None for r in rows),
                 categories=dict(Counter(r['normalized_category'] for r in rows)),
                 inserted=0, updated=0, unchanged=0, committed=0, failed_records=0,
                 dry_run=dry_run, retrieval_complete=False)
    commit_attempted = False
    try:
        with conn.transaction(), conn.cursor() as cur:
            if not dry_run:
                cur.execute('select pg_advisory_xact_lock(hashtextextended(%s, 0))', ('cycling_import:' + source,))
            cur.execute(f'select source_record_id, {EXISTING} from cycling.infrastructure_features where source_key=%s', (source,))
            existing = cur.fetchall()
            planned = plan_rows(rows, existing)
            counts = Counter(action for _, _, action in planned)
            stats['retained_not_seen'] = len({r['arcgis_object_id'] for r in existing} - {r['arcgis_object_id'] for r in rows})
            if dry_run:
                stats.update(would_insert=counts['inserted'], would_update=counts['updated'], would_leave_unchanged=counts['unchanged'])
                return stats
            cur.execute("""insert into cycling.sources as current
                (source_key,publisher,municipality,source_url,arcgis_item_id,object_id_field,municipal_asset_field,
                 native_srid,licence_url,attribution,metadata,publication_revision,dataset_kind,identifier_stability)
                values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'infrastructure','current_capture_only')
                on conflict(source_key) do update set publisher=excluded.publisher, municipality=excluded.municipality,
                source_url=excluded.source_url,arcgis_item_id=excluded.arcgis_item_id,object_id_field=excluded.object_id_field,
                municipal_asset_field=excluded.municipal_asset_field,native_srid=excluded.native_srid,
                licence_url=excluded.licence_url,attribution=excluded.attribution,metadata=excluded.metadata,
                publication_revision=excluded.publication_revision,checked_at=now(),updated_at=now()""", source_values(city, proof))
            run = uuid4()
            stats['import_id'] = str(run)
            cur.execute('insert into cycling.import_runs(import_id,source_key) values (%s,%s)', (run, source))
            for offset in range(0, len(planned), batch_size):
                with conn.transaction():  # Batch savepoint, inside the atomic municipality transaction.
                    values = []
                    for key, row, action in planned[offset:offset + batch_size]:
                        content = [Jsonb(row[c]) if c in JSON_COLUMNS else row[c] for c in CONTENT]
                        values.append((source, key, *content, run, action != 'unchanged'))
                    cur.executemany(UPSERT, values)
            cur.execute('select count(*) as count from cycling.infrastructure_features where source_key=%s and import_id=%s', (source, run))
            if cur.fetchone()['count'] != len(rows):
                raise ImportValidationError('Database rows do not reconcile with the captured source')
            stats.update(inserted=counts['inserted'], updated=counts['updated'], unchanged=counts['unchanged'],
                         committed=len(rows), retrieval_complete=proof['complete'])
            cur.execute("""update cycling.import_runs set completed_at=now(),reported_count=%s,fetched_count=%s,
                unique_object_ids=%s,valid_geometry_count=%s,rejected_geometry_count=%s,retrieval_complete=%s,
                id_set_sha256=%s,audit=%s where import_id=%s""",
                        (proof['reported_count'],len(rows),len(rows),stats['valid_geometries'],
                         stats['rejected_geometries'] + stats['missing_geometries'],proof['complete'],
                         proof.get('id_set_sha256'),Jsonb(stats),run))
            commit_attempted = True
    except (psycopg.Error, ValueError) as exc:
        uncertain = commit_attempted and isinstance(exc, (psycopg.OperationalError, psycopg.InterfaceError))
        stats.update(inserted=0, updated=0, unchanged=0, committed=0, failed_records=len(rows), retrieval_complete=False,
                     error=f'{type(exc).__name__}' + (f' ({exc.sqlstate})' if isinstance(exc, psycopg.Error) and exc.sqlstate else ''))
        attempted_run = stats.pop('import_id', None)
        if uncertain:
            stats.update(committed=None, failed_records=None, commit_outcome='unknown', attempted_import_id=attempted_run,
                         failure_reason='Commit acknowledgement was lost; verify this import run before retrying')
        if isinstance(exc, ImportValidationError):
            stats['failure_reason'] = str(exc)
    return stats


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database-url', help=f'Explicit disposable test DSN; otherwise only {TEST_DSN_ENV} is read')
    parser.add_argument('--docker-container', required=True)
    parser.add_argument('--municipality', choices=['all', *MUNICIPALITIES], default='all')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--limit', type=int, help='Pilot records per city; default 30')
    mode.add_argument('--full', action='store_true')
    parser.add_argument('--batch-size', type=int, default=100)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--report', type=Path)
    args = parser.parse_args(argv)
    limit = None if args.full else (args.limit if args.limit is not None else 30)
    if args.batch_size < 1 or args.batch_size > 1000 or (limit is not None and limit < 1):
        parser.error('Use a positive record limit and batch size between 1 and 1000')
    report = dict(started_at=datetime.now(UTC).isoformat(), mode='full' if args.full else 'pilot',
                  dry_run=args.dry_run, pilot_limit=limit, municipalities={}, success=False)
    active_city = None
    try:
        dsn = args.database_url or os.environ.get(TEST_DSN_ENV, '')
        with connect_test(dsn, args.docker_container, args.dry_run) as conn:
            for city in MUNICIPALITIES if args.municipality == 'all' else [args.municipality]:
                active_city = city
                records, proof = capture(city, min(args.batch_size, 100), max_records=limit)
                result = import_city(conn, city, records, proof, batch_size=args.batch_size, dry_run=args.dry_run)
                report['municipalities'][city] = result
                if 'error' in result:
                    break
            report['success'] = all('error' not in result for result in report['municipalities'].values())
            active_city = None
    except (OSError, ValueError, psycopg.Error) as exc:
        # Connection/SQL errors can include credentials or source payloads: never echo exception details.
        report['error'] = str(exc) if isinstance(exc, (SafetyError, ImportValidationError)) else type(exc).__name__
        if active_city:
            report['failed_municipality'] = active_city
    report['finished_at'] = datetime.now(UTC).isoformat()
    if args.report:
        write_json(args.report, report)
    print(json.dumps(report, indent=2))
    return 0 if report['success'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
