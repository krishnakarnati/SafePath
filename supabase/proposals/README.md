# Unapproved SQL proposals

Files here are excluded from the Supabase migration directory and are not applied by `supabase db push`.

`20261119000000_cycling_foundation.sql` defines only the three tables used by the cycling importer: `sources`, `import_runs` and `infrastructure_features`, all in the private `cycling` schema. Routing graphs, matches and traffic tables are deferred until code needs them.

The disposable Docker validation harness applies this proposal explicitly to its own local databases. It does not connect to Supabase. Before promoting SQL into `supabase/migrations/`, obtain deployment approval, confirm actual migration history and any older cycling schema, and review roles, extension placement and licensing. Do not automatically promote or deploy it as part of another migration.
