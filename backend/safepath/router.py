"""Comfort router: per-request penalties, three route kinds, metrics and a one-line reason."""

from __future__ import annotations

import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache

import numpy as np
from astral import LocationInfo
from astral.sun import sun
from scipy.sparse import csgraph, csr_matrix

from . import opening_hours as oh
from . import scoring
from .computation import checkpoint
from .config import (
    ATTRIBUTION,
    AVOID_AREA_FACTOR,
    AVOID_CLEARANCE_M,
    AVOID_RADIUS_M,
    BALANCED_SCALE,
    CITY_LAT,
    CITY_LNG,
    DEFAULT_WEIGHTS,
    DISCLAIMER,
    FACTOR_KEYS,
    LOCKED_INDOOR_FACTOR,
    MAX_AVOID_AREAS,
    MAX_AVOID_PLACES,
    MAX_SNAP_DISTANCE_M,
    RECENT_REPORT_AREA_M,
    RECENT_REPORT_PENALTY,
    REPORT_WEIGHT,
    SERVICE_AREA_CITIES,
    TZ,
    WALK_SPEED_MPS,
)
from .config import THRESHOLDS as T
from .store import FeatureStore, project_points

KINDS = ("fastest", "balanced", "comfort")
# Added to the reason line when a route passes somewhere people nearby reported recently (#57).
RECENT_REPORT_REASON = "People nearby recently reported problems on part of this route."
_LOCATION = LocationInfo("Waterloo", "Canada", "America/Toronto", CITY_LAT, CITY_LNG)


class OutsideStudyArea(ValueError):
    """No route for these places (422). ``code`` tells the app which case it is (docs/API.md, "Route
    errors"): ``outside_area``, ``no_street_nearby``, ``same_place`` or ``no_route``. ``point`` is the
    place it's about (``origin``, ``destination`` or ``stop``, with ``stop`` its 1-based number)."""

    def __init__(self, message: str, code: str = "no_route", point: str | None = None, stop: int | None = None):
        super().__init__(message)
        self.code, self.point, self.stop = code, point, stop

    def body(self) -> dict:
        """The 422 response: ``detail`` stays a plain sentence for clients that only read that."""
        extra = {"point": self.point, "stop": self.stop}
        return {"detail": str(self), "code": self.code, **{k: v for k, v in extra.items() if v is not None}}


def place_error(code: str, which: str, stop: int | None = None) -> OutsideStudyArea:
    """``outside_area`` or ``no_street_nearby`` for one place, worded as what SafePath covers (walking
    and cycling share it)."""
    name = {"origin": "Your start", "destination": "Your destination"}.get(which, f"Stop {stop}")
    if code == "no_street_nearby":
        return OutsideStudyArea(f"{name} is too far from a mapped street or path. Pick a spot closer to a street.",
                                code, which, stop)
    return OutsideStudyArea(f"{name} isn't in {SERVICE_AREA_CITIES}.", code, which, stop)


def unreachable_point(store: FeatureStore, point: tuple[float, float], index: int, count: int) -> OutsideStudyArea:
    """Why a place more than MAX_SNAP_DISTANCE_M from the walk network can't be used: outside the
    service area, or inside it but away from any mapped street (a park, a field)."""
    which, stop = ("origin", None) if index == 0 else ("destination", None) if index == count - 1 else ("stop", index)
    return place_error("no_street_nearby" if store.in_service_area(*point) else "outside_area", which, stop)


@dataclass
class Departure:
    """The departure moment, plus what's needed to ask "what's it like here at time t?"."""

    when: datetime
    sunrise: datetime
    sunset: datetime
    daylight: list[tuple[float, float]]   # civil dawn → dusk, in seconds after departure


@dataclass
class SegmentState:
    """Time-dependent features of some segments at the moments the walker reaches them."""

    penalties: dict[str, np.ndarray]   # factor → penalty per segment
    open_count: np.ndarray             # open businesses near each segment, when reached
    night: np.ndarray                  # is it dark when the segment is reached
    slots: np.ndarray                  # week slot when the segment is reached
    link_row: np.ndarray               # (segment row, poi, open-when-reached) for nearby POIs
    link_poi: np.ndarray
    link_open: np.ndarray


def local_time(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(TZ)
    if value.tzinfo is None:
        return value.replace(tzinfo=TZ)
    return value.astimezone(TZ)


@lru_cache(maxsize=366)
def sun_times(day: date) -> dict[str, datetime]:
    return sun(_LOCATION.observer, date=day, tzinfo=TZ)


def is_dark(when: datetime) -> tuple[bool, datetime, datetime]:
    """Night = before civil dawn or after civil dusk (lighting matters)."""
    s = sun_times(when.date())
    return (when < s["dawn"] or when > s["dusk"]), s["sunrise"], s["sunset"]


def departure_info(when: datetime, days_ahead: int = 1) -> Departure:
    today = sun_times(when.date())
    # A walk can run past midnight, so keep tomorrow's daylight too.
    days = [today, *(sun_times(when.date() + timedelta(days=d)) for d in range(1, days_ahead + 1))]
    daylight = [(d["dawn"].timestamp() - when.timestamp(), d["dusk"].timestamp() - when.timestamp()) for d in days]
    return Departure(when, today["sunrise"], today["sunset"], daylight)


def at_elapsed(when: datetime, seconds: float) -> datetime:
    """Advance real walking time across both skipped and repeated DST hours."""
    return (when.astimezone(UTC) + timedelta(seconds=seconds)).astimezone(TZ)


@lru_cache(maxsize=64)
def _hourly_offsets(utc_day: int) -> np.ndarray:
    # Toronto's offset transitions occur on UTC hour boundaries. Lookup tables
    # keep segment timing vectorised instead of converting each edge in Python.
    return np.array([datetime.fromtimestamp(utc_day * 86400 + hour * 3600, UTC)
                     .astimezone(TZ).utcoffset().total_seconds() for hour in range(24)])


def moments(dep: Departure, eta_s: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Week slot and darkness ``eta_s`` seconds after departure (local wall-clock time)."""
    eta_s = np.asarray(eta_s, dtype=float)
    timestamps = dep.when.timestamp() + eta_s
    days = np.floor(timestamps / 86400).astype(int)
    offsets = np.zeros(eta_s.shape)
    for day in np.unique(days):
        mask = days == day
        hours = ((timestamps[mask] - day * 86400) // 3600).astype(int)
        offsets[mask] = _hourly_offsets(int(day))[hours]
    # Unix epoch was Thursday; weekly slots start Monday.
    slots = (np.floor((timestamps + offsets) / (oh.SLOT_MINUTES * 60)).astype(int)
             + 3 * oh.SLOTS_PER_DAY) % oh.SLOTS_PER_WEEK
    night = np.ones(eta_s.shape, dtype=bool)
    for start, end in dep.daylight:
        night &= ~((eta_s >= start) & (eta_s <= end))
    return slots, night


def segment_state(store: FeatureStore, seg_idx: np.ndarray | None, eta_s: np.ndarray,
                  dep: Departure) -> SegmentState:
    """Penalties for segments (all of them when ``seg_idx`` is None) reached ``eta_s`` seconds
    after departure: businesses count only if open then, bars only if active then, lighting only
    if it's dark then."""
    slots, night = moments(dep, eta_s)
    rows = np.arange(len(store.seg_id)) if seg_idx is None else np.asarray(seg_idx)
    if seg_idx is None:
        r, j = store.poi_link_rows, store.poi_link_cols
    else:
        sub = store.seg_poi[rows].tocoo()
        r, j = sub.row, sub.col
    at = slots[r]
    known = store.poi_hours_known[j]
    poi_open = store.poi_slots[j, at].copy()
    _holiday_openings(store, dep, eta_s, r, j, poi_open)
    open_then = known & poi_open
    kind = store.poi_kind[j]
    n = len(rows)
    open_count = np.bincount(r, weights=(kind == "business") & open_then, minlength=n)

    # Bars count during the late-night window; known hours must also say open.
    hour = (at % oh.SLOTS_PER_DAY) * oh.SLOT_MINUTES // 60
    intensity = scoring.bar_intensity(hour, at // oh.SLOTS_PER_DAY)
    bar_active = (kind == "bar") & (~known | poi_open)
    bar_count = np.bincount(r, weights=bar_active * intensity, minlength=n)

    penalties = {
        "lighting": scoring.lighting(store.lit_fraction[rows], night),
        "businesses": scoring.businesses(open_count, store.length[rows]),
        "police": scoring.help_point(store.help_dist[rows]),
        "bars": scoring.bars(bar_count),
        "reports": np.maximum(
            np.where(night, store.report_penalty_night[rows], store.report_penalty_day[rows]),
            np.where(store.recent.active(rows, dep.when.timestamp() + eta_s), RECENT_REPORT_PENALTY, 0.0)),
    }
    return SegmentState(penalties, open_count, night, slots, r, j, open_then)


def eta_estimate(store: FeatureStore, dist_from_start: np.ndarray) -> np.ndarray:
    """When (seconds after departure) each segment would be reached walking there directly."""
    near_end = np.minimum(dist_from_start[store.seg_u], dist_from_start[store.seg_v])
    eta = (near_end + store.length / 2) / WALK_SPEED_MPS
    return np.where(np.isfinite(eta), eta, 0.0)


# Buildings at night. Temporary rule (#11): every building counts as locked while it's dark, until
# real building hours are known (#30); then these should ask whether each building is open at the
# moment the walker enters and leaves it instead.

def _dark_inside(store: FeatureStore, rows: np.ndarray, enter_s: np.ndarray, dep: Departure) -> np.ndarray:
    """Is it dark when the walker enters or leaves each of these indoor segments?"""
    leave_s = enter_s + store.length[rows] / WALK_SPEED_MPS
    return moments(dep, enter_s)[1] | moments(dep, leave_s)[1]


def locked_estimate(store: FeatureStore, dist_from_start: np.ndarray, dep: Departure) -> np.ndarray:
    """Indoor segments that are dark when reached the direct way (a first guess before routing)."""
    rows = np.flatnonzero(store.indoor)
    near_end = np.minimum(dist_from_start[store.seg_u[rows]], dist_from_start[store.seg_v[rows]])
    enter_s = np.where(np.isfinite(near_end), near_end / WALK_SPEED_MPS, 0.0)
    locked = np.zeros(len(store.length), dtype=bool)
    locked[rows] = _dark_inside(store, rows, enter_s, dep)
    return locked


def _locked_on_path(store: FeatureStore, hops: np.ndarray, dep: Departure) -> np.ndarray:
    """Indoor segments of this path that are dark when the walker actually enters or leaves them."""
    inside = store.indoor[hops]
    if not inside.any():
        return hops[:0]
    enter_s = (np.cumsum(store.length[hops]) - store.length[hops]) / WALK_SPEED_MPS
    rows = hops[inside]
    return rows[_dark_inside(store, rows, enter_s[inside], dep)]


def route_around_buildings(store: FeatureStore, source: int, target: int, cost: np.ndarray,
                           locked: np.ndarray, dep: Departure, known_hops: np.ndarray | None = None,
                           max_passes: int = 8, blocked: np.ndarray | None = None) -> list[int]:
    """Cheapest path that never enters a building after dark.

    Locked segments are left out of the graph, and the chosen path is checked against when the
    walker really gets to each building; any it reaches in the dark is locked too and the search
    runs again. If that keeps finding new ones, the route keeps out of every building instead.
    Only when no path avoids them does the route go through, as little indoors as possible (e.g.
    the start is inside a building).
    """
    # Keep personal exclusions hard, including all-outdoor and indoor fallback searches.
    if blocked is not None:
        cost = np.where(blocked, np.inf, cost)
    locked = locked.copy()
    for _ in range(max_passes):
        checkpoint()
        open_cost = np.where(locked, np.inf, cost)
        limit = float(open_cost[known_hops].sum()) * (1 + 1e-9) + 1e-6 if known_hops is not None else np.inf
        try:
            path, _ = shortest_path(store, source, target, open_cost, limit)
        except OutsideStudyArea:
            if np.isfinite(limit):  # the known path is within the limit, so search without one
                known_hops = None
                continue
            break  # no way around the buildings locked so far
        hops = np.array([i for i, _ in _path_segments(store, path)], dtype=int)
        late = _locked_on_path(store, hops, dep)
        late = late[~locked[late]]
        if not len(late):
            return path
        locked[late] = True
    else:
        # Out of passes, which doesn't mean there's no way around: try one that stays outdoors.
        try:
            path, _ = shortest_path(store, source, target, np.where(store.indoor, np.inf, cost))
            return path
        except OutsideStudyArea:
            locked = store.indoor  # which buildings are open is unclear, so count them all
    path, _ = shortest_path(store, source, target, np.where(locked, cost * LOCKED_INDOOR_FACTOR, cost))
    return path


def _weights(user: dict[str, float], kind: str) -> dict[str, float]:
    if kind == "fastest":
        return {}
    scale = BALANCED_SCALE if kind == "balanced" else 1.0
    w = {k: max(0.0, float(user.get(k, DEFAULT_WEIGHTS[k]))) * scale for k in FACTOR_KEYS}
    w["reports"] = REPORT_WEIGHT * scale
    return w


def shortest_path(store: FeatureStore, source: int, target: int, cost: np.ndarray,
                  limit: float = np.inf) -> tuple[list[int], np.ndarray]:
    """Dijkstra (SciPy, compiled) over the walk graph with this request's segment costs.

    Returns the node path and the cost to every node from ``source``. ``limit`` is an upper bound
    on the optimal cost (any known path's cost); nodes beyond it are never expanded, which keeps
    searches local even on the region-wide graph.
    """
    checkpoint()
    if source == target:
        return [source], np.zeros(len(store.node_lat))
    # Share only immutable topology; every search owns its cost array.
    g = csr_matrix((np.maximum(cost[store.graph_edge], 1e-6), store.graph.indices, store.graph.indptr),
                   shape=store.graph.shape, copy=False)
    # Zero would read as "no edge".
    dist, pred = csgraph.dijkstra(g, directed=True, indices=source, return_predecessors=True, limit=limit)
    if pred[target] < 0:
        raise OutsideStudyArea("No walking route connects these two places.")
    path = [target]
    while path[-1] != source:
        path.append(int(pred[path[-1]]))
    return path[::-1], dist


def _path_segments(store: FeatureStore, nodes: list[int]) -> list[tuple[int, bool]]:
    """(segment index, reversed?) for each hop, oriented along the walk."""
    out = []
    for a, b in zip(nodes, nodes[1:]):
        i = store.edge_between(a, b)
        out.append((i, store.seg_u[i] != a))
    return out


def poi_is_open(store: FeatureStore, j: int, when: datetime) -> bool:
    if not store.poi_hours_known[j]:
        return False
    return oh.is_open_at(store.pois[j].get("opening_hours"), when) is True


def _business_json(store: FeatureStore, j: int, slot: int, is_open: bool | None,
                  when: datetime | None = None) -> dict:
    p = store.pois[j]
    known = bool(store.poi_hours_known[j])
    opening_hours = p.get("opening_hours")
    if known and when and opening_hours and "PH" in opening_hours and oh.is_public_holiday(when):
        closes_at = oh.closes_at_at(opening_hours, when)
    else:
        closes_at = oh.closes_at(store.poi_slots[j], slot) if known else None
    return {
        "id": p["id"], "name": p.get("name"), "category": p["category"],
        "lat": p["lat"], "lng": p["lng"], "opening_hours": opening_hours,
        "open": bool(is_open) if known else None,
        "closes_at": closes_at,
    }


def _main_streets(names: list[str | None], lengths: np.ndarray, k: int = 2) -> list[str]:
    totals: dict[str, float] = {}
    for n, length in zip(names, lengths):
        if n:
            totals[n] = totals.get(n, 0.0) + float(length)
    return [n for n, _ in sorted(totals.items(), key=lambda kv: -kv[1])[:k]]


def build_route(store: FeatureStore, kind: str, nodes: list[int], dep: Departure,
                score_weights: dict[str, float], cost: np.ndarray) -> dict:
    hops = _path_segments(store, nodes)
    idx = np.array([i for i, _ in hops], dtype=int)
    lengths = store.length[idx]
    total = float(lengths.sum())
    # Exact timing along this route: when the walker reaches the middle of each segment.
    eta = (np.cumsum(lengths) - lengths / 2) / WALK_SPEED_MPS
    if total / WALK_SPEED_MPS >= 86400:
        dep = departure_info(dep.when, int(total / WALK_SPEED_MPS // 86400) + 1)
    state = segment_state(store, idx, eta, dep)
    pens = {k: state.penalties[k] for k in FACTOR_KEYS}
    # Lighting only counts towards comfort on the parts walked after dark.
    scores = np.where(state.night, scoring.segment_scores(pens, score_weights),
                      scoring.segment_scores(pens, {**score_weights, "lighting": 0.0}))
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
            "open_businesses": int(state.open_count[n]),
            "penalties": {k: round(float(pens[k][n]), 3) for k in FACTOR_KEYS},
        })

    # Each business once, at the first pass when it is open.
    businesses, seen = [], set()
    for k in np.argsort(state.link_row, kind="stable"):
        j = int(state.link_poi[k])
        if j in seen or store.poi_kind[j] != "business":
            continue
        if state.link_open[k]:
            seen.add(j)
            row = int(state.link_row[k])
            item = _business_json(store, j, int(state.slots[row]), True,
                                  at_elapsed(dep.when, float(eta[row])))
            item["passes_at"] = at_elapsed(dep.when, float(eta[row])).isoformat(timespec="minutes")
            businesses.append(item)

    def share(mask):
        return float(lengths[mask].sum() / total) if total else 0.0

    reached = dep.when.timestamp() + eta
    area_hits = []
    for area in store.recent.areas:
        inside = np.isin(idx, area.segments)
        if inside.any() and np.any((area.start <= reached[inside]) & (reached[inside] < area.until)):
            area_hits.append(area)

    return {
        "kind": kind,
        "same_as": [],
        "geometry": geometry,
        "distance_m": round(total, 1),
        "duration_s": round(total / WALK_SPEED_MPS),
        "open_businesses": len(businesses),
        "lit_share": round(float((lit * lengths).sum() / total), 3) if total else 0.0,
        "bar_area_share": round(share(pens["bars"] > 0), 3),
        "comfort_score": round(float((scores * lengths).sum() / total) * 100) if total else 100,
        "cost": round(float(cost[idx].sum()), 1),
        "reason": "",
        "main_streets": _main_streets([store.name[i] for i in idx], lengths),
        "segments": segments,
        "businesses": businesses,
        "help_places": _help_along(store, idx, geometry, dep),
        "_nodes": nodes,
        "_dark": bool(state.night.any()),
        "_low_streets": _low_comfort_streets(store, idx, scores, lengths),
        "_area_hits": area_hits,
    }


def _help_along(store: FeatureStore, idx: np.ndarray, geometry: list[list[float]], dep: Departure) -> list[dict]:
    """Police stations and hospitals within ``help_near_m`` of the route, in the order you pass them."""
    help_idx = np.flatnonzero(store.poi_kind == "help")
    # No point on a segment is further than half its length from its midpoint, so this skips most routes.
    if not len(help_idx) or len(geometry) < 2 or (store.help_dist[idx] - store.length[idx] / 2).min() > T.help_near_m:
        return []
    g = np.asarray(geometry)
    kx = 111_320 * np.cos(np.radians(g[0, 1]))  # local metres; fine at street scale
    xy = g * [kx, 110_540]
    a, ab = xy[:-1], np.diff(xy, axis=0)
    seg_len = np.hypot(ab[:, 0], ab[:, 1])
    along = np.concatenate([[0.0], np.cumsum(seg_len)[:-1]])
    found = []
    for j in help_idx:
        p = store.pois[j]
        q = np.array([p["lng"] * kx, p["lat"] * 110_540])
        t = np.clip(((q - a) * ab).sum(1) / np.maximum(seg_len ** 2, 1e-9), 0.0, 1.0)
        d = np.hypot(*(a + ab * t[:, None] - q).T)
        n = int(d.argmin())
        if d[n] <= T.help_near_m:
            found.append((along[n] + t[n] * seg_len[n], float(d[n]), int(j)))
    out = []
    for at_m, dist, j in sorted(found):
        when = at_elapsed(dep.when, at_m / WALK_SPEED_MPS)
        slot = oh.slot_of(when)
        item = _business_json(store, j, slot, poi_is_open(store, j, when))
        item["passes_at"] = when.isoformat(timespec="minutes")
        item["distance_m"] = round(dist)
        out.append(item)
    return out


def _low_comfort_streets(store, idx, scores, lengths) -> dict[str, float]:
    out: dict[str, float] = {}
    for i, s, length in zip(idx, scores, lengths):
        if s < 0.4:
            key = store.name[i] or ("a park trail" if store.highway[i] in ("path", "track") else "a footpath")
            out[key] = out.get(key, 0.0) + float(length)
    return out


def _minutes(seconds: float) -> int:
    return round(seconds / 60)


def explain(route: dict, fastest: dict) -> str:
    """One-line reason for a route, compared with the fastest one, plus a note when it passes
    somewhere people nearby reported feeling uncomfortable recently."""
    text = _explain_route(route, fastest)
    return f"{text} {RECENT_REPORT_REASON}" if route.get("reported_areas") else text


def _explain_route(route: dict, fastest: dict) -> str:
    via = route["main_streets"][0] if route["main_streets"] else None
    if route["kind"] == "fastest":
        text = f"Shortest walk: {_minutes(route['duration_s'])} min"
        return text + (f" via {via}." if via else ".")
    if route["same_as"] and "fastest" in route["same_as"]:
        return "The fastest route already scores best for your settings."

    extra = _minutes(route["duration_s"] - fastest["duration_s"])
    gains = []
    d_lit = route["lit_share"] - fastest["lit_share"]
    if route["_dark"] and d_lit >= 0.05:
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
         departure: datetime | None, weights: dict[str, float],
         waypoints: list[tuple[float, float]] | None = None,
         avoid_places: list[tuple[float, float]] | None = None,
         avoid_areas: list[tuple[float, float]] | None = None) -> dict:
    """``avoid_places`` are hard exclusions (the person's saved places). ``avoid_areas`` are spots
    to keep away from on this trip only (#57): nearby streets cost much more, so a route can still
    start or end inside one and goes through only when there's no other way."""
    t0 = time.perf_counter()
    when = local_time(departure)
    waypoints = waypoints or []
    avoid_places = avoid_places or []
    avoid_areas = avoid_areas or []
    if len(avoid_places) > MAX_AVOID_PLACES:
        raise ValueError(f"A maximum of {MAX_AVOID_PLACES} places can be avoided.")
    if len(avoid_areas) > MAX_AVOID_AREAS:
        raise ValueError(f"A maximum of {MAX_AVOID_AREAS} areas can be avoided on one trip.")
    if len(waypoints) > 5:
        raise ValueError("A trip supports at most 5 intermediate stops.")
    points = [origin, *waypoints, destination]
    snapped = []
    for index, point in enumerate(points):
        node, distance = store.snap(*point)
        if distance > MAX_SNAP_DISTANCE_M:
            raise unreachable_point(store, point, index, len(points))
        snapped.append(node)
    src, dst = snapped[0], snapped[-1]
    if len(set(snapped)) == 1:
        raise OutsideStudyArea("Your start and destination are the same place.", "same_place")

    dep = departure_info(when)
    user_w = {k: float(weights.get(k, DEFAULT_WEIGHTS[k])) for k in FACTOR_KEYS}
    # All routes are scored with the user's own weights (defaults if all zero) so they compare.
    score_w = user_w if any(user_w.values()) else dict(DEFAULT_WEIGHTS)

    # Fastest = plain walking distance. Its search also gives the walking distance to every
    # street, i.e. roughly when the walker would get there, so the comfort searches can ask
    # "is this shop open / is it dark / are the bars busy *by the time I reach it*".
    # Distances are shared across route kinds, but each kind reaches the next
    # stop at its own time. Stop order is explicit; no time is spent at stops.
    fast_legs = []
    for start, end in zip(snapped, snapped[1:]):
        checkpoint()
        fast_nodes, dist = shortest_path(store, start, end, store.length)
        hops = np.array([i for i, _ in _path_segments(store, fast_nodes)], dtype=int)
        fast_legs.append((fast_nodes, dist, hops))

    # Exclude complete street geometries, not merely their nodes or midpoints.
    # A one-metre margin covers projection/coordinate rounding at the 200 m boundary.
    blocked, avoid_xy = store.avoided_segments(avoid_places, AVOID_CLEARANCE_M)
    in_area, _ = store.avoided_segments(avoid_areas, RECENT_REPORT_AREA_M)
    area_cost = np.where(in_area, AVOID_AREA_FACTOR, 1.0)
    avoided_legs = []
    avoidance_failed = False
    if avoid_places:
        # Include original locations as well as snapped nodes and duplicate stops.
        endpoints = np.vstack([store.node_xy[snapped], project_points(points)])
        avoidance_failed = bool(np.any(np.linalg.norm(endpoints[:, None] - avoid_xy[None, :], axis=2) <= AVOID_CLEARANCE_M))
    for start, end, (_fast_nodes, _, hops) in zip(snapped, snapped[1:], fast_legs):
        if avoidance_failed:
            break
        try:
            if blocked[hops].any():
                path, _ = shortest_path(store, start, end, np.where(blocked, np.inf, store.length))
                hops = np.array([i for i, _ in _path_segments(store, path)], dtype=int)
            avoided_legs.append(hops)
        except OutsideStudyArea:
            avoidance_failed = True
            break

    unavailable = []
    routes = []
    # Each leg of the route found first (fastest): a known path that bounds the later searches.
    known_hops: dict[int, np.ndarray] = {}
    states, departures, locked_estimates = OrderedDict(), {when.timestamp(): dep}, {}
    for kind in KINDS:
        checkpoint()
        if kind != "fastest" and avoidance_failed:
            unavailable.append({"kind": kind, "reason": f"No walking route can keep {AVOID_RADIUS_M:g} m from all your avoided places. "
                                "A start, destination or stop may be inside an avoided area. Edit your places to avoid or choose different stops."})
            continue
        nodes = [src]
        elapsed, total_cost = 0.0, 0.0
        legs = []
        for index, (fast_nodes, dist, fastest_hops) in enumerate(fast_legs):
            leg_when = at_elapsed(when, elapsed)
            cost = store.length
            path = fast_nodes
            moment = leg_when.timestamp()
            if moment not in departures:
                departures[moment] = departure_info(leg_when)
            leg_dep = departures[moment]
            if kind == "fastest":
                # Walk around buildings that may be locked when the walker gets there.
                if len(_locked_on_path(store, fastest_hops, leg_dep)):
                    path = route_around_buildings(store, snapped[index], snapped[index + 1], cost,
                                                  locked_estimate(store, dist, leg_dep), leg_dep)
            elif len(fast_nodes) > 1:
                key = (index, moment)
                if key not in states:
                    states[key] = segment_state(store, None, eta_estimate(store, dist), leg_dep)
                    locked_estimates[key] = locked_estimate(store, dist, leg_dep)
                    # Multi-stop trips must not retain a region-wide state for every leg.
                    while len(states) > 2:
                        evicted, _ = states.popitem(last=False)
                        locked_estimates.pop(evicted)
                states.move_to_end(key)
                state = states[key]
                cost = scoring.edge_costs(store.length, state.penalties, _weights(user_w, kind)) * area_cost
                bound = known_hops.get(index, avoided_legs[index])
                if blocked[bound].any():
                    bound = avoided_legs[index]
                path = route_around_buildings(store, snapped[index], snapped[index + 1], cost,
                                              locked_estimates[key], leg_dep,
                                              bound, blocked=blocked)
            idx = np.array([i for i, _ in _path_segments(store, path)], dtype=int)
            known_hops.setdefault(index, idx)
            length = float(store.length[idx].sum())
            duration = length / WALK_SPEED_MPS
            total_cost += float(cost[idx].sum())
            segment_start = len(nodes) - 1
            nodes.extend(path[1:])
            legs.append({
                "from_index": index, "to_index": index + 1,
                "segment_start": segment_start, "segment_end": len(nodes) - 1,
                "distance_m": round(length, 1), "duration_s": round(duration),
                "departure_time": leg_when.isoformat(timespec="seconds"),
                "arrival_time": at_elapsed(when, elapsed + duration).isoformat(timespec="seconds"),
            })
            elapsed += duration
        route = build_route(store, kind, nodes, dep, score_w, store.length)
        route.update(legs=legs, cost=round(total_cost, 1))
        routes.append(route)

    # Recent areas the trip starts, stops or ends in can't be walked around, so they aren't listed.
    trip_xy = project_points(points)
    for r in routes:
        r["reported_areas"] = []
        for area in r["_area_hits"]:
            centre = project_points([(area.lat, area.lng)])[0]
            if np.linalg.norm(trip_xy - centre, axis=1).min() > RECENT_REPORT_AREA_M:
                r["reported_areas"].append({"lat": round(area.lat, 6), "lng": round(area.lng, 6)})
    for r in routes:
        r["same_as"] = [o["kind"] for o in routes if o is not r and o["_nodes"] == r["_nodes"]]
    fastest = routes[0]
    for r in routes:
        r["reason"] = explain(r, fastest)
    dark_during_walk = any(r["_dark"] for r in routes)
    for r in routes:
        r.pop("_nodes")
        r.pop("_low_streets")
        r.pop("_dark")
        r.pop("_area_hits")

    return {
        "request_id": uuid.uuid4().hex,
        "departure_time": when.isoformat(timespec="seconds"),
        # True when any part of the walk is after dark (a 5 pm walk in November ends in the dark).
        "is_night": dark_during_walk,
        "sun": {"sunrise": dep.sunrise.isoformat(timespec="minutes"),
                "sunset": dep.sunset.isoformat(timespec="minutes")},
        "snapped": {
            "origin": {"lat": float(store.node_lat[src]), "lng": float(store.node_lng[src])},
            "destination": {"lat": float(store.node_lat[dst]), "lng": float(store.node_lng[dst])},
            "waypoints": [{"lat": float(store.node_lat[n]), "lng": float(store.node_lng[n])}
                          for n in snapped[1:-1]],
        },
        "routes": routes,
        "unavailable_routes": unavailable,
        "avoidance": {"radius_m": AVOID_RADIUS_M, "clearance_m": AVOID_CLEARANCE_M, "places": [{"lat": lat, "lng": lng} for lat, lng in avoid_places]},
        "compute_ms": round((time.perf_counter() - t0) * 1000),
        "disclaimer": DISCLAIMER,
        "attribution": ATTRIBUTION,
    }


def help_places(store: FeatureStore, when: datetime) -> list[dict]:
    """Police stations and hospitals, with ``open`` from OSM hours (usually unknown) at ``when``."""
    slot = oh.slot_of(when)
    return [_business_json(store, int(j), slot, poi_is_open(store, int(j), when))
            for j in np.flatnonzero(store.poi_kind == "help")]


def businesses_at(store: FeatureStore, when: datetime) -> list[dict]:
    slot = oh.slot_of(when)
    poi_open = np.array([poi_is_open(store, j, when) for j in range(len(store.pois))])
    return [_business_json(store, j, slot, poi_open[j], when)
            for j, p in enumerate(store.pois) if p["kind"] in ("business", "bar")]


def _holiday_eta_windows(dep: Departure, eta_s: np.ndarray) -> list[tuple[float, float]]:
    finite_eta = np.asarray(eta_s, dtype=float)
    finite_eta = finite_eta[np.isfinite(finite_eta)]
    if not finite_eta.size:
        return []
    last_day = at_elapsed(dep.when, max(0.0, float(finite_eta.max()))).date()
    windows = []
    day = dep.when.date()
    while day <= last_day:
        midnight = datetime.combine(day, datetime.min.time(), dep.when.tzinfo)
        next_midnight = datetime.combine(day + timedelta(days=1), datetime.min.time(), dep.when.tzinfo)
        if oh.is_public_holiday(midnight):
            windows.append((midnight.timestamp() - dep.when.timestamp(),
                            next_midnight.timestamp() - dep.when.timestamp()))
        day += timedelta(days=1)
    return windows


def _holiday_openings(store: FeatureStore, dep: Departure, eta_s: np.ndarray,
                      rows: np.ndarray, pois: np.ndarray, is_open: np.ndarray) -> None:
    for start, end in _holiday_eta_windows(dep, eta_s):
        affected = np.flatnonzero((eta_s[rows] >= start) & (eta_s[rows] < end))
        for k in affected:
            poi = int(pois[k])
            opening_hours = store.pois[poi].get("opening_hours")
            if store.poi_hours_known[poi] and opening_hours and "PH" in opening_hours:
                when = at_elapsed(dep.when, float(eta_s[rows[k]]))
                is_open[k] = oh.is_open_at(opening_hours, when) is True
