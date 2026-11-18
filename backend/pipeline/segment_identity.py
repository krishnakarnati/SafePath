"""Match rebuilt street segments to their previous IDs using projected geometry."""

from __future__ import annotations

from dataclasses import dataclass

import shapely
from shapely import STRtree
from shapely.geometry import LineString


@dataclass(frozen=True)
class SegmentMapping:
    source_segment_id: str
    current_segment_id: str | None
    status: str
    coverage: float


def persisted_mappings(mappings: list[SegmentMapping]) -> list[SegmentMapping]:
    """Drop identity rows; callers fall back to the segment ID itself."""
    return [mapping for mapping in mappings if mapping.status != "stable"]


def map_segments(
    old_segments: list[tuple[str, LineString]],
    new_segments: list[tuple[str, LineString]],
    tolerance_m: float = 5.0,
) -> list[SegmentMapping]:
    """Map previous segments to current segments; geometries must use a metric CRS.

    A one-to-one target must cover at least 80% of the old segment; the target may be longer.
    A split is accepted only when multiple well-covered targets jointly cover at least 80% of
    the old segment.
    Nearby but inconclusive candidates are recorded as ambiguous, never guessed.
    """
    if not new_segments:
        return [SegmentMapping(old_id, None, "unmatched", 0.0) for old_id, _ in old_segments]

    ids = [segment_id for segment_id, _ in new_segments]
    id_index = {segment_id: i for i, segment_id in enumerate(ids)}
    geometries = [geometry for _, geometry in new_segments]
    tree = STRtree(geometries)
    results = []

    for old_id, old_geom in old_segments:
        same_id = id_index.get(old_id)
        if same_id is not None:
            results.append(SegmentMapping(old_id, old_id, "stable", 1.0))
            continue

        nearby = tree.query(old_geom.buffer(tolerance_m))
        if not len(nearby):
            results.append(SegmentMapping(old_id, None, "unmatched", 0.0))
            continue

        old_length = max(float(old_geom.length), 1e-9)
        candidates = []
        for index in nearby.tolist():
            new_geom = geometries[index]
            new_length = max(float(new_geom.length), 1e-9)
            old_coverage = float(old_geom.intersection(new_geom.buffer(tolerance_m)).length / old_length)
            new_coverage = float(new_geom.intersection(old_geom.buffer(tolerance_m)).length / new_length)
            if old_coverage > 0.01 and (new_coverage >= 0.7 or old_coverage >= 0.8):
                candidates.append((index, min(old_coverage, new_coverage), old_coverage, new_coverage))

        if not candidates:
            results.append(SegmentMapping(old_id, None, "unmatched", 0.0))
            continue

        # Union avoids counting overlapping target segments twice when measuring a split.
        covered = shapely.union_all([geometries[i].buffer(tolerance_m) for i, *_ in candidates])
        total_coverage = min(1.0, float(old_geom.intersection(covered).length / old_length))
        high_coverage = [candidate for candidate in candidates if candidate[2] >= 0.8]
        if len(high_coverage) == 1:
            i = high_coverage[0][0]
            results.append(SegmentMapping(old_id, ids[i], "mapped", high_coverage[0][2]))
        elif len(candidates) > 1:
            intervals = []
            for i, *_ in candidates:
                endpoints = [shapely.get_point(geometries[i], j) for j in (0, -1)]
                positions = [float(shapely.line_locate_point(old_geom, point)) / old_length
                             for point in endpoints]
                intervals.append((max(0.0, min(positions)), min(1.0, max(positions))))
            intervals.sort()
            union_length = overlap_length = 0.0
            interval_start, interval_end = intervals[0]
            for start, end in intervals[1:]:
                if start <= interval_end:
                    overlap_length += max(0.0, min(interval_end, end) - start)
                    interval_end = max(interval_end, end)
                else:
                    union_length += interval_end - interval_start
                    interval_start, interval_end = start, end
            union_length += interval_end - interval_start
            is_split = (
                total_coverage >= 0.8
                and union_length >= 0.8
                and overlap_length <= union_length * 0.1
                and all(new_coverage >= 0.7 for _, _, _, new_coverage in candidates)
            )
            if is_split:
                for i, score, *_ in candidates:
                    results.append(SegmentMapping(old_id, ids[i], "split", score))
            else:
                results.append(SegmentMapping(old_id, None, "ambiguous", total_coverage))
        else:
            results.append(SegmentMapping(old_id, None, "ambiguous", total_coverage))

    return results


def compose_mappings(
    previous: list[tuple[str, str | None, str, float]],
    current: list[SegmentMapping],
) -> list[SegmentMapping]:
    """Carry historical aliases forward through one refresh, including split mappings."""
    by_source: dict[str, list[SegmentMapping]] = {}
    for mapping in current:
        by_source.setdefault(mapping.source_segment_id, []).append(mapping)

    composed: dict[tuple[str, str | None], SegmentMapping] = {}
    for mapping in current:
        composed[(mapping.source_segment_id, mapping.current_segment_id)] = mapping

    for source_id, prior_target, prior_status, prior_coverage in previous:
        if source_id in by_source and any(m.status == "stable" for m in by_source[source_id]):
            composed[(source_id, source_id)] = SegmentMapping(source_id, source_id, "stable", 1.0)
            continue
        if prior_target is None:
            composed[(source_id, None)] = SegmentMapping(source_id, None, prior_status, prior_coverage)
            continue
        next_targets = by_source.get(prior_target)
        if not next_targets:
            composed[(source_id, None)] = SegmentMapping(source_id, None, "unmatched", 0.0)
            continue
        for target in next_targets:
            status = target.status if target.current_segment_id is None else (
                "stable" if prior_status == "stable" and target.status == "stable" else target.status
            )
            composed[(source_id, target.current_segment_id)] = SegmentMapping(
                source_id, target.current_segment_id, status, min(prior_coverage, target.coverage)
            )

    return list(composed.values())
