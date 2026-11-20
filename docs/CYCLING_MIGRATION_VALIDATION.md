# Unapproved cycling SQL: disposable PostGIS validation

The **three-table SQL is not approved for deployment**. Its only copy is in `supabase/proposals/`, so `supabase db push` cannot apply it. The Docker harness executes this proposal explicitly only in its own disposable databases and records the tested path and SHA-256. No Supabase connection or deployment occurred. Promotion into `supabase/migrations/` requires separate approval.

SQL tested: [`20261119000000_cycling_foundation.sql`](../supabase/proposals/20261119000000_cycling_foundation.sql).

Proposal SHA-256: `3b93fff4398360d899151c68d10cbdbed300b742d7004b457be08cdc27ec6361` (file bytes at validation time).

## Discrepancies found and corrected

- Restoring commit `7105e4c` restored nine tables, 25 indexes and nine policies. Current code and SQL tests expect only `sources`, `import_runs` and `infrastructure_features`. The six unused graph/match/traffic tables and their indexes/policies were removed again, preserving the three-table definitions, constraints and indexes exactly as reviewed.
- The importer columns and types, composite `ON CONFLICT (source_key, source_record_id)` key, unique source/OID constraint, source/import foreign keys, geometry serialization and backend-role grants were already compatible. No importer changes were required.
- Deployment has now explicitly been confirmed as unapproved. The restored deployable copy was removed after verifying its DDL matched the proposal; there is one canonical SQL file under `supabase/proposals/`.
- The harness tests that canonical proposal and the regression test enforces its absence from the automatic deployment directory. Documentation and manual commands now consistently use the same location.

## Isolation and environment

- Docker image `postgis/postgis:16-3.5`, PostgreSQL 16.9 / PostGIS 3.5.2.
- A new uniquely named test container, loopback-only port, tmpfs PostgreSQL data, no project mounts or persistent volumes.
- Two fresh `template0` databases: PostGIS installed by the proposal in `public`, and preinstalled in `extensions`.
- The alternate-layout fixture grants the backend USAGE on its existing `extensions` schema. That is a test-environment prerequisite, not a production privilege change.
- Synthetic `anon`, `authenticated`, `service_role` and importer roles. Backend checks use a non-owner role with neither superuser nor BYPASSRLS rights.

## Local SQL execution

Both layouts passed the explicit SQL application and [rollback-only SQL checks](../supabase/tests/cycling_foundation.sql):

| Object | Verified count |
|---|---:|
| Cycling tables | 3 |
| Valid/ready indexes | 10 |
| GiST spatial indexes | 1 |
| Backend-only RLS policies | 3 |

Only `cycling.sources`, `cycling.import_runs` and `cycling.infrastructure_features` are created. The harness checks the exact table list after import.

The proposal uses `CREATE SCHEMA cycling` deliberately: a pre-existing schema requires review rather than silently reusing a possibly incompatible installation. Deployment must not be performed by manually rerunning this file against an unknown database.

## Checks executed

- Source-scoped keys/OID uniqueness, duplicate civic IDs retained as distinct records, and repeatable upserts.
- Completed-capture counts and source/import-run foreign keys.
- Valid MultiLineString4326 storage, multipart retention, missing/rejected geometry, required rejection reasons, wrong SRID/type and empty-geometry rejection.
- `ST_Intersects`, projected EPSG:26917 lengths, and GiST index usability verified with `EXPLAIN` (not a production performance benchmark).
- Lifecycle and raw-JSON constraints; optional NULL values accepted; protection not inferred.
- Backend SELECT/INSERT/UPDATE/DELETE through the existing role policy.
- Browser-role ACL denial plus independent RLS SELECT/INSERT/UPDATE/DELETE rejection after temporary grants; all fixture grants/data roll back.
- Eight importer integration cases, including a failed later batch rolling back its whole municipality, and explicit uncertainty when a COMMIT acknowledgement is lost.

The complete backend suite passed **254 tests**, including **8 database integration cases**, and Ruff passed. The proposal was checked in both PostGIS layouts after removing the deployable copy; this focused recheck did not refetch unchanged live datasets. Its local-only report is `backend/data/processed/CYCLING_SCHEMA_VALIDATION.json`. Earlier real municipal imports and full-repeat counts for the same three-table DDL are summarized in [CYCLING_IMPORT_VALIDATION.md](CYCLING_IMPORT_VALIDATION.md); their report remains `backend/data/processed/CYCLING_IMPORT_VALIDATION.json`.

## Cleanup and deployment limits

The harness verifies its task token before removing its own container. Both tmpfs databases were removed with it, and follow-up listing found no task-labelled container. No existing container, volume, image or network was removed; cached images are retained. No walking/application tables or services were modified.

Actual Supabase migration history, any manually applied older cycling schema, deployed extension permissions, backend roles and licensing still require separate review and approval. This validation changes no database outside the disposable test container, no Git history and no hosted deployment state.
