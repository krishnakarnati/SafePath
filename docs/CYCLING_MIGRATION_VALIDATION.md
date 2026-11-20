# Cycling migration: disposable PostGIS validation

Validated **2026-11-19**, completed at approximately **22:40 UTC**. This closes the local database-validation gap from Step 2B.1; it does **not** start Step 2B.2 or authorize a Supabase deployment.

## Environment and isolation

- Docker Server **29.9.2**, image `postgis/postgis:16-3.5`.
- Image digest: `sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07`.
- PostgreSQL **16.9**, PostGIS **3.5.2**, GEOS **3.9.0**, PROJ **7.2.1**.
- New container: `safepath-cycling-check-1795127878347`, ID `4fa37c982fae`.
- Network mode `none`, no host ports, no host/project mounts, no persistent volumes. PostgreSQL data used a dedicated 512 MB tmpfs mount.
- Synthetic database roles `anon`, `authenticated`, `service_role` were all **NOSUPERUSER / NOBYPASSRLS**, with no owner-role membership. Backend policy tests therefore exercised RLS rather than bypassing it.
- Only synthetic fixtures were inserted, inside transactions that rolled back. No municipal dataset ingestion, Supabase connection, application service startup or walking-table modification occurred.

Migration tested: [`20261119000000_cycling_foundation.sql`](../supabase/migrations/20261119000000_cycling_foundation.sql).

Migration SHA-256: `b1a2fe24aa4695b1179adbefd055bc1d0bac9dd40fa084b375674c36c1e7a65e` (file bytes at validation time).

## Execution results

Two fresh databases were created from `template0` inside the same disposable container:

| Database | Starting PostGIS placement | Migration | Expanded SQL checks |
|---|---|---|---|
| `cycling_plain` | Absent; migration installed it in `public` | PASS | PASS |
| `cycling_extensions` | Preinstalled in `extensions` | PASS | PASS |

For the alternate-placement database, the fixture setup granted `service_role` USAGE on the existing `extensions` schema so it could resolve PostGIS functions, matching the expected backend environment. That is an environment prerequisite, not a privilege granted by this migration. No public tables were created in this alternate-placement database.

Each migration committed successfully with:

- **9 cycling tables**, all with RLS enabled.
- **25 valid/ready indexes**, including **4 GiST** spatial indexes.
- **9 `backend_only` policies**, scoped to `service_role` for ALL operations.

Reapplying the migration to the existing `cycling_plain` schema failed as intended with `schema "cycling" already exists`. The failed transaction left the 9 tables, 25 indexes and 9 policies intact. The migration is intentionally guarded against silently reusing a potentially incompatible old schema; it is not an idempotent script to rerun manually.

## Checks executed

The expanded, reproducible suite is [`supabase/tests/cycling_foundation.sql`](../supabase/tests/cycling_foundation.sql), run with `psql -v ON_ERROR_STOP=1`. It passed in both database configurations.

| Area | Verified behaviour |
|---|---|
| Source-scoped identity | The same record/OID in two sources coexists; duplicate OIDs within a source are rejected. Duplicate civic asset IDs remain separate records. |
| Repeatable upserts | Three successive `ON CONFLICT` updates change attributes and import timestamps without increasing row count. |
| Capture constraints | A completed run cannot retain inconsistent fetched/reported counts; a feature cannot reference another source's import run. |
| Geometry | Valid single lines promoted to MultiLineString and multipart lines persist correctly. Empty geometry, missing geometry marked valid, wrong SRID and wrong geometry type are rejected. Rejected geometry requires a reason. |
| Spatial queries | `ST_Intersects` returns the expected fixtures; `ST_Transform` to EPSG:26917 produces a plausible metre length. `EXPLAIN` confirms the bounding-box query can use `cycling_infrastructure_geom_idx` with sequential scanning disabled. This checks index usability, not production-scale performance. |
| Data checks | Invalid lifecycle values, non-object raw JSON, negative AADT and nonfinite edge lengths are rejected; missing optional values are accepted. |
| Relationships | Directed endpoint foreign keys and infrastructure-match foreign keys reject orphans. Multiple records can match one edge, and one record can match multiple edges. |
| Traffic preparation | Separate synthetic year/direction observations can coexist; this exercises storage only, with no traffic acquisition or ingestion feature. |
| Backend access | A non-owner, non-bypass `service_role` can read infrastructure and insert, update and delete a source through the explicit policy. |
| Browser ACLs | Both `anon` and `authenticated` receive permission errors when attempting to read the private schema. |
| Independent RLS enforcement | After temporary in-transaction schema/table grants, both browser roles still see zero rows, update/delete zero rows, and cannot insert. This proves row policies independently of ACL denial. |
| Rollback | Fixtures and temporary grants roll back. Subsequent queries confirm zero source fixtures and no browser-role schema access. |

One negative test initially updated several match rows to the same absent record ID, hitting uniqueness before its intended foreign-key check. The fixture now targets one row. **No migration SQL changes were required.**

## Cleanup and remaining limits

The task-labelled container was verified before removal. Only that container and the previously absent `postgis/postgis:16-3.5` image downloaded for this test were removed. The tmpfs data disappeared with the container; no persistent volume or custom network had been created. Follow-up listings confirmed the test container and image were gone. No prune commands were used.

The migration is validated for these local PostgreSQL/PostGIS configurations. Actual Supabase migration history, any manually installed older cycling schema, deployed extension privileges and backend role configuration remain unverified. Confirm those read-only preflight checks, licensing and deployment authorization before Step 2B.2. No Supabase migration or data operation was performed here.
