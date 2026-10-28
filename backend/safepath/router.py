"""Comfort router: per-request penalties, three route kinds, metrics and a one-line reason."""

from __future__ import annotations

import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime

import numpy as np
from astral import LocationInfo
from astral.sun import sun
from scipy.sparse import csgraph

from . import opening_hours as oh
from . import scoring
from .config import (
    ATTRIBUTION,
    BALANCED_SCALE,
    CITY_LAT,
    CITY_LNG,
    DEFAULT_WEIGHTS,
    DISCLAIMER,
    FACTOR_KEYS,
    MAX_SNAP_DISTANCE_M,
    REPORT_WEIGHT,
    SERVICE_AREA_NAME,
    TZ,
    WALK_SPEED_MPS,
)
from .store import FeatureStore

KINDS = ("fastest", "balanced", "comfort")
_LOCATION = LocationInfo("Waterloo", "Canada", "America/Toronto", CITY_LAT, CITY_LNG)


class OutsideStudyArea(ValueError):
    pass


@dataclass
class Conditions:
    """Everything time-dependent for one departure time, computed once per request."""

    when: datetime
    is_night: bool
    sunrise: datetime
    sunset: datetime
    slot: int
    poi_open: np.ndarray             # (P,) bool — known open at departure
    penalties: dict[str, np.ndarray]  # factor → (S,) penalty
    open_business_count: np.ndarray   # (S,) open businesses near each segment


def local_time(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(TZ)
    if value.tzinfo is None:
        return value.replace(tzinfo=TZ)
    return value.astimezone(TZ)


def sun_times(day: date) -> dict[str, datetime]:
    return sun(_LOCATION.observer, date=day, tzinfo=TZ)


def is_dark(when: datetime) -> tuple[bool, datetime, datetime]:
    """Night = before civil dawn or after civil dusk (lighting matters)."""
    s = sun_times(when.date())
    return (when < s["dawn"] or when > s["dusk"]), s["sunrise"], s["sunset"]


def conditions(store: FeatureStore, when: datetime) -> Conditions:
    night, sunrise, sunset = is_dark(when)
    slot = oh.slot_of(when)
    poi_open = store.poi_hours_known & store.poi_slots[:, slot]

    business = (store.poi_kind == "business") & poi_open
    open_count = store.seg_poi @ business.astype(float)

    # Bars count during the late-night window; known hours must also say open.
    intensity = scoring.bar_intensity(when.hour, when.weekday())
    bar = store.poi_kind == "bar"
    bar_active = bar & (~store.poi_hours_known | store.poi_slots[:, slot])
    bar_count = store.seg_poi @ (bar_active.astype(float) * intensity)

    penalties = {
        "lighting": scoring.lighting(store.lit_fraction, night),
        "businesses": scoring.businesses(open_count, store.length),
        "police": scoring.help_point(store.help_dist),
        "bars": scoring.bars(bar_count),
        "reports": store.report_penalty_night if night else store.report_penalty_day,
    }
    return Conditions(when, night, sunrise, sunset, slot, poi_open, penalties, open_count)


def _weights(user: dict[str, float], kind: str) -> dict[str, float]:
    if kind == "fastest":
        return {}
    scale = BALANCED_SCALE if kind == "balanced" else 1.0
    w = {k: max(0.0, float(user.get(k, DEFAULT_WEIGHTS[k]))) * scale for k in FACTOR_KEYS}
    w["reports"] = REPORT_WEIGHT * scale
    return w


def shortest_path(store: FeatureStore, source: int, target: int, cost: np.ndarray,
                  limit: float = np.inf) -> list[int]:
    """Dijkstra (SciPy, compiled) over the walk graph with this request's segment costs.

    ``limit`` is an upper bound on the optimal cost (any known path's cost); nodes beyond it are
    never expanded, which keeps searches local even on the region-wide graph.
    """
    g = store.graph.copy()
    g.data = np.maximum(cost[store.graph_edge], 1e-6)  # zero would read as "no edge"
    _, pred = csgraph.dijkstra(g, directed=True, indices=source, return_predecessors=True, limit=limit)
    if pred[target] < 0:
        raise OutsideStudyArea("No walking route connects these two places.")
    path = [target]
    while path[-1] != source:
        path.append(int(pred[path[-1]]))
    return path[::-1]


def _path_segments(store: FeatureStore, nodes: list[int]) -> list[tuple[int, bool]]:
    """(segment index, reversed?) for each hop, oriented along the walk."""
    out = []
    for a, b in zip(nodes, nodes[1:]):
        i = store.edge_between(a, b)
        out.append((i, store.seg_u[i] != a))
    return out


def _business_json(store: FeatureStore, j: int, slot: int, poi_open: np.ndarray) -> dict:
    p = store.pois[j]
    known = bool(store.poi_hours_known[j])
    return {
        "id": p["id"], "name": p.get("name"), "category": p["category"],
        "lat": p["lat"], "lng": p["lng"], "opening_hours": p.get("opening_hours"),
        "open": bool(poi_open[j]) if known else None,
        "closes_at": oh.closes_at(store.poi_slots[j], slot) if known else None,
    }


def _main_streets(names: list[str | None], lengths: np.ndarray, k: int = 2) -> list[str]:
    totals: dict[str, float] = {}
    for n, length in zip(names, lengths):
        if n:
            totals[n] = totals.get(n, 0.0) + float(length)
    return [n for n, _ in sorted(totals.items(), key=lambda kv: -kv[1])[:k]]


def build_route(store: FeatureStore, kind: str, nodes: list[int], cond: Conditions,
                score_weights: dict[str, float], cost: np.ndarray) -> dict:
    hops = _path_segments(store, nodes)
    idx = np.array([i for i, _ in hops], dtype=int)
    lengths = store.length[idx]
    total = float(lengths.sum())
    pens = {k: cond.penalties[k][idx] for k in FACTOR_KEYS}
    scores = scoring.segment_scores(pens, score_weights)
    lit = store.lit_fraction[idx]
    lighting_cls = scoring.lighting_class(lit)

    geometry: list[list[float]] = []
    segments = []
    for n, (i, rev) in enumerate(hops):
        c = store.segment_coords(i)
        coords = np.round(c[::-1] if rev else c, 7).tolist()
        geometry.extend(coords if not geometry else coords[1:])
        segments.append({
            "id": store.seg_id[i], "coords": coords, "length_m": round(float(store.length[i]), 1),
            "name": store.name[i], "score": round(float(scores[n]), 3),
            "lighting": str(lighting_cls[n]), "lit_fraction": round(float(lit[n]), 2),
            "open_businesses": int(cond.open_business_count[i]),
            "penalties": {k: round(float(pens[k][n]), 3) for k in FACTOR_KEYS},
        })

    poi_idx = store.segment_pois(idx)
    business_idx = [j for j in poi_idx if store.poi_kind[j] == "business" and cond.poi_open[j]]

    def share(mask):
        return float(lengths[mask].sum() / total) if total else 0.0

    return {
        "kind": kind,
        "same_as": [],
        "geometry": geometry,
        "distance_m": round(total, 1),
        "duration_s": round(total / WALK_SPEED_MPS),
        "open_businesses": len(business_idx),
        "lit_share": round(float((lit * lengths).sum() / total), 3) if total else 0.0,
        "bar_area_share": round(share(pens["bars"] > 0), 3),
        "comfort_score": round(float((scores * lengths).sum() / total) * 100) if total else 100,
        "cost": round(float(cost[idx].sum()), 1),
        "reason": "",
        "main_streets": _main_streets([store.name[i] for i in idx], lengths),
        "segments": segments,
        "businesses": [_business_json(store, j, cond.slot, cond.poi_open) for j in business_idx],
        "_nodes": nodes,
        "_low_streets": _low_comfort_streets(store, idx, scores, lengths),
    }


def _low_comfort_streets(store, idx, scores, lengths) -> dict[str, float]:
    out: dict[str, float] = {}
    for i, s, length in zip(idx, scores, lengths):
        if s < 0.4:
            key = store.name[i] or ("a park trail" if store.highway[i] in ("path", "track") else "a footpath")
            out[key] = out.get(key, 0.0) + float(length)
    return out


def _minutes(seconds: float) -> int:
    return round(seconds / 60)


def explain(route: dict, fastest: dict, cond: Conditions) -> str:
    """One-line reason for a route, compared with the fastest one."""
    via = route["main_streets"][0] if route["main_streets"] else None
    if route["kind"] == "fastest":
        text = f"Shortest walk: {_minutes(route['duration_s'])} min"
        return text + (f" via {via}." if via else ".")
    if route["same_as"] and "fastest" in route["same_as"]:
        return "The fastest route already scores best for your settings."

    extra = _minutes(route["duration_s"] - fastest["duration_s"])
    gains = []
    d_lit = route["lit_share"] - fastest["lit_share"]
    if cond.is_night and d_lit >= 0.05:
        gains.append((d_lit * 3, f"keeps {round(route['lit_share'] * 100)}% of the walk near streetlights "
                                 f"(vs {round(fastest['lit_share'] * 100)}%)"))
    d_biz = route["open_businesses"] - fastest["open_businesses"]
    if d_biz >= 2:
        gains.append((d_biz / 10, f"passes {d_biz} more open businesses"))
    d_bar = fastest["bar_area_share"] - route["bar_area_share"]
    if d_bar >= 0.05:
        gains.append((d_bar * 3, "skips the busiest late-night bar stretch"))
    avoided = [s for s, length in fastest["_low_streets"].items()
               if length >= 50 and s not in route["_low_streets"]]
    if avoided:
        gains.append((0.5, f"avoids {avoided[0]}"))
    gains.sort(key=lambda g: -g[0])

    lead = f"Adds {extra} min" if extra >= 1 else "About the same time"
    new_street = next((s for s in route["main_streets"] if s not in fastest["main_streets"]), None)
    if new_street:
        lead += f" to use {new_street}"
    if not gains:
        return lead + f"; comfort score {route['comfort_score']} vs {fastest['comfort_score']}."
    return lead + ": " + " and ".join(g[1] for g in gains[:2]) + "."


class RouteCache:
    """Recent route summaries by request id, so feedback and study answers can attach route
    metrics without us storing anyone's origin or destination."""

    def __init__(self, size: int = 2000):
        self.size = size
        self._data: OrderedDict[str, dict] = OrderedDict()

    def put(self, request_id: str, summary: dict):
        self._data[request_id] = summary
        self._data.move_to_end(request_id)
        while len(self._data) > self.size:
            self._data.popitem(last=False)

    def get(self, request_id: str | None) -> dict | None:
        return self._data.get(request_id) if request_id else None


def plan(store: FeatureStore, origin: tuple[float, float], destination: tuple[float, float],
         departure: datetime | None, weights: dict[str, float]) -> dict:
    t0 = time.perf_counter()
    when = local_time(departure)
    src, d_src = store.snap(*origin)
    dst, d_dst = store.snap(*destination)
    if d_src > MAX_SNAP_DISTANCE_M or d_dst > MAX_SNAP_DISTANCE_M:
        which = "origin" if d_src > MAX_SNAP_DISTANCE_M else "destination"
        raise OutsideStudyArea(f"The {which} is outside {SERVICE_AREA_NAME}.")
    if src == dst:
        raise OutsideStudyArea("Origin and destination are the same place.")

    cond = conditions(store, when)
    user_w = {k: float(weights.get(k, DEFAULT_WEIGHTS[k])) for k in FACTOR_KEYS}
    # All routes are scored with the user's own weights (defaults if all zero) so they compare.
    score_w = user_w if any(user_w.values()) else dict(DEFAULT_WEIGHTS)
    if not cond.is_night:
        score_w = {**score_w, "lighting": 0.0}

    routes = []
    fastest_hops: np.ndarray | None = None
    for kind in KINDS:
        cost = scoring.edge_costs(store.length, cond.penalties, _weights(user_w, kind))
        # The fastest path is a valid route under any weights, so its cost bounds the search.
        limit = np.inf if fastest_hops is None else float(cost[fastest_hops].sum()) * (1 + 1e-9) + 1e-6
        nodes = shortest_path(store, src, dst, cost, limit)
        route = build_route(store, kind, nodes, cond, score_w, cost)
        if fastest_hops is None:
            fastest_hops = np.array([i for i, _ in _path_segments(store, nodes)], dtype=int)
        routes.append(route)

    for r in routes:
        r["same_as"] = [o["kind"] for o in routes if o is not r and o["_nodes"] == r["_nodes"]]
    fastest = routes[0]
    for r in routes:
        r["reason"] = explain(r, fastest, cond)
    for r in routes:
        r.pop("_nodes")
        r.pop("_low_streets")

    return {
        "request_id": uuid.uuid4().hex,
        "departure_time": when.isoformat(timespec="seconds"),
        "is_night": cond.is_night,
        "sun": {"sunrise": cond.sunrise.isoformat(timespec="minutes"),
                "sunset": cond.sunset.isoformat(timespec="minutes")},
        "snapped": {
            "origin": {"lat": float(store.node_lat[src]), "lng": float(store.node_lng[src])},
            "destination": {"lat": float(store.node_lat[dst]), "lng": float(store.node_lng[dst])},
        },
        "routes": routes,
        "compute_ms": round((time.perf_counter() - t0) * 1000),
        "disclaimer": DISCLAIMER,
        "attribution": ATTRIBUTION,
    }


def businesses_at(store: FeatureStore, when: datetime) -> list[dict]:
    slot = oh.slot_of(when)
    poi_open = store.poi_hours_known & store.poi_slots[:, slot]
    return [_business_json(store, j, slot, poi_open)
            for j, p in enumerate(store.pois) if p["kind"] in ("business", "bar")]
