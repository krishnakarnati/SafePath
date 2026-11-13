from datetime import UTC, datetime

from shapely.geometry import LineString

from pipeline.segment_identity import SegmentMapping, compose_mappings, map_segments
from safepath.feedback import report_penalties


def test_maps_stable_and_changed_geometry_ids():
    old = [("same-id", LineString([(0, 0), (100, 0)])),
           ("renumbered", LineString([(0, 10), (100, 10)]))]
    new = [("same-id", LineString([(1, 0), (101, 0)])),
           ("new-id", LineString([(0, 10), (100, 10)]))]

    mappings = map_segments(old, new)

    assert {(m.source_segment_id, m.current_segment_id, m.status) for m in mappings} == {
        ("same-id", "same-id", "stable"),
        ("renumbered", "new-id", "mapped"),
    }


def test_split_is_explicit_and_unmatched_is_not_guessed():
    old = [("split-old", LineString([(0, 0), (100, 0)])),
           ("gone", LineString([(0, 20), (100, 20)]))]
    new = [("part-a", LineString([(0, 0), (49, 0)])),
           ("part-b", LineString([(51, 0), (100, 0)]))]

    mappings = map_segments(old, new)

    assert {(m.source_segment_id, m.current_segment_id, m.status) for m in mappings} == {
        ("split-old", "part-a", "split"),
        ("split-old", "part-b", "split"),
        ("gone", None, "unmatched"),
    }


def test_partial_overlap_is_marked_ambiguous():
    mappings = map_segments(
        [("old", LineString([(0, 0), (100, 0)]))],
        [("candidate", LineString([(0, 0), (60, 0)]))],
    )

    assert len(mappings) == 1
    assert mappings[0].status == "ambiguous"
    assert mappings[0].current_segment_id is None


def test_historical_aliases_compose_across_refreshes():
    previous = [("old", "middle", "mapped", 0.95)]
    current = [
        SegmentMapping("middle", "new-a", "split", 0.48),
        SegmentMapping("middle", "new-b", "split", 0.47),
    ]

    mappings = compose_mappings(previous, current)

    assert {(m.source_segment_id, m.current_segment_id, m.status) for m in mappings} == {
        ("middle", "new-a", "split"),
        ("middle", "new-b", "split"),
        ("old", "new-a", "split"),
        ("old", "new-b", "split"),
    }


def test_reports_follow_mapped_ids_after_refresh_and_unmatched_stays_inactive():
    now = datetime(2026, 11, 13, tzinfo=UTC)
    reports = [
        {"segment_id": "old", "is_night": True, "session_id": f"s{i}", "created_at": now}
        for i in range(3)
    ]
    night, _ = report_penalties(
        reports,
        {"new-a": 0, "new-b": 1},
        2,
        now=now,
        segment_mappings={"old": ["new-a", "new-b"], "orphan": []},
    )

    assert night[0] > 0
    assert night[1] > 0
    unmatched, _ = report_penalties(
        [{**reports[0], "segment_id": "orphan"}],
        {"new-a": 0},
        1,
        now=now,
        segment_mappings={"orphan": []},
    )
    assert unmatched.tolist() == [0.0]
