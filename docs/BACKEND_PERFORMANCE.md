# Backend performance

These optimizations retain the existing walking and cycling algorithms, full KWC
coverage, all three alternatives, candidate scales, temporal refinements, access
checks, geometry precision, exclusions, reports, feedback and Buddy Matching.
They do not change the frontend debounce, worker count or hosting configuration.

## Request processing

- Walking/cycling route and business/help layer responses serialize directly with
  the existing `orjson` dependency. JSON field names and values are unchanged.
- Gzip uses level 6 instead of 9. Streetlight JSON and gzip bytes are prepared once
  per loaded dataset, with representation-specific ETags and `Vary: Accept-Encoding`.
  Only this public layer is HTTP-cached; personal route responses are not cached.
- Cycling searches retain compact paths and render only distinct candidates.
  Snapping candidates, exact baseline distances and candidate temporal evaluations
  are reused within that request. All search scales and refinement passes remain.
- Cycling business associations use per-edge offsets instead of scanning the full
  association list for each candidate. Association order and repeated-edge behavior
  are preserved.
- Walking searches share CSR topology, with separate weights for every request.
  Full-graph scoring states have a two-entry per-request bound to avoid increasing
  memory with every stop. POI association indices and date-specific sun times are
  reused; traversal times, holidays, DST and building checks are still evaluated.
- Only one expired report refresh runs at once. Identical effective penalties and
  recent-area state retain their identity so Buddy caches survive unchanged refreshes.
  Changed penalties, decay, area details and expiry continue to invalidate them.
- Walking, cycling and Buddy search handlers check for disconnected callers at safe
  calculation boundaries. CPU work remains in the thread pool; cancellation is
  request-local and does not interrupt shared cache initialization or writes.

## Startup and memory

The checksummed cycling runtime derivative compiles from compact node/edge records
instead of recreating NetworkX adjacency dictionaries. Exact directed parallel
edges are retained. Edge records also use dataclass slots.

The loaded cycling graph keeps its ~385,000 directed edges and ~190,000 nodes in arrays
(`safepath/cycling_storage.py`) rather than one Python object each. `router.edges[i]`,
`node_index`, `node_attributes`, `edge_for_pair`/`endpoint_best` and the comfort engine's
`index` keep their interfaces and return identical values; values that can't be stored
exactly in an array (non-line or 3D geometry, unexpected types) are kept as the original
objects. Small bounded caches (at most 32,768 edges and 16,384 entries per lookup) keep
repeated route searches as fast as before. The runtime derivative is read line by line
straight into these arrays (`cycling_runtime.read`), so no per-edge objects outlive their
line; a file with values the arrays can't hold exactly is read record by record instead.
Measured locally on the KWC data (Windows, whole API including walking): resident memory
after a normal start fell from ~1,160 MiB to ~565 MiB and its peak from ~1,190 MiB to
~575 MiB (the cycling graph itself from ~800 MiB to ~120 MiB), with byte-identical cycling
responses on 60 representative trips and request times unchanged. The first start after a
code or data change still rebuilds from GraphML once (~2 minutes, peak ~1,130 MiB).

`processed/cycling_traffic/comfort_components.npz` is an optional numeric derivative
of the authoritative road/infrastructure SQLite caches. It stores full-precision
components, not user preferences or trips. It is bound to graph content, both cache
contents and component/model code, and checks its array checksum, names, dimensions,
types and finite values. Authoritative cache validation still runs before reuse.
Missing/stale/corrupt derivatives rebuild; write failures do not prevent routing.
Writes are atomic and use no pickle. Generated files remain ignored by Git.

After relevant code/data changes, the first startup can take longer while derivatives
rebuild and audits run. Subsequent startups reuse them on a persistent disk. Walking
continues to start independently of background cycling prewarming. No pipeline
download or hosted database migration is introduced.

Postgres walking startup reads bounded batches through server-side cursors within
one repeatable-read, read-only transaction. It keeps exact integer OSM identifiers
and builds the same feature arrays without retaining every database row tuple.
Supabase remains the source of truth; no potentially stale local database snapshot
fallback is added. File-based loading remains supported.

## Validation

Run from `backend`:

```bash
uv run pytest
uv run ruff check safepath tests/test_optimizations.py
```

`tests/test_optimizations.py` covers JSON equivalence, HTTP encoding/ETag behavior,
concurrent graph isolation, report refresh/cache invalidation, numeric derivative
integrity and warm reuse, read-only fallback, temporal association equivalence,
ASGI disconnect cancellation, HTTP errors, streamed Postgres reconstruction,
candidate rendering and baseline ETA reuse. Existing access, restriction, snapping,
multi-stop, temporal, holiday, feedback and Buddy tests continue to run.

Local before/after comparison also used four real KWC walking scenarios and six
cycling scenarios, including day/night, stops, avoided places, holiday and DST dates.
Response comparisons exclude only generated request IDs and compute timings.
They do not rely on less accurate routing or smaller coverage.

Local measurements are indicative, not Render latency or memory guarantees. For
example, level-6 compression reduced lighting compression from about 78 ms to
14 ms with approximately 1 KB more transferred. Cycling comfort-component loading
measured about 1.5 seconds with the derivative versus about 18 seconds previously;
this excludes graph loading and temporal attribution. The final warm full cycling
load measured about 9.5 seconds, with variability between runs. Measure deployed
latency and peak memory under representative concurrent traffic before changing
the instance size or number of workers. Current Buddy sessions remain in-process.

The local validation run passed 662 backend tests (including latency checks) and
172 frontend tests, plus backend lint, TypeScript and the production frontend build.
Eight database integration tests were skipped because local Docker was not running.
The streaming loader was exercised with bounded-cursor tests and feature/route
equivalence against the synthetic file store; it was not tested against hosted
Supabase and did not change any hosted data.
