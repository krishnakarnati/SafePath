# Step 2B.2 — real cycling import validation

All writes were performed in a new disposable local Docker container on **2026-11-19**. **No Supabase connection, migration or data write occurred.** The container and both tmpfs test databases were removed. The cached PostGIS image was retained; no unrelated containers, volumes, networks or images were removed.

The reproducible evidence is `backend/data/processed/CYCLING_IMPORT_VALIDATION.json` (generated locally, not tracked). Commands, connection requirements, limitations and architecture are in [CYCLING_IMPORT.md](CYCLING_IMPORT.md).

## Files and tables

Added:

- `backend/pipeline/cycling_import.py`: protected test-target connection, mapping, identity reconciliation, transactional upserts and CLI reports.
- `backend/tests/test_cycling_import.py`: deterministic mapping, identity, connection-safety and failure tests.
- `backend/tests/test_cycling_import_postgis.py`: opt-in database integration tests.
- `backend/tests/validate_cycling_import.py`: complete disposable/live-source validation and scoped cleanup.
- `docs/CYCLING_IMPORT.md` and this human/machine validation report.

Extended `backend/pipeline/cycling_audit.py` with an explicitly incomplete pilot capture and its regression tests. The current three-table SQL has been restored under `supabase/migrations/` and is now the validation harness's actual target; its pending deployment is separate from these local tests. Generated JSON reports live under the ignored `backend/data/processed/` directory. Existing pedestrian pipelines are unchanged.

Only `cycling.sources`, `cycling.import_runs` and `cycling.infrastructure_features` receive importer writes. No raw municipal records were inserted into walking, graph, matching or traffic tables.

## Actual fetched and committed counts

Live source totals remained equal to the previous audit; counts were fetched again, not hardcoded.

| Municipality | Current published | Pilot fetched / committed | Pilot repeat unchanged | Full fetched / committed | Full repeat unchanged |
|---|---:|---:|---:|---:|---:|
| Waterloo | 1,024 | 30 / 30 | 30 | 1,024 / 1,024 | 1,024 |
| Kitchener | 1,629 | 30 / 30 | 30 | 1,629 / 1,629 | 1,629 |
| Cambridge | 1,541 | 30 / 30 | 30 | 1,541 / 1,541 | 1,541 |
| **Total** | **4,194** | **90 / 90** | **90** | **4,194 / 4,194** | **4,194** |

Every pilot stored `retrieval_complete=false`; both full imports stored verified complete captures. A preliminary pilot dry run fetched 30 records per city, predicted 90 inserts and committed **zero** records. A database query confirmed it did not even create source metadata.

Because the first full run followed the 90-record pilot:

| Municipality | First full inserts | First full updates | First full unchanged | Rejected/missing geometry |
|---|---:|---:|---:|---:|
| Waterloo | 994 | 0 | 30 | 0 / 0 |
| Kitchener | 1,599 | 0 | 30 | 0 / 0 |
| Cambridge | 1,511 | 0 | 30 | 0 / 0 |
| **Total** | **4,104** | **0** | **90** | **0 / 0** |

The second full run inserted **0**, updated **0**, and recognized **4,194 unchanged** records. The total row count remained **4,194**, not doubled. No full-import records were retained outside the fetched ID sets, rejected or missing in this live capture.

## Database, geometry and security results

PostgreSQL **16.9 / PostGIS 3.5.2**, image ID `sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07`. Integration tests used an `extensions` PostGIS layout; real municipal imports used `public`. Both layouts passed the existing migration/constraint/RLS SQL suite before importer testing.

- All **4,194** rows had unique source-scoped record IDs and ArcGIS OIDs; duplicate count **0**.
- All **4,194** stored geometries were valid SRID-4326 MultiLineStrings produced by the shared per-vertex WGS 84 validation. Spatial intersection queries over the KWC envelope retrieved all **4,194**.
- Database category distributions exactly matched the current fetched/normalized records, including Cambridge's one `unknown` category and Waterloo's distinct `raised_cycle_track` category. The machine report lists every normalized category/count.
- All three sources retained municipal IDs, ArcGIS IDs/item IDs, raw attributes/native geometry/reference, source metadata and attribution. Cambridge's mandatory licence credit is retained; Waterloo's item-specific licence remains unverified/NULL.
- No protection flags were inferred; all real imported values remained NULL.
- Synthetic least-privileged `cycling_importer` used inherited `service_role` policies, with neither superuser nor BYPASSRLS rights and no table ownership. The SQL tests verified browser-role privilege denial and independent RLS rejection after temporary grants, all rolled back.
- The database contains exactly the three importer tables. Unused graph, match and traffic tables are not created.

## Controlled update and rollback

A two-record Waterloo capture was used for a controlled fixture update. One record's raw attribute and geometry were changed; the importer reported **1 updated, 1 unchanged, 0 inserted**. Restoring the original capture reported the same counts. The other 28 pilot records were retained throughout, proving the partial import did not delete unseen rows. No fixture change remained before full import.

The failure integration test deliberately invalidated a lifecycle value in the **second** single-record batch of a three-record city import. PostgreSQL rejected it with SQLSTATE **23514**. The importer reported **0 committed, 0 inserted and 3 failed/uncommitted records**; queries found no surviving feature, source or import-run rows from that failed municipality. Earlier successful batches rolled back with the outer city transaction. This is synthetic failure testing, separate from the successful real-data import counts above.

Tests also covered missing/raw rejected geometry retention, unknown categories, all municipal adapters, repeat/update detection, partial-import preservation, connection refusal, ignored production defaults and a server-enforced read-only dry-run connection.

The final review added a library-entrypoint guard: arbitrary connections cannot bypass the Docker verification by calling `import_city` directly. It also added a simulated lost-commit-acknowledgement test. That test confirmed the importer reports an **unknown** outcome, NULL committed count and an attempted run UUID rather than falsely claiming a rollback when rows may exist. Both checks passed in the final suite.

## Test execution and cleanup

- Focused disposable importer integration run: **8 passed**, including the lost-commit-acknowledgement case.
- Complete current backend suite against the restored migration, including all database integration cases: **254 passed**.
- Ruff: **all checks passed**.
- Migration/SQL RLS suite: **passed in both extension layouts**.
- Real dry-run, pilot, repeat, controlled update/restore, full import and full repeat: **passed**.
- Cleanup: task-token-verified container removed successfully; tmpfs data removed with it, no persistent volumes created. Follow-up Docker listing found no task-labelled container.

The harness generates its temporary password in memory, redacts captured test output and does not persist DSNs or credentials in the report. Generated feature datasets are not added to Git. The machine report contains statistics and provenance only.

## Rerun and deployment status

From the repository root:

```bash
cd backend
uv sync --extra pipeline
uv run --locked python tests/validate_cycling_import.py
```

For individual importer invocations after the documented disposable setup:

```bash
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --limit 30 --dry-run
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --limit 30 --batch-size 10
uv run --locked python -m pipeline.cycling_import --docker-container "$cycling_name" --municipality all --full --batch-size 100
```

**Ready for local controlled use and deployment review; intentionally not enabled for Supabase.** The dedicated importer currently rejects Supabase/nonlocal targets. A separate authorized deployment change must resolve actual migration history/older-schema state, production target verification, backend roles, provider ID update contracts, Waterloo licensing and staging/deployment procedures. Regional and traffic datasets remain excluded, and source-removal reconciliation remains disabled. Step 2B.2 stops here.
