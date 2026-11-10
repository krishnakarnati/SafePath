"""Load the built feature store into Supabase (PostgreSQL + PostGIS).

    DATABASE_URL=postgresql://... uv run python -m pipeline.load_postgis

Replaces the feature tables in one transaction, so the API never sees a half-loaded store.
Feedback, reports, survey and study tables are left untouched.
"""

from __future__ import annotations

import os

from psycopg.types.json import Jsonb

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
        previous_counts = {}
        if row and isinstance(row[0], dict):
            previous_counts = row[0].get("meta", {}).get("counts", {})
        validate_feature_counts(previous_counts, {
            "segments": len(s.seg_id),
            "pois": len(s.pois),
            "lamps": len(s.lamp_source),
        })

        cur.execute(f"truncate {', '.join(FEATURE_TABLES)}")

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
    print(f"loaded {len(s.seg_id)} segments, {len(s.pois)} POIs, {len(s.lamp_source)} light poles")


if __name__ == "__main__":
    main()
