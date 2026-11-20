"""Build the per-segment feature store from data/raw/ (+ field survey) into data/processed/.

    uv run python -m pipeline.build

Each undirected street segment gets static features (length, name, highway class, the share of
it lit by a mapped light pole, distance to the nearest police station / hospital) and links to
nearby POIs whose opening-hours time windows make the business and bar factors time-dependent.

Output: ``feature_store.npz`` (numeric arrays) and ``feature_store.json.gz`` (names, POIs, meta).
Geometry work is vectorised (shapely 2 / numpy) so the whole of Waterloo Region builds in minutes.
"""

from __future__ import annotations

import csv
import gzip
import json
from datetime import UTC, datetime

import numpy as np
import orjson
import osmnx as ox
import shapely
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import STRtree
from shapely.geometry import shape

from pipeline.segment_identity import compose_mappings, map_segments, persisted_mappings
from safepath import opening_hours as oh
from safepath.config import (
    BAR_AMENITIES,
    BUSINESS_AMENITIES,
    DATA_DIR,
    FEATURE_ARRAYS_PATH,
    FEATURE_STORE_PATH,
    HELP_AMENITIES,
    PROCESSED_DIR,
    RAW_DIR,
    STUDY_AREA_PATH,
    UTM_EPSG,
)
from safepath.config import THRESHOLDS as T
from safepath.store import unusable_help

SURVEY_PATH = DATA_DIR / "survey" / "observations.csv"
LAMP_DEDUPE_M = 3.0
LAMP_AREA_BUFFER_M = 100.0     # keep poles this close to the service area
SURVEY_MATCH_M = 15.0
SIDEWALK_NAME_M = 20.0
LAMP_SOURCES = ["kitchener", "osm", "survey"]

_to_utm = Transformer.from_crs(4326, UTM_EPSG, always_xy=True)


def to_utm_xy(lnglat: np.ndarray) -> np.ndarray:
    x, y = _to_utm.transform(lnglat[:, 0], lnglat[:, 1])
    return np.column_stack([x, y])


def _first(value):
    if isinstance(value, list):
        return value[0] if value else None
    return value


def load_segments():
    """Undirected simple graph: the shortest OSM edge between each node pair, oriented u → v."""
    G = ox.load_graphml(RAW_DIR / "walk_network.graphml")
    best: dict[tuple[int, int], dict] = {}
    for u, v, data in G.edges(data=True):
        if u == v:
            continue
        a, b = (u, v) if u < v else (v, u)
        length = float(data.get("length", 0.0))
        if (a, b) in best and best[(a, b)]["length"] <= length:
            continue
        if "geometry" in data:
            coords = list(data["geometry"].coords)
        else:
            coords = [(G.nodes[u]["x"], G.nodes[u]["y"]), (G.nodes[v]["x"], G.nodes[v]["y"])]
        ax, ay = G.nodes[a]["x"], G.nodes[a]["y"]
        if (coords[0][0] - ax) ** 2 + (coords[0][1] - ay) ** 2 > (coords[-1][0] - ax) ** 2 + (coords[-1][1] - ay) ** 2:
            coords = coords[::-1]
        best[(a, b)] = {
            "u": a, "v": b, "length": max(length, 0.1), "coords": coords,
            "name": _first(data.get("name")), "highway": _first(data.get("highway")) or "unknown",
            "footway": _first(data.get("footway")),
        }
    nodes = {n: (d["x"], d["y"]) for n, d in G.nodes(data=True)}
    return list(best.values()), nodes


def classify_poi(tags: dict) -> tuple[str, str] | None:
    amenity = tags.get("amenity")
    if tags.get("highway") == "street_lamp":
        return "lamp", "street_lamp"
    if tags.get("highway") == "bus_stop" or tags.get("railway") == "tram_stop":
        return "transit", tags.get("railway") or "bus_stop"
    if amenity in BAR_AMENITIES:
        return "bar", amenity
    if amenity in HELP_AMENITIES:
        return "help", amenity
    if amenity in BUSINESS_AMENITIES:
        return "business", amenity
    if tags.get("shop") and tags["shop"] not in ("vacant", "no"):
        return "business", f"shop:{tags['shop']}"
    if tags.get("leisure") in ("fitness_centre", "sports_centre"):
        return "business", tags["leisure"]
    if tags.get("tourism") in ("hotel", "hostel"):
        return "business", tags["tourism"]
    return None


def load_pois():
    pois, lamps = [], []
    for e in json.loads((RAW_DIR / "osm_pois.json").read_text())["elements"]:
        tags = e.get("tags", {})
        cls = classify_poi(tags)
        if cls is None:
            continue
        lat = e.get("lat", e.get("center", {}).get("lat"))
        lng = e.get("lon", e.get("center", {}).get("lon"))
        if lat is None:
            continue
        kind, category = cls
        if kind == "lamp":
            lamps.append({"lng": lng, "lat": lat, "source": "osm"})
            continue
        pois.append({
            "id": f"{e['type']}/{e['id']}", "kind": kind, "category": category,
            "name": tags.get("name") or tags.get("brand"), "lat": lat, "lng": lng,
            "opening_hours": tags.get("opening_hours"), "hours_source": "osm" if tags.get("opening_hours") else None,
        })
    return pois, lamps


def load_survey():
    if not SURVEY_PATH.exists():
        return []
    with SURVEY_PATH.open(newline="") as f:
        return [r for r in csv.DictReader(f) if r.get("kind")]


def dedupe_points(xy: np.ndarray, radius_m: float) -> np.ndarray:
    """Mask keeping the first of any points closer than ``radius_m`` (sources listed first win)."""
    keep = np.ones(len(xy), dtype=bool)
    if len(xy):
        for i, j in sorted(cKDTree(xy).query_pairs(radius_m)):
            if keep[i] and keep[j]:
                keep[j] = False
    return keep


def name_sidewalks(segments, lines) -> int:
    """Give unnamed sidewalks and crossings the name of the road they run beside or cross."""
    roads = json.loads((RAW_DIR / "named_roads.json").read_text())
    road_lines = np.array([shapely.linestrings(to_utm_xy(np.asarray(r["coords"]))) for r in roads])
    cand = np.array([i for i, s in enumerate(segments)
                     if not s["name"] and s["footway"] in ("sidewalk", "crossing")], dtype=int)
    if not len(cand):
        return 0
    mids = shapely.line_interpolate_point(lines[cand], 0.5, normalized=True)
    pair_seg, pair_road = STRtree(road_lines).query(mids, predicate="dwithin", distance=SIDEWALK_NAME_M)
    dist = shapely.distance(mids[pair_seg], road_lines[pair_road])

    # Sidewalks must run roughly parallel to the road, not just pass near a cross street.
    seg_lines = lines[cand[pair_seg]]
    at = shapely.line_locate_point(road_lines[pair_road], mids[pair_seg])
    road_len = shapely.length(road_lines[pair_road])
    a = shapely.get_coordinates(shapely.line_interpolate_point(road_lines[pair_road], np.maximum(at - 5, 0)))
    b = shapely.get_coordinates(shapely.line_interpolate_point(road_lines[pair_road], np.minimum(at + 5, road_len)))
    s0 = shapely.get_coordinates(shapely.get_point(seg_lines, 0))
    s1 = shapely.get_coordinates(shapely.get_point(seg_lines, -1))
    v1, v2 = s1 - s0, b - a
    cos = np.abs((v1 * v2).sum(1)) / (np.linalg.norm(v1, axis=1) * np.linalg.norm(v2, axis=1) + 1e-9)
    is_sidewalk = np.array([segments[cand[k]]["footway"] == "sidewalk" for k in pair_seg], dtype=bool)
    ok = ~is_sidewalk | (shapely.length(seg_lines) <= 5) | (cos >= 0.85)

    best: dict[int, tuple[float, int]] = {}
    for k, r, d in zip(pair_seg[ok], pair_road[ok], dist[ok]):
        if k not in best or d < best[k][0]:
            best[k] = (d, r)
    for k, (_, r) in best.items():
        segments[cand[k]]["name"] = roads[r]["name"]
    return len(best)


def lit_fraction(lines, lamp_tree: cKDTree | None) -> np.ndarray:
    """Share of each segment within ``lit_radius_m`` of a light pole (sampled every 5 m)."""
    n = len(lines)
    if lamp_tree is None:
        return np.zeros(n)
    counts = np.maximum(2, np.ceil(shapely.length(lines) / T.lamp_sample_step_m).astype(int) + 1)
    seg_of = np.repeat(np.arange(n), counts)
    starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
    frac = (np.arange(len(seg_of)) - np.repeat(starts, counts)) / np.repeat(counts - 1, counts)
    pts = shapely.get_coordinates(shapely.line_interpolate_point(lines[seg_of], frac, normalized=True))
    d, _ = lamp_tree.query(pts, distance_upper_bound=T.lit_radius_m + 1)
    lit = (d <= T.lit_radius_m).astype(float)
    return np.add.reduceat(lit, starts) / counts


def main():
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    mappings_path = PROCESSED_DIR / "segment_id_mappings.json"
    previous_store = None
    previous_mappings = []
    if FEATURE_ARRAYS_PATH.exists() and FEATURE_STORE_PATH.exists():
        try:
            from safepath.store import load_from_file

            previous_store = load_from_file()
        except (KeyError, ValueError, OSError):
            # A corrupt or incompatible old local artifact is not a trusted mapping source.
            previous_store = None
        if mappings_path.exists():
            previous_mappings = [
                (r["source_segment_id"], r["current_segment_id"], r["status"], r["coverage"])
                for r in orjson.loads(mappings_path.read_bytes())
            ]
    elif mappings_path.exists():
        mappings_path.unlink()

    area_feature = json.loads(STUDY_AREA_PATH.read_text())
    area = shape(area_feature["geometry"])

    print("loading network")
    segments, nodes = load_segments()
    coord_counts = np.array([len(s["coords"]) for s in segments])
    coord_offsets = np.concatenate([[0], np.cumsum(coord_counts)])
    coords = np.array([c for s in segments for c in s["coords"]], dtype=float)
    coords_utm = to_utm_xy(coords)
    lines = shapely.linestrings(coords_utm, indices=np.repeat(np.arange(len(segments)), coord_counts))
    mids = shapely.line_interpolate_point(lines, 0.5, normalized=True)
    mids_xy = shapely.get_coordinates(mids)
    print(f"  {len(segments)} undirected segments, {len(nodes)} nodes")
    print(f"  named {name_sidewalks(segments, lines)} sidewalks/crossings from adjacent roads")

    print("loading POIs, light poles, survey")
    pois, osm_lamps = load_pois()
    survey = load_survey()
    muni = [{**p, "source": "kitchener"} for p in json.loads((RAW_DIR / "kitchener_streetlights.json").read_text())]
    survey_lamps = [{"lng": float(r["lng"]), "lat": float(r["lat"]), "source": "survey"}
                    for r in survey if r["kind"] == "streetlight"]
    lamps = [*muni, *osm_lamps, *survey_lamps]
    lamp_ll = np.array([[p["lng"], p["lat"]] for p in lamps]) if lamps else np.empty((0, 2))
    lamp_src = np.array([LAMP_SOURCES.index(p["source"]) for p in lamps], dtype=np.int8)
    area_utm = shapely.buffer(shapely.transform(area, to_utm_xy), LAMP_AREA_BUFFER_M)
    lamp_xy = to_utm_xy(lamp_ll) if len(lamp_ll) else lamp_ll
    keep = dedupe_points(lamp_xy, LAMP_DEDUPE_M) & shapely.contains_xy(area_utm, lamp_xy[:, 0], lamp_xy[:, 1])
    lamp_ll, lamp_xy, lamp_src = lamp_ll[keep], lamp_xy[keep], lamp_src[keep]
    lamp_tree = cKDTree(lamp_xy) if len(lamp_xy) else None
    # Police/hospitals: drop known non-places and the ones the help search buffer picks up outside the region.
    drop = unusable_help(pois, area_feature)
    pois = [p for p, d in zip(pois, drop) if not d]
    print(f"  dropped {int(drop.sum())} police/hospital POIs (excluded or outside the region)")
    print(f"  {len(pois)} POIs, {len(lamp_ll)} light poles "
          f"({ {s: int((lamp_src == i).sum()) for i, s in enumerate(LAMP_SOURCES)} }), {len(survey)} survey rows")

    # Survey: posted hours observed at the storefront override OSM.
    poi_by_id = {p["id"]: p for p in pois}
    for r in survey:
        if r["kind"] == "business_hours" and r.get("poi_osm_id") in poi_by_id and r.get("opening_hours"):
            poi_by_id[r["poi_osm_id"]].update(opening_hours=r["opening_hours"], hours_source="survey")
    for p in pois:
        week = oh.parse(p["opening_hours"])
        p["slots"] = oh.to_hex(week) if week is not None else None

    print("scoring lighting")
    lengths = np.array([s["length"] for s in segments])
    lit = lit_fraction(lines, lamp_tree)
    seg_tree = STRtree(lines)
    survey_light = [r for r in survey if r["kind"] in ("lighting", "dark_spot")]
    if survey_light:
        pts = shapely.points(to_utm_xy(np.array([[float(r["lng"]), float(r["lat"])] for r in survey_light])))
        rating = np.array([1 if r["kind"] == "dark_spot" else int(r["rating"]) for r in survey_light])
        obs, seg = seg_tree.query(pts, predicate="dwithin", distance=SURVEY_MATCH_M)
        for i in np.unique(seg):
            lit[i] = (rating[obs[seg == i]].mean() - 1) / 4  # rubric 1–5 → lit fraction 0–1

    print("linking POIs to segments")
    links = []
    for kind, radius in (("business", T.business_buffer_m), ("bar", T.bar_buffer_m)):
        idx = np.array([j for j, p in enumerate(pois) if p["kind"] == kind], dtype=int)
        if not len(idx):
            continue
        pts = shapely.points(to_utm_xy(np.array([[pois[j]["lng"], pois[j]["lat"]] for j in idx])))
        p_i, s_i = seg_tree.query(pts, predicate="dwithin", distance=radius)
        d = shapely.distance(lines[s_i], pts[p_i])
        links.append(np.column_stack([s_i, idx[p_i], np.round(d, 1)]))
    links = np.vstack(links) if links else np.empty((0, 3))

    help_ll = np.array([[p["lng"], p["lat"]] for p in pois if p["kind"] == "help"])
    help_dist = cKDTree(to_utm_xy(help_ll)).query(mids_xy)[0] if len(help_ll) else np.full(len(segments), 1e5)

    node_ids = np.array(sorted(nodes), dtype=np.int64)
    node_index = {n: i for i, n in enumerate(node_ids.tolist())}

    if previous_store is not None:
        old_segments = [
            (previous_store.seg_id[i], shapely.linestrings(to_utm_xy(previous_store.segment_coords(i))))
            for i in range(len(previous_store.seg_id))
        ]
        new_segments = [
            (f"{s['u']}-{s['v']}", shapely.linestrings(to_utm_xy(np.asarray(s["coords"]))))
            for s in segments
        ]
        current_mappings = map_segments(old_segments, new_segments)
        mappings = compose_mappings(previous_mappings, current_mappings)
    else:
        mappings = []

    np.savez_compressed(
        FEATURE_ARRAYS_PATH,
        node_osm_id=node_ids,
        node_lng=np.array([nodes[n][0] for n in node_ids.tolist()]),
        node_lat=np.array([nodes[n][1] for n in node_ids.tolist()]),
        seg_u=np.array([node_index[s["u"]] for s in segments], dtype=np.int32),
        seg_v=np.array([node_index[s["v"]] for s in segments], dtype=np.int32),
        length=lengths,
        lit_fraction=lit.astype(np.float32),
        help_dist=help_dist.astype(np.float32),
        coord_offsets=coord_offsets.astype(np.int64),
        coords=coords,
        links=links.astype(np.float32),
        lamp_lnglat=lamp_ll,
        lamp_source=lamp_src,
    )
    meta = {
        "built_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "counts": {"segments": len(segments), "nodes": len(nodes), "pois": len(pois),
                   "lamps": len(lamp_ll), "links": len(links), "survey_rows": len(survey)},
        "lamp_sources": {s: int((lamp_src == i).sum()) for i, s in enumerate(LAMP_SOURCES)},
        "lamp_source_names": LAMP_SOURCES,
        "lit_length_share": round(float((lit * lengths).sum() / lengths.sum()), 3),
        "thresholds": T.__dict__,
    }
    bounds = area.bounds
    doc = {
        "meta": meta,
        "study_area": area_feature,
        "bounds": {"west": bounds[0], "south": bounds[1], "east": bounds[2], "north": bounds[3]},
        "names": [s["name"] for s in segments],
        "highway": [s["highway"] for s in segments],
        "pois": pois,
    }
    with gzip.open(FEATURE_STORE_PATH, "wb") as f:
        f.write(orjson.dumps(doc))
    mappings_path.write_bytes(orjson.dumps([mapping.__dict__ for mapping in persisted_mappings(mappings)]))
    size = (FEATURE_STORE_PATH.stat().st_size + FEATURE_ARRAYS_PATH.stat().st_size) / 1e6
    print(f"wrote {FEATURE_ARRAYS_PATH.name} + {FEATURE_STORE_PATH.name} ({size:.1f} MB)")
    print(f"  {meta['lit_length_share']:.1%} of network length is within {T.lit_radius_m:.0f} m of a light pole")


if __name__ == "__main__":
    main()
