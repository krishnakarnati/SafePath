# Cycling infrastructure importer — Step 2B.2

`pipeline.cycling_import` imports real municipal infrastructure into **verified disposable local Docker databases only**. It cannot deploy a migration or connect to Supabase. There is no production override. Walking data, frontend code, traffic acquisition, graph construction, spatial edge matching and scoring remain unchanged.

## Architecture and tables

The importer uses the existing shared ArcGIS client, `cycling_audit.capture`, category normalizer and WGS 84 geometry validation. Capture now accepts an optional pilot limit; existing full-audit callers retain their full-capture behaviour. It verifies the source count/index before and after retrieval even for a pilot, but marks every pilot explicitly incomplete, including when its limit exceeds the available count.

Database access uses the same **psycopg 3** and `Jsonb` adapters as the existing backend loaders. No new database library or ingestion framework was added. Required packages already belong to the backend: psycopg, Shapely, pyproj and the development pytest/Ruff tools; local integration testing additionally needs Docker/PostGIS.

Only these existing tables are written:

- `cycling.sources`: source URL, publisher, municipality, item ID, native CRS/fields, original layer/item metadata, attribution and available licence URL. Waterloo's unknown item-specific licence remains NULL; `licence_verified_at` is not fabricated. Cambridge's required credit is preserved.
- `cycling.import_runs`: capture counts, ID-set hash, mode/completeness, geometry counts, timestamps and import statistics.
- `cycling.infrastructure_features`: source-scoped identity, original municipal/OID identifiers, raw attributes/geometry/CRS, normalized categories and lifecycle, nullable source update date, validation state/reason, MultiLineString4326 and import provenance/timestamps.

All other cycling tables and all public application tables are untouched. In particular there are no inserts into graph, match or traffic tables.

## Identity, updates and rejected geometry

Initially unique civic IDs use `asset:<municipal ID>` as the source record key. Missing or duplicate civic IDs use explicit `oid:<ArcGIS OID>` keys rather than merging physical features. Both are scoped by `source_key`. Established record keys are retained on later imports, including when a missing civic ID becomes known.

Uniqueness in today's publication does not prove future identifier durability. If an existing OID changes municipal identity, or a known civic ID moves to an unfamiliar OID, the importer fails that city's transaction for explicit reconciliation. It does not guess which asset survived a republish. A duplicate outside a pilot can likewise require reviewed reconciliation later; the importer prefers a clear failure over silently merging or deleting records.

Attribute/geometry changes update existing rows using parameterized upserts. Content comparison excludes bookkeeping timestamps/import IDs, so unchanged content is counted separately. `first_imported_at` is preserved; changed records advance `last_imported_at`; every observed row advances `last_seen_at` and records its latest import run. `source_updated_at` uses Kitchener's published `UPDATE_DATE` epoch milliseconds where available; installation dates are not treated as update dates. Existing independently established protection values are preserved; municipal category labels never create a protection flag.

Unknown categories/statuses remain explicit. Missing or invalid geometry is **stored as a raw record**, with normalized geometry NULL and `geometry_status=missing/rejected` plus a reason. Valid single lines are promoted to MultiLineString, multipart lines retain their parts, and geometry is stored as SRID 4326 using the shared longitude/latitude conversion. Invalid/missing source object IDs or inconsistent capture counts abort before row writes. No fabricated geometry or source identifiers are generated.

## Transactions and completeness

The commit boundary is **one municipality**, with configurable batch savepoints inside it. A failure in any batch rolls back the city's feature changes, source metadata and import-run entry, including earlier successful batches in that city. Already committed earlier cities remain intact and are reported independently. The process stops at the first failed city.

The importer serializes its own same-source imports using a transaction-scoped advisory lock. It never truncates tables, deletes records, marks unseen features inactive or performs destructive reconciliation. `retained_not_seen` reports old records outside the current selection. It is expected for pilots; in full mode it flags retained records absent from the current publication for separate investigation.

Library calls also require a connection returned by `connect_test`; passing an arbitrary psycopg connection cannot bypass the CLI target checks. If the connection fails while acknowledging COMMIT, the importer reports `commit_outcome=unknown`, `committed=null` and the attempted import UUID rather than claiming a confirmed rollback. Verify that UUID in `cycling.import_runs` through a newly verified connection before retrying. Confirmed SQL/constraint failures continue to report zero committed rows.

The JSON report separates `fetched`, `committed`, `inserted`, `updated`, `unchanged`, `rejected_geometries`, `missing_geometries` and `failed_records`. Rejected geometry is counted independently because its raw record can still be committed. After a confirmed transactional rollback, all commit/action counters for that city are zero and `failed_records` counts the uncommitted input rows, not the number of individual bad features. Such failed cities have no committed import-run entry; preserve the CLI JSON report for their audit trail. A lost commit acknowledgement is explicitly uncertain, as described above, and must be reconciled using its attempted run UUID. A fetch failure reports the municipality and never starts its database import.

Only a full verified capture whose rows reconcile in the database can set `retrieval_complete=true`. A pilot may write real rows but never claims completeness. Full capture completeness still means all **published IDs**, not all real-world infrastructure or an atomic ArcGIS server snapshot; the limitations from Step 2B.1 remain.

## Connection safety

No `DATABASE_URL`, default DSN, pgpass or production connection is read implicitly. Supply either `--database-url` or the dedicated **`SAFEPATH_CYCLING_TEST_DATABASE_URL`**; the environment variable avoids putting a password in shell arguments. A dry run still requires an explicit verified local connection.

Before connecting, the importer requires:

1. Literal `127.0.0.1` TCP host, an explicit non-5432 mapped port, database name `cycling_test_*`, role `cycling_importer`, and an allowlist of libpq options. Nonlocal/Supabase hosts, service definitions, alternate host addresses and connection redirection options are refused.
2. An explicitly named Docker container labelled `safepath.cycling-test=true`, with a unique `safepath.cycling-test-token` label. It must be running, unprivileged, use tmpfs for PGDATA, have no persistent/project mounts and bind its PostgreSQL port only to loopback. The supplied port must match that container.
3. After connecting, a matching database comment `safepath disposable cycling test:<token>`, the expected database/user, a non-superuser/non-bypass backend role, existing RLS-enabled cycling tables and a separate table owner.

The synthetic login role inherits existing `service_role` policies; RLS is never disabled. Libpq service/options/password environment overrides must be unset to avoid ambient connection behaviour. Errors and reports omit connection strings/passwords; the test harness also redacts captured subprocess output. Never copy the test DSN into the frontend or commit it.

Dry-run connections enable server-enforced `default_transaction_read_only=on`. The importer predicts `would_insert`, `would_update` and `would_leave_unchanged` without modifying sources, features, runs or timestamps. `committed=0` during a dry run.

## Run the complete disposable validation

From the repository root:

```bash
cd backend
uv sync --extra pipeline
uv run --locked python tests/validate_cycling_import.py
```

The harness creates unique test resources, synthetic least-privileged roles and two databases (PostGIS in `public` and `extensions`), explicitly applies the unapproved `supabase/proposals/20261119000000_cycling_foundation.sql`, runs SQL/RLS and importer integration tests, then performs real dry-run/pilot/repeat/update/full/repeat imports. It also runs the complete backend suite and Ruff. The report records the tested SQL path and SHA-256. No cycling SQL is present in the deployment migration directory. Passwords exist only in process memory/environment. The task-labelled container and its tmpfs databases are removed in `finally`, even on failure. Docker images are left alone; no volume/network/image pruning occurs. Results are written to the Git-ignored `backend/data/processed/CYCLING_IMPORT_VALIDATION.json` without credentials or raw feature downloads. Nothing is loaded into Supabase.

Ordinary backend tests do not create containers or contact live datasets. PostgreSQL integration tests are skipped unless both the dedicated DSN and `SAFEPATH_CYCLING_TEST_CONTAINER` are explicitly set; their fixtures roll back. The harness supplies these only to its own test subprocesses.

## Manual disposable setup and importer commands

The following is an alternative to the automatic harness. Run from the repository root in a bash shell (including Git Bash on Windows). Values are scoped to new test resources; no production URL is needed.

```bash
# Prevent Git Bash on Windows from rewriting paths inside the Docker container.
export MSYS_NO_PATHCONV=1
cycling_token="$(python -c 'import uuid; print(uuid.uuid4().hex)')"
cycling_name="safepath-cycling-import-${cycling_token:0:12}"
cycling_db="cycling_test_${cycling_token:0:12}"
export POSTGRES_PASSWORD="$(python -c 'import secrets; print(secrets.token_hex(16))')"
docker run --name "$cycling_name" --label safepath.cycling-test=true --label "safepath.cycling-test-token=$cycling_token" --tmpfs /var/lib/postgresql/data:rw,size=512m -p 127.0.0.1::5432 -e POSTGRES_PASSWORD -d postgis/postgis:16-3.5
docker exec "$cycling_name" pg_isready -h 127.0.0.1 -U postgres
# Continue only once TCP reports accepting connections; rerun pg_isready if necessary.
docker exec -i "$cycling_name" psql -U postgres -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE anon NOSUPERUSER NOBYPASSRLS;
CREATE ROLE authenticated NOSUPERUSER NOBYPASSRLS;
CREATE ROLE service_role NOSUPERUSER NOBYPASSRLS;
CREATE ROLE cycling_importer LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '$POSTGRES_PASSWORD';
GRANT service_role TO cycling_importer;
SQL
docker exec "$cycling_name" createdb -U postgres -T template0 "$cycling_db"
printf "COMMENT ON DATABASE %s IS 'safepath disposable cycling test:%s';\n" "$cycling_db" "$cycling_token" | docker exec -i "$cycling_name" psql -U postgres -v ON_ERROR_STOP=1
docker cp supabase/proposals/20261119000000_cycling_foundation.sql "${cycling_name}:/tmp/migration.sql"
docker exec "$cycling_name" psql -U postgres -d "$cycling_db" -v ON_ERROR_STOP=1 -f /tmp/migration.sql
cycling_port="$(docker inspect --format '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}' "$cycling_name")"
export SAFEPATH_CYCLING_TEST_DATABASE_URL="host=127.0.0.1 port=$cycling_port dbname=$cycling_db user=cycling_importer password=$POSTGRES_PASSWORD"
cd backend
```

Do not print the environment variable. With that test connection and container still running:

```bash
# Predict changes only; no database writes.
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --limit 30 --dry-run
# Small real import, then repeat to verify unchanged rows.
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --limit 30 --batch-size 10
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --limit 30 --batch-size 10
# Full live capture, then repeat; no hardcoded source counts.
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --full --batch-size 100
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --full --batch-size 100
```

`--municipality` also accepts `waterloo`, `kitchener` or `cambridge`. Default mode is a 30-record-per-city pilot. `--full` and `--limit` are mutually exclusive; SQL batch sizes are 1–1,000, while ArcGIS fetch batches retain the existing conservative cap of 100. `--report data/processed/cycling_import_local.json` saves a sanitized report in a Git-ignored location.

After manual testing, remove only the container just created and clear the test credentials:

```bash
docker rm -f "$cycling_name"
unset SAFEPATH_CYCLING_TEST_DATABASE_URL POSTGRES_PASSWORD MSYS_NO_PATHCONV
```

There are no persistent volumes to remove. Do not use Docker prune or delete unrelated containers.

## Failures and future deployment

- **Docker/identity refusal:** check the exact mapped loopback port, labels, tmpfs mount, database marker and dedicated login role. Do not weaken validation or substitute production credentials.
- **Environment override refusal:** unset the listed `PG*` service/options/password variables in this test terminal. The normal application's `DATABASE_URL` remains unused.
- **ArcGIS timeout/count change:** nothing from that unverified city is written. Retry after the source settles; review already committed earlier-city results rather than assuming the whole invocation rolled back.
- **Identity reconciliation error:** review service republishing, duplicate civic IDs and the recorded OID mapping. Do not delete existing rows or force a remap to make the import pass.
- **Constraint/SQL error:** the whole city rolls back; the report includes the exception class and SQLSTATE without source payloads or credentials. Check the migration and raw source shape in a separate local investigation.
- **RLS error:** use the documented backend-role membership and existing policy. Do not grant browser roles access or disable RLS.

The importer is ready for local controlled review/testing. **It is intentionally not enabled for Supabase deployment.** A separate authorized change must review a production target policy, migration history/any older cycling schema, backend roles and extension permissions, provider identifier contracts, Waterloo licensing, staging/backup procedures and deployment approval. Source-removal reconciliation remains a separate design and is disabled. Regional and traffic datasets remain excluded. See [the foundation audit](CYCLING_DATA.md) for continuing licensing, geometry, identifier and coverage limits.
