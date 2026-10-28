"""Analyse user-study responses: agreement and the cost of comfort.

    uv run python -m pipeline.study_report                      # local data/feedback/
    DATABASE_URL=... uv run python -m pipeline.study_report      # Supabase

Agreement = how often participants picked the comfort route when shown it against the fastest.
Cost of comfort = extra minutes and metres of the comfort route versus the fastest one.
"""

from __future__ import annotations

import json

import numpy as np

from safepath.config import DATA_DIR, DATABASE_URL


def load_responses() -> list[dict]:
    if DATABASE_URL:
        import psycopg
        from psycopg.rows import dict_row

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            return conn.execute("select * from study_responses").fetchall()
    path = DATA_DIR / "feedback" / "study_responses.jsonl"
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def main():
    rows = [r for r in load_responses() if {r["option_a"], r["option_b"]} == {"comfort", "fastest"}]
    if not rows:
        print("No comfort-vs-fastest responses yet.")
        return
    picked_comfort = [(r["option_a"] if r["choice"] == "a" else r["option_b"]) == "comfort" for r in rows]
    print(f"Responses: {len(rows)} from {len({r['participant_id'] for r in rows})} participants, "
          f"{len({r['trip_id'] for r in rows})} trips")
    print(f"Agreement (chose comfort route): {np.mean(picked_comfort):.0%}")

    by_trip: dict[str, list[bool]] = {}
    for r, c in zip(rows, picked_comfort):
        by_trip.setdefault(r["trip_id"], []).append(c)
    for trip, cs in sorted(by_trip.items()):
        print(f"  {trip}: {np.mean(cs):.0%} of {len(cs)}")

    deltas = []
    for r in rows:
        m = {r["option_a"]: r.get("option_a_metrics"), r["option_b"]: r.get("option_b_metrics")}
        if m["comfort"] and m["fastest"]:
            deltas.append({k: m["comfort"][k] - m["fastest"][k]
                           for k in ("duration_s", "distance_m", "open_businesses", "lit_share")})
    if deltas:
        mean = {k: float(np.mean([d[k] for d in deltas])) for k in deltas[0]}
        print(f"Cost of comfort: +{mean['duration_s'] / 60:.1f} min, +{mean['distance_m']:.0f} m on average")
        print(f"What changes: {mean['open_businesses']:+.1f} open businesses, "
              f"{mean['lit_share'] * 100:+.0f} pts share of well-lit length")


if __name__ == "__main__":
    main()
