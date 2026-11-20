# Unapproved SQL proposals

Files here are excluded from the Supabase migration directory and are not applied by `supabase db push`.

`20261119000000_cycling_foundation.sql` defines only the three tables used by the cycling importer: `sources`, `import_runs` and `infrastructure_features`, all in the private `cycling` schema. Routing graphs, matches and traffic tables are deferred until code needs them.

Cycling deployment is **not approved**. This is the only cycling schema SQL copy; there is no corresponding file in `supabase/migrations/`. A regression test enforces that separation so `db push` cannot deploy it accidentally.

The Docker harness applies this proposal explicitly only to its own disposable local databases. It does not connect to Supabase. Hosted deployment requires approval, actual migration-history checks and review of any older cycling schema, roles, extension placement and licensing before promoting SQL into `supabase/migrations/`.
