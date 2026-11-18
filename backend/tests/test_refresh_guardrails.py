from contextlib import nullcontext
from types import SimpleNamespace

import psycopg
import pytest

pytest.importorskip("osmnx")

from pipeline import fetch, load_postgis
from safepath.feedback import PostgresStore


def test_overpass_rejects_timeout_remarks(monkeypatch):
    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {"remark": "Query timed out. Partial data returned", "elements": []}

    monkeypatch.setattr(fetch.requests, "post", lambda *args, **kwargs: FakeResponse())
    monkeypatch.setattr(fetch.time, "sleep", lambda *_args, **_kwargs: None)

    with pytest.raises(RuntimeError, match="remark|timeout|partial data"):
        fetch.overpass("node(1);")


def test_validate_feature_counts_rejects_sharp_drop():
    current = {"segments": 100, "pois": 80, "lamps": 50}
    new = {"segments": 40, "pois": 60, "lamps": 40}

    with pytest.raises(RuntimeError, match="segments|pois|lamps"):
        load_postgis.validate_feature_counts(current, new)


def test_refresh_replaces_only_feature_tables_and_preserves_references():
    assert "segments" in load_postgis.FEATURE_TABLES
    assert "segment_reports" not in load_postgis.FEATURE_TABLES
    assert "study_responses" not in load_postgis.FEATURE_TABLES
    assert "segment_id_mappings" not in load_postgis.FEATURE_TABLES


def test_missing_mapping_table_returns_empty_aliases():
    class MissingTableConnection:
        def execute(self, *_args, **_kwargs):
            raise psycopg.errors.UndefinedTable("segment_id_mappings does not exist")

    store = PostgresStore.__new__(PostgresStore)
    store.pool = SimpleNamespace(connection=lambda: nullcontext(MissingTableConnection()))

    assert store.segment_id_mappings() == {}
