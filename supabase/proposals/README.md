# Unapproved SQL proposals

Files here are excluded from the Supabase migration directory and are not applied by `supabase db push`.

`20261119000000_cycling_foundation.sql` defines only the three tables used by the cycling importer: `sources`, `import_runs` and `infrastructure_features`, all in the private `cycling` schema. Routing graphs, matches and traffic tables are deferred until code needs them.

The matching [migration](../migrations/20261119000000_cycling_foundation.sql) has now been restored. That migration is the current validation target; this proposal remains a reviewed reference, with a regression test keeping their DDL aligned. The proposal directory itself is excluded from `db push`, but the restored migration copy is eligible for automatic deployment when pending.

The Docker harness applies only the migration to its own disposable local databases, never both copies. It does not connect to Supabase. Hosted deployment still requires approval, actual migration-history checks and review of any older cycling schema, roles, extension placement and licensing.
