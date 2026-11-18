"""Feedback, segment reports and user-study responses.

Stored in Supabase when ``DATABASE_URL`` is set, otherwise in JSON-lines files under
data/feedback/ for local development. No origins, destinations or location history are stored.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections import defaultdict
from datetime import UTC, datetime

import numpy as np

from .config import DATA_DIR, DATABASE_URL, PROCESSED_DIR, REPORT_HALF_LIFE_DAYS, REPORT_MIN_SESSIONS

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
        from psycopg.types.json import Jsonb

        assert table in TABLES
        cols = list(row)
        values = [Jsonb(v) if isinstance(v, (dict, list)) else v for v in row.values()]
        sql = (f"insert into {table} ({', '.join(cols)}) values "
               f"({', '.join(['%s'] * len(cols))}) returning id")
        with self.pool.connection() as conn:
            return str(conn.execute(sql, values).fetchone()[0])

    def segment_reports(self) -> list[dict]:
        with self.pool.connection() as conn:
            cur = conn.execute(
                "select segment_id, category, is_night, session_id, created_at from segment_reports "
                "where created_at > now() - make_interval(days => %s)", [REPORT_HALF_LIFE_DAYS * 6])
            cols = [c.name for c in cur.description]
            return [dict(zip(cols, r)) for r in cur.fetchall()]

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
        created = r["created_at"]
        if isinstance(created, str):
            created = datetime.fromisoformat(created)
        source_id = r["segment_id"]
        targets = (segment_mappings or {}).get(source_id)
        if targets is None:
            targets = [source_id] if source_id in seg_index else []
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
