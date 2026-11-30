"""Data-coverage audit and field-survey checklist.

    uv run python -m pipeline.audit             # print coverage report
    uv run python -m pipeline.audit checklist   # write data/survey/checklist.csv from OSM POIs

Reports how much of the network is near a mapped light pole and how many businesses have
opening hours, and exports existing POIs as the survey checklist (survey step 1).
"""

from __future__ import annotations

import csv
import sys
from collections import Counter

from safepath.config import DATA_DIR
from safepath.store import load_from_file


def report():
    s = load_from_file()
    total_len = s.length.sum()
    print(f"Feature store built {s.meta['built_at']}")
    print(f"\nWalk network: {len(s.seg_id)} segments, {total_len / 1000:.1f} km")
    print(f"\nLight poles: {s.meta.get('lamp_sources')}")
    lit_len = (s.lit_fraction * s.length).sum()
    print(f"  {lit_len / total_len:.1%} of network length is within the lit radius of a mapped pole")
    print("  (Kitchener: municipal open data; Waterloo and Cambridge: OSM street_lamp nodes only)")

    kinds = Counter(p["kind"] for p in s.pois)
    print(f"\nPOIs: {dict(kinds)}")
    for kind in ("business", "bar"):
        idx = [j for j, p in enumerate(s.pois) if p["kind"] == kind]
        raw = sum(1 for j in idx if s.pois[j].get("opening_hours"))
        parsed = int(s.poi_hours_known[idx].sum())
        print(f"  {kind:8s}: opening_hours tagged {raw}/{len(idx)} ({raw / max(len(idx), 1):.0%}), "
              f"parsed {parsed}")
    named = sum(1 for p in s.pois if p.get("name"))
    print(f"  named: {named}/{len(s.pois)}")


def checklist():
    s = load_from_file()
    out = DATA_DIR / "survey" / "checklist.csv"
    with out.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["poi_osm_id", "name", "category", "lat", "lng", "osm_opening_hours",
                    "verified_opening_hours", "verified_on", "surveyor", "notes"])
        for p in sorted(s.pois, key=lambda p: (p["kind"], p.get("name") or "")):
            if p["kind"] in ("business", "bar"):
                w.writerow([p["id"], p.get("name") or "", p["category"], p["lat"], p["lng"],
                            p.get("opening_hours") or "", "", "", "", ""])
    print(f"wrote {out}")


if __name__ == "__main__":
    checklist() if sys.argv[1:] == ["checklist"] else report()
