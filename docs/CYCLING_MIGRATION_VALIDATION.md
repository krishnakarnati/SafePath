# Cycling SQL proposal: disposable PostGIS validation

The current **three-table proposal** was revalidated using `backend/tests/validate_cycling_import.py`. It remains unapproved for deployment and is stored outside `supabase/migrations/`, so `supabase db push` cannot pick it up. No Supabase connection or deployment occurred.

SQL tested: [`20261119000000_cycling_foundation.sql`](../supabase/proposals/20261119000000_cycling_foundation.sql).

Proposal SHA-256: `3b93fff4398360d899151c68d10cbdbed300b742d7004b457be08cdc27ec6361` (file bytes at validation time).

## Isolation and environment

- Docker image `postgis/postgis:16-3.5`, PostgreSQL 16.9 / PostGIS 3.5.2.
- A new uniquely named test container, loopback-only port, tmpfs PostgreSQL data, no project mounts or persistent volumes.
- Two fresh `template0` databases: PostGIS installed by the proposal in `public`, and preinstalled in `extensions`.
- The alternate-layout fixture grants the backend USAGE on its existing `extensions` schema. That is a test-environment prerequisite, not a production privilege change.
- Synthetic `anon`, `authenticated`, `service_role` and importer roles. Backend checks use a non-owner role with neither superuser nor BYPASSRLS rights.

## Proposal execution

Both layouts passed the explicit SQL application and [rollback-only SQL checks](../supabase/tests/cycling_foundation.sql):

| Object | Verified count |
|---|---:|
| Cycling tables | 3 |
| Valid/ready indexes | 10 |
| GiST spatial indexes | 1 |
| Backend-only RLS policies | 3 |

Only `cycling.sources`, `cycling.import_runs` and `cycling.infrastructure_features` are created. The six unused graph, match and traffic tables have been removed from the proposal. The harness checks the exact table list after import.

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

The complete backend suite passed **242 tests**, and Ruff passed. Real municipal imports and full-repeat counts are summarized in [CYCLING_IMPORT_VALIDATION.md](CYCLING_IMPORT_VALIDATION.md). The generated machine report is local-only at `backend/data/processed/CYCLING_IMPORT_VALIDATION.json`.

## Cleanup and deployment limits

The harness verifies its task token before removing its own container. Both tmpfs databases were removed with it, and follow-up listing found no task-labelled container. No existing container, volume, image or network was removed; cached images are retained. No walking/application tables or services were modified.

Actual Supabase migration history, any manually applied older cycling schema, deployed extension permissions, backend roles and licensing still require separate review and approval. This test does not authorize promotion into the deployment migration directory.
