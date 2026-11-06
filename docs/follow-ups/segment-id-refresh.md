# Follow-up: weekly network rebuilds can change segment IDs

Problem

- The walk network is rebuilt each refresh (`pipeline.fetch` + `pipeline.build`).
- That rebuild can change OSM segment IDs and adjacency ordering even when the overall network is almost the same.
- Existing `segment_reports` and user-study records refer to the old segment IDs and can become orphaned after a refresh.

Proposed fix

- Keep a stable segment version or stable hash alongside each segment ID.
- Migrate old reports from previous segment IDs to the new mapping when a rebuild changes the graph.
- Consider freezing the walk network for a period and warning users before any rebase.

Related work

- Refresh workflow: `.github/workflows/refresh-data.yml`
- Data load safety: `backend/pipeline/load_postgis.py`
