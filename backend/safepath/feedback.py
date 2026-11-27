"""Feedback, segment reports and user-study responses.

Stored in Supabase when ``DATABASE_URL`` is set, otherwise in JSON-lines files under
data/feedback/ for local development. No origins, destinations or location history are stored.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import numpy as np
import shapely
from scipy.spatial import cKDTree

from .config import (
    DATA_DIR,
    DATABASE_URL,
    PROCESSED_DIR,
    RECENT_REPORT_AREA_M,
    RECENT_REPORT_CATEGORY_WEIGHT,
    RECENT_REPORT_CLUSTER_M,
    RECENT_REPORT_DURATION_H,
    RECENT_REPORT_MIN_SESSIONS,
    RECENT_REPORT_WINDOW_H,
    REPORT_HALF_LIFE_DAYS,
    REPORT_MIN_SESSIONS,
)

# Areas whose centres are this close are the same place seen at different times.
RECENT_AREA_SAME_M = RECENT_REPORT_AREA_M / 3

if TYPE_CHECKING:
    from .store import FeatureStore

TABLES = ("route_feedback", "segment_reports", "study_responses")


class LocalStore:
    def __init__(self, directory=DATA_DIR / "feedback"):
        self.dir = directory
        self.dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def insert(self, table: str, row: dict) -> str:
        row = {"id": uuid.uuid4().hex, "created_at": datetime.now(UTC).isoformat(), **row}
        with self._lock, (self.dir / f"{table}.jsonl").open("a") as f:
            f.write(json.dumps(row, default=str) + "\n")
        return row["id"]

    def segment_reports(self) -> list[dict]:
        path = self.dir / "segment_reports.jsonl"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]

    def segment_id_mappings(self) -> dict[str, list[str]]:
        path = PROCESSED_DIR / "segment_id_mappings.json"
        if not path.exists():
            return {}
        mappings: dict[str, list[str]] = defaultdict(list)
        for row in json.loads(path.read_text()):
            if row["current_segment_id"] is not None:
                mappings[row["source_segment_id"]].append(row["current_segment_id"])
            else:
                mappings.setdefault(row["source_segment_id"], [])
        return dict(mappings)


class PostgresStore:
    def __init__(self, dsn: str):
        from psycopg_pool import ConnectionPool

        self.pool = ConnectionPool(dsn, min_size=1, max_size=5, open=True,
                                   kwargs={"autocommit": True, "prepare_threshold": None})

    def insert(self, table: str, row: dict) -> str:
        import psycopg

        try:
            return self._insert(table, row)
        except psycopg.errors.UndefinedColumn:
            # The report-location migration hasn't been run yet: keep the report, minus its location.
            if table != "segment_reports" or "lat" not in row:
                raise
            return self._insert(table, {k: v for k, v in row.items() if k not in ("lat", "lng")})

    def _insert(self, table: str, row: dict) -> str:
        from psycopg.types.json import Jsonb

        assert table in TABLES
        cols = list(row)
        values = [Jsonb(v) if isinstance(v, (dict, list)) else v for v in row.values()]
        sql = (f"insert into {table} ({', '.join(cols)}) values "
               f"({', '.join(['%s'] * len(cols))}) returning id")
        with self.pool.connection() as conn:
            return str(conn.execute(sql, values).fetchone()[0])

    def segment_reports(self) -> list[dict]:
        import psycopg

        cols = "segment_id, category, is_night, session_id, created_at, observed_at"
        where = " from segment_reports where created_at > now() - make_interval(days => %s)"
        with self.pool.connection() as conn:
            try:
                cur = conn.execute(f"select {cols}, lat, lng{where}", [REPORT_HALF_LIFE_DAYS * 6])
            except psycopg.errors.UndefinedColumn:  # location migration not run yet
                cur = conn.execute(f"select {cols}{where}", [REPORT_HALF_LIFE_DAYS * 6])
            names = [c.name for c in cur.description]
            return [dict(zip(names, r)) for r in cur.fetchall()]

    def segment_id_mappings(self) -> dict[str, list[str]]:
        import psycopg

        with self.pool.connection() as conn:
            try:
                rows = conn.execute(
                    "select source_segment_id, current_segment_id from segment_id_mappings "
                    "order by source_segment_id, current_segment_id"
                ).fetchall()
            except psycopg.errors.UndefinedTable:
                return {}
        mappings: dict[str, list[str]] = defaultdict(list)
        for source, target in rows:
            if target is not None:
                mappings[source].append(target)
            else:
                mappings.setdefault(source, [])
        return dict(mappings)


def open_store():
    return PostgresStore(DATABASE_URL) if DATABASE_URL else LocalStore()


def _when(value) -> datetime:
    return datetime.fromisoformat(value) if isinstance(value, str) else value


def report_penalties(reports: list[dict], seg_index: dict[str, int], n_segments: int,
                     now: datetime | None = None,
                     segment_mappings: dict[str, list[str]] | None = None
                     ) -> tuple[np.ndarray, np.ndarray]:
    """Night and day penalty arrays from shared segment reports.

    A segment is affected only once at least ``REPORT_MIN_SESSIONS`` independent sessions have
    reported it; each session counts once, weighted by how recent its latest report is.
    """
    now = now or datetime.now(UTC)
    latest: dict[tuple[str, bool], dict[str, datetime]] = defaultdict(dict)
    for r in reports:
        created = _when(r["created_at"])
        source_id = r["segment_id"]
        if source_id in seg_index:
            targets = [source_id]
        else:
            targets = (segment_mappings or {}).get(source_id, [])
        for target in targets:
            key = (target, bool(r["is_night"]))
            prev = latest[key].get(r["session_id"])
            latest[key][r["session_id"]] = max(created, prev) if prev else created

    night, day = np.zeros(n_segments), np.zeros(n_segments)
    for (seg, is_night), sessions in latest.items():
        i = seg_index.get(seg)
        if i is None or len(sessions) < REPORT_MIN_SESSIONS:
            continue
        ages = np.array([(now - t).total_seconds() / 86400 for t in sessions.values()])
        effective = float(np.sum(0.5 ** (ages / REPORT_HALF_LIFE_DAYS)))
        if effective < REPORT_MIN_SESSIONS / 2:
            continue
        (night if is_night else day)[i] = min(effective / 5.0, 1.0)
    return night, day


@dataclass
class RecentArea:
    """A place where people nearby reported feeling uncomfortable around the same time."""

    lat: float
    lng: float
    start: float          # epoch seconds: the earliest report in it (it doesn't count before then)
    until: float          # epoch seconds: the area no longer counts after this
    segments: np.ndarray  # street indices within RECENT_REPORT_AREA_M of the centre


@dataclass(frozen=True)
class RecentReports:
    """Everything the router needs about recent areas, replaced as one object on each refresh so a
    route being planned never sees half of an old refresh and half of a new one."""

    areas: tuple[RecentArea, ...]
    start: np.ndarray     # per street: earliest start of an area covering it (inf = none)
    until: np.ndarray     # per street: latest end of an area covering it (0 = none)

    @classmethod
    def build(cls, areas: list[RecentArea], n_segments: int) -> RecentReports:
        start, until = np.full(n_segments, np.inf), np.zeros(n_segments)
        for a in areas:
            start[a.segments] = np.minimum(start[a.segments], a.start)
            until[a.segments] = np.maximum(until[a.segments], a.until)
        return cls(tuple(areas), start, until)

    def active(self, rows: np.ndarray, at: np.ndarray) -> np.ndarray:
        """Is each street in a recent area at the moment (epoch seconds) it's reached?"""
        return (self.start[rows] <= at) & (at < self.until[rows])


def same_recent_reports(a: RecentReports, b: RecentReports) -> bool:
    """Identity may be reused only if both timing and all reported area details agree."""
    return (np.array_equal(a.start, b.start) and np.array_equal(a.until, b.until)
            and len(a.areas) == len(b.areas)
            and all((x.lat, x.lng, x.start, x.until) == (y.lat, y.lng, y.start, y.until)
                    and np.array_equal(x.segments, y.segments) for x, y in zip(a.areas, b.areas)))


def recent_report_areas(reports: list[dict], store: FeatureStore, now: datetime | None = None,
                        segment_mappings: dict[str, list[str]] | None = None) -> list[RecentArea]:
    """Areas from the short-term rule (#57).

    Reports from at least ``RECENT_REPORT_MIN_SESSIONS`` different sessions within
    ``RECENT_REPORT_CLUSTER_M`` and ``RECENT_REPORT_WINDOW_H`` of each other make an area, which
    lasts ``RECENT_REPORT_DURATION_H`` after its latest report. A session counts once however often
    it reports. A report's time is when it was noticed (never later than when it was sent); its
    place is where it was sent from, or the middle of the reported street for map reports.
    """
    from .store import project_points

    now = now or datetime.now(UTC)
    window = timedelta(hours=RECENT_REPORT_WINDOW_H)
    duration = timedelta(hours=RECENT_REPORT_DURATION_H)
    points, times, sessions, weights = [], [], [], []
    for r in reports:
        when = min(_when(r.get("observed_at") or r["created_at"]), _when(r["created_at"]))
        if not now - window - duration < when <= now:
            continue
        if r.get("lat") is not None and r.get("lng") is not None:
            point = (float(r["lat"]), float(r["lng"]))
        else:
            ids = [r["segment_id"]] if r["segment_id"] in store.seg_index else \
                (segment_mappings or {}).get(r["segment_id"], [])
            # A mapping can point at a street the loaded data no longer has; skip it like report_penalties.
            known = [store.seg_index[i] for i in ids if i in store.seg_index]
            if not known:
                continue
            c = store.segment_coords(known[0])
            point = (float(c[:, 1].mean()), float(c[:, 0].mean()))
        points.append(point)
        times.append(when)
        sessions.append(r["session_id"])
        weights.append(RECENT_REPORT_CATEGORY_WEIGHT.get(r["category"], 1.0))
    if not points:
        return []

    xy = project_points(points)
    nearby = cKDTree(xy).query_ball_point(xy, RECENT_REPORT_CLUSTER_M)
    found: list[tuple[datetime, np.ndarray]] = []
    # Each report, with the earlier ones near it in place and time, may complete an area.
    for i in np.argsort(times, kind="stable"):
        near = sorted(j for j in nearby[i] if times[i] - window <= times[j] <= times[i])
        per_session: dict[str, float] = {}
        for j in near:
            per_session[sessions[j]] = max(per_session.get(sessions[j], 0.0), weights[j])
        if sum(per_session.values()) >= RECENT_REPORT_MIN_SESSIONS and times[i] + duration > now:
            found.append((times[i], np.array(near)))

    areas: list[RecentArea] = []
    kept_xy: list[np.ndarray] = []
    for latest, members in sorted(found, key=lambda f: f[0], reverse=True):
        centre = xy[members].mean(axis=0)
        # Each new report near a place makes another, slightly shifted area; keep the latest of
        # those. Areas further apart than this are kept separately, so none of them loses its streets.
        if any(np.hypot(*(centre - k)) <= RECENT_AREA_SAME_M for k in kept_xy):
            continue
        kept_xy.append(centre)
        lat = float(np.mean([points[j][0] for j in members]))
        lng = float(np.mean([points[j][1] for j in members]))
        segs = store.segment_tree.query(shapely.points(centre), predicate="dwithin",
                                        distance=RECENT_REPORT_AREA_M)
        first = min(times[j] for j in members)
        areas.append(RecentArea(lat, lng, first.timestamp(), (latest + duration).timestamp(),
                                np.asarray(segs, dtype=int)))
    return areas
