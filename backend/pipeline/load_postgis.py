"""Load the built feature store into Supabase (PostgreSQL + PostGIS).

    DATABASE_URL=postgresql://... uv run python -m pipeline.load_postgis

Replaces the feature tables in one transaction, so the API never sees a half-loaded store.
Feedback, reports, survey and study tables are left untouched.
"""

from __future__ import annotations

import os

import shapely
from psycopg.types.json import Jsonb

from pipeline.build import to_utm_xy
from pipeline.segment_identity import compose_mappings, map_segments, persisted_mappings
from safepath.store import load_from_file

FEATURE_TABLES = ["segment_pois", "segments", "walk_nodes", "pois", "streetlights"]


def _env_flag(name: str) -> bool:
    value = os.getenv(name, "").strip().lower()
    return value in {"1", "true", "yes", "on"}


def validate_feature_counts(current_counts: dict[str, int], new_counts: dict[str, int]) -> None:
    """Refuse a refresh that would sharply reduce the built feature store."""
    if _env_flag("SAFEPATH_ALLOW_LARGE_DATA_DROP"):
        return
    for key, minimum_ratio in {"segments": 0.8, "pois": 0.8, "lamps": 0.8}.items():
        previous = int((current_counts or {}).get(key, 0) or 0)
        if previous <= 0:
            continue
        current = int((new_counts or {}).get(key, 0) or 0)
        if current < previous * minimum_ratio:
            raise RuntimeError(
                f"Feature-store refresh would drop {key} from {previous} to {current}; "
                "refusing to replace the live data."
            )


def _line_wkt(coords) -> str:
    return "SRID=4326;LINESTRING(" + ",".join(f"{x} {y}" for x, y in coords) + ")"


def main():
    import psycopg

    s = load_from_file()
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn, conn.cursor() as cur:
        cur.execute("select value from build_meta where key = 'feature_store' limit 1")
        row = cur.fetchone()
        had_previous_store = row is not None
        previous_counts = {}
        if row and isinstance(row[0], dict):
            previous_counts = row[0].get("meta", {}).get("counts", {})

        # Snapshot old geometry and aliases before replacing the feature tables. The mapping
        # table is intentionally independent of segments so historical IDs remain auditable.
        cur.execute("select id, st_asbinary(geom) from segments order by id")
        old_rows = cur.fetchall()
        if had_previous_store and not old_rows and int(previous_counts.get("segments", 0) or 0) > 0:
            raise RuntimeError("Existing feature metadata has segments but no segment geometries; refusing refresh")
        try:
            cur.execute("select source_segment_id, current_segment_id, status, coverage "
                        "from segment_id_mappings")
            previous_mappings = cur.fetchall()
        except psycopg.errors.UndefinedTable as exc:
            raise RuntimeError(
                "Missing segment_id_mappings migration; apply Supabase migrations before refreshing."
            ) from exc

        validate_feature_counts(previous_counts, {
            "segments": len(s.seg_id),
            "pois": len(s.pois),
            "lamps": len(s.lamp_source),
        })

        old_geometries = (shapely.transform(shapely.from_wkb([r[1] for r in old_rows]), to_utm_xy)
                  if old_rows else [])
        old_segments = [(r[0], geom) for r, geom in zip(old_rows, old_geometries)]
        new_segments = [
            (s.seg_id[i], shapely.linestrings(to_utm_xy(s.segment_coords(i))))
            for i in range(len(s.seg_id))
        ]
        if had_previous_store:
            current_mappings = map_segments(old_segments, new_segments)
            mappings = compose_mappings(previous_mappings, current_mappings)
        else:
            mappings = []

        cur.execute(f"truncate {', '.join(FEATURE_TABLES)}")

        cur.execute("delete from segment_id_mappings")
        with cur.copy("copy segment_id_mappings "
                      "(source_segment_id, current_segment_id, status, coverage) from stdin") as cp:
            for mapping in persisted_mappings(mappings):
                cp.write_row((mapping.source_segment_id, mapping.current_segment_id,
                              mapping.status, mapping.coverage))

        with cur.copy("copy walk_nodes (idx, osm_id, geom) from stdin") as cp:
            for i, (osm_id, x, y) in enumerate(zip(s.node_osm_id.tolist(), s.node_lng, s.node_lat)):
                cp.write_row((i, osm_id, f"SRID=4326;POINT({x} {y})"))

        with cur.copy("copy segments (idx, id, u_idx, v_idx, name, highway, length_m, lit_fraction, "
                      "help_dist_m, geom) from stdin") as cp:
            for i in range(len(s.seg_id)):
                cp.write_row((i, s.seg_id[i], int(s.seg_u[i]), int(s.seg_v[i]), s.name[i], s.highway[i],
                              float(s.length[i]), float(s.lit_fraction[i]), float(s.help_dist[i]),
                              _line_wkt(s.segment_coords(i))))

        with cur.copy("copy pois (idx, id, kind, category, name, opening_hours, hours_source, "
                      "open_slots, geom) from stdin") as cp:
            for i, p in enumerate(s.pois):
                cp.write_row((i, p["id"], p["kind"], p["category"], p.get("name"),
                              p.get("opening_hours"), p.get("hours_source"), p.get("slots"),
                              f"SRID=4326;POINT({p['lng']} {p['lat']})"))

        poi_ids = [p["id"] for p in s.pois]
        with cur.copy("copy segment_pois (segment_id, poi_id, distance_m) from stdin") as cp:
            for seg, poi, d in s.links.tolist():
                cp.write_row((s.seg_id[int(seg)], poi_ids[int(poi)], d))

        with cur.copy("copy streetlights (source, geom) from stdin") as cp:
            for (x, y), src in zip(s.lamp_lnglat.tolist(), s.lamp_source):
                cp.write_row((src, f"SRID=4326;POINT({x} {y})"))

        doc = {"meta": s.meta, "study_area": s.study_area, "bounds": s.bounds}
        cur.execute("insert into build_meta (key, value) values ('feature_store', %s) "
                    "on conflict (key) do update set value = excluded.value, updated_at = now()",
                    (Jsonb(doc),))
    counts = {status: sum(m.status == status for m in mappings) for status in
              ("stable", "mapped", "split", "ambiguous", "unmatched")}
    print(f"loaded {len(s.seg_id)} segments, {len(s.pois)} POIs, {len(s.lamp_source)} light poles")
    print(f"segment ID refresh mapping: {counts}")


if __name__ == "__main__":
    main()
