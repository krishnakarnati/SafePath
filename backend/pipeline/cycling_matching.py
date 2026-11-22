"""Offline municipal facility matching, partial coverage and reproducible SQLite cache.

Run ``python -m pipeline.cycling_matching build --refresh`` for full acquisition.
Without --refresh, rebuild from the last complete cycling_audit capture.
No graph mutation, routing weights, public endpoints or database connections.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import perf_counter

from pyproj.exceptions import ProjError
from shapely import STRtree, set_precision
from shapely.geometry import LineString, Point, shape
from shapely.ops import substring, unary_union

from pipeline import cycling_audit
from pipeline import cycling_network as network
from pipeline.cycling_enrichment import city_polygons, geometry_municipality, names
from pipeline.cycling_infrastructure import MUNICIPALITIES, classify, wgs84_geometry
from safepath.config import PROCESSED_DIR
from safepath.cycling_facilities import (
    CACHE,
    OUTPUT,
    SOURCES,
    CyclingInfrastructureAttributes,
    cache_identity,
)
from safepath.cycling_router import get_cycling_router
from safepath.cycling_runtime import digest

logger = logging.getLogger(__name__)
REPORT = OUTPUT / 'coverage.json'
# Dataset-specific maps, never interpretations of arbitrary label substrings.
CATEGORIES = {
    'waterloo': {'conventional bike lane': 'painted_bike_lane', 'buffered bike lane': 'buffered_bike_lane',
                 'separated bike lane': 'protected_bike_lane', 'raised cycle track': 'cycle_track',
                 'signed route with mixed traffi': 'shared_roadway', 'paved shoulder': 'other_bicycle_facility'},
    'kitchener': {'bicycle lane': 'painted_bike_lane', 'bicycle lane (contraflow)': 'painted_bike_lane',
                  'bicycle lane (separated)': 'protected_bike_lane', 'cycle track': 'cycle_track',
                  'marked shared-use': 'shared_roadway', 'neighbourhood bikeway': 'shared_roadway',
                  'signed route': 'shared_roadway', 'paved shoulder': 'other_bicycle_facility',
                  'crossbike': 'other_bicycle_facility', 'separate crossride': 'other_bicycle_facility',
                  'transition to bmut': 'other_bicycle_facility'},
    'cambridge': {'bike lane': 'painted_bike_lane', 'wide shared lane': 'shared_roadway',
                  'signed route': 'shared_roadway', 'paved shoulder': 'other_bicycle_facility',
                  'multi-use primary': 'multi_use_path', 'multi-use secondary': 'multi_use_path'},
}
PATH_TYPES = {'multi_use_path', 'cycle_track'}
PATH_HIGHWAYS = {'cycleway', 'path', 'footway', 'pedestrian', 'track'}


def normalize(city, record, epsg):
    attrs = record['attributes']
    props = classify(city, attrs)
    raw = str(props['raw_category'] or '').strip().casefold()
    category = CATEGORIES[city].get(raw, 'unknown')
    # Kitchener's broader pedestrian/trail inventory is not automatically bicycle-permitted.
    # Cambridge park/walkway/bridge describes structure, not permission or protection.
    geom = wgs84_geometry(record.get('geometry'), epsg)
    geometry = shape(geom)
    if not geometry.is_valid or geometry.is_empty or geometry.length == 0:
        raise ValueError('Empty, invalid or zero-length facility')
    oid = attrs['OBJECTID_1' if city == 'cambridge' else 'OBJECTID']
    return dict(id=f'{city}:{oid}', municipality=city, source_dataset=f'{city}_cycling',
                source_url=cycling_audit.LAYERS[f'{city}_cycling'][0], source_record_id=oid,
                municipal_asset_id=props['municipal_record_id'], original_facility_type=props['raw_category'],
                original_description={key: attrs.get(key) for key in ('CATEGORY', 'ASSET_TYPE', 'NOTES', 'FEATURE_TYPE')},
                category=category, status=cycling_audit.lifecycle(props['status']),
                road_name=attrs.get('STREET') or attrs.get('STREET_NAME') or attrs.get('NAME'),
                direction='unknown', direction_evidence=None,
                # RIGHT/LEFT are relative to municipal road references, not OSM digitization.
                raw_attributes=attrs, raw_geometry=record.get('geometry'), source_epsg=epsg,
                geometry=geom, crs='EPSG:4326')


def deduplicate(features):
    unique = {}
    for feature in features:
        if feature['id'] in unique and unique[feature['id']] != feature:
            raise ValueError(f"Conflicting duplicate source ID {feature['id']}")
        unique[feature['id']] = feature
    return [unique[key] for key in sorted(unique)]


def acquire(*, refresh=False, report_path=PROCESSED_DIR / 'CYCLING_AUDIT.json', output=SOURCES):
    if refresh and cycling_audit.main([]) != 0:
        raise ValueError('Municipal capture failed; no new complete matching snapshot published')
    report = json.loads(Path(report_path).read_text(encoding='utf-8'))
    root = Path(__file__).resolve().parents[2]
    raw_directory = Path(report['raw_capture_directory'])
    if not raw_directory.is_absolute():
        raw_directory = root / raw_directory
    features, cities = [], {}
    for city in MUNICIPALITIES:
        raw_path = raw_directory / f'{city}.json'
        document = json.loads(raw_path.read_text(encoding='utf-8'))
        evidence = document['evidence']
        if not evidence['complete'] or evidence['reported_count'] != len(document['records']):
            raise ValueError(f'{city}: incomplete/pilot capture is not acceptable')
        accepted, rejected = [], []
        for item in document['records']:
            try:
                accepted.append(normalize(city, item['feature'], item['response_epsg']))
            except (ValueError, ProjError, OverflowError) as exc:
                rejected.append(dict(record=item['feature']['attributes'], reason=str(exc)))
        unique = deduplicate(accepted)
        features.extend(unique)
        cities[city] = dict(fetched=len(document['records']), valid=len(unique), rejected=rejected,
                            duplicates=len(accepted) - len(unique), captured_at=evidence['finished_at'],
                            source_url=evidence['service_url'], raw_sha256=digest(raw_path), available=True,
                            categories=dict(Counter(f['category'] for f in unique)),
                            statuses=dict(Counter(f['status'] for f in unique)),
                            source_metadata=evidence['metadata'], source_item=evidence['item'])
        logger.info('%s: %d fetched, %d valid', city, len(document['records']), len(unique))
    result = dict(municipalities=cities, features=features)
    cycling_audit.write_json(Path(output), result)
    return result


def line_parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'LineString':
        return [geometry] if geometry.length > 0 else []
    if geometry.geom_type == 'MultiLineString':
        return [line for line in geometry.geoms if not line.is_empty and line.length > 0]
    if geometry.geom_type == 'GeometryCollection':
        return [part for geom in geometry.geoms for part in line_parts(geom)]
    return []


def intervals_union(intervals):
    result = []
    for start, end in sorted(intervals):
        if not math.isfinite(start) or not math.isfinite(end):
            raise ValueError('Nonfinite coverage interval')
        if end <= start:
            continue
        if result and start <= result[-1][1] + 1e-6:
            result[-1][1] = max(end, result[-1][1])
        else:
            result.append([start, end])
    return result


def interval_length(intervals):
    return sum(end - start for start, end in intervals_union(intervals))


def subtract_intervals(intervals, excluded):
    """Remove portions whose source geometry supports contradictory local headings."""
    output = []
    for start, end in intervals_union(intervals):
        for a, b in intervals_union(excluded):
            if b <= start or a >= end:
                continue
            if a > start:
                output.append([start, a])
            start = max(start, b)
            if start >= end:
                break
        if start < end:
            output.append([start, end])
    return output


def overlap_intervals(edge, source, tolerance=5, *, direction=None):
    """Local segment headings + flat-ended corridor clipping, in projected metres.

    Flat caps avoid extending coverage past source endpoints at intersections.
    Linear references preserve fragmented coverage instead of spanning gaps.
    """
    output, opposite, offset = [], [], 0.0
    for a, b in zip(edge.coords, list(edge.coords)[1:]):
        segment = LineString([a, b])
        length = segment.length
        if length == 0:
            continue
        dx, dy = b[0] - a[0], b[1] - a[1]
        for part in line_parts(source):
            if segment.distance(part) > tolerance:
                continue
            for c, d in zip(part.coords, list(part.coords)[1:]):
                ex, ey = d[0] - c[0], d[1] - c[1]
                norm = length * math.hypot(ex, ey)
                if not norm or abs((dx * ex + dy * ey) / norm) < math.cos(math.radians(20)):
                    continue
                clipped = segment.intersection(LineString([c, d]).buffer(tolerance, cap_style=2))
                for line in line_parts(clipped):
                    positions = [segment.project(line.interpolate(position, normalized=True)) for position in (0, 1)]
                    same = dx * ex + dy * ey > 0
                    target = output if direction is None or same == (direction == 'forward') else opposite
                    target.append([offset + min(positions), offset + max(positions)])
        offset += length
    return subtract_intervals(output, opposite) if direction is not None else intervals_union(output)


def grade(tags):
    return any(str(tags.get(key, '')).lower() not in ('', 'no', 'false', '0', 'none')
               for key in ('layer', 'bridge', 'tunnel'))


def eligible_context(feature, edge):
    highway = edge.highway
    category = feature['category']
    if category == 'unknown':
        return False
    if category in PATH_TYPES:
        return highway in PATH_HIGHWAYS
    if category == 'protected_bike_lane':
        # A roadside facility cannot confer protection on a nearby motor roadway.
        return highway in PATH_HIGHWAYS or any(str(value).lower() in ('track', 'protected_lane')
            for key, value in edge.osm_tags.items() if key.startswith('cycleway'))
    if highway in PATH_HIGHWAYS:
        return False
    return True


class FacilityMatcher:
    def __init__(self, features, edges):
        self.features = deduplicate(features)
        self.lines = [network.transform(shape(f['geometry']), network.TO_METRES) for f in self.features]
        self.tree = STRtree(self.lines)
        self.names = [names(f['road_name']) for f in self.features]
        # One entry per physical source edge; exact parallel sources stay distinct.
        self.graph_edges = list({edge.source_segment: edge for edge in edges}.values())
        self.graph_lines = [network.transform(edge.geometry, network.TO_METRES) for edge in self.graph_edges]
        self.graph_tree = STRtree(self.graph_lines)

    def competing(self, edge, line, feature, source, covered):
        for index in self.graph_tree.query(line.buffer(6)):
            other, other_line = self.graph_edges[index], self.graph_lines[index]
            if other.source_segment == edge.source_segment or not eligible_context(feature, other):
                continue
            if grade(other.osm_tags):
                continue
            # Adjacent continuation is not competition; overlapping parallel geometry is.
            overlap = interval_length(overlap_intervals(line, other_line, 5))
            if overlap < max(5, covered * .7):
                continue
            other_overlap = interval_length(overlap_intervals(other_line, source, 5))
            if other_overlap >= min(covered, other_line.length) * .7:
                return True
        return False

    def match(self, edge):
        line = network.transform(edge.geometry, network.TO_METRES)
        matches, uncertain = [], []
        edge_names = names(edge.name)
        for index in self.tree.query(line.buffer(5)):
            feature, source = self.features[index], self.lines[index]
            if feature['status'] != 'active' or not eligible_context(feature, edge):
                continue
            direction = feature['direction'] if feature.get('direction_evidence') else 'unknown'
            local_direction = direction if source.geom_type == 'LineString' and direction in ('forward', 'reverse') else None
            intervals = overlap_intervals(line, source, direction=local_direction)
            covered = interval_length(intervals)
            if covered < min(5, line.length * .8) or covered < 1:
                continue
            reason = None
            structure = str(feature.get('raw_attributes', {}).get('FEATURE_TYPE', '')).strip().upper()
            if grade(edge.osm_tags) or structure in ('BRIDGE', 'OVERPASS', 'UNDERPASS'):
                reason = 'unverified_grade_separation'
            elif structure == 'NA (VIRTUAL LINK)':
                reason = 'non_physical_virtual_link'
            elif self.names[index] and edge_names and not self.names[index] & edge_names:
                reason = 'road_name_conflict'
            elif self.competing(edge, line, feature, source, covered):
                reason = 'parallel_graph_competitor'
            # Source geometry direction is digitization, never inferred traffic flow.
            if direction in ('forward', 'reverse') and source.geom_type != 'LineString':
                reason = 'multipart_direction_ambiguous'
            record = dict(source_id=feature['id'], category=feature['category'], municipality=feature['municipality'],
                          intervals_m=intervals, matched_length_m=covered,
                          coverage_fraction=min(1, covered / line.length), directional_applicability=direction,
                          direction_evidence=feature.get('direction_evidence'),
                          confidence='conservative_geometry' if reason is None else 'uncertain', reason=reason)
            (uncertain if reason else matches).append(record)
        # Distinct categories on the same portion are conflicts, never a comfort ranking.
        conflicting = set()
        for i, first in enumerate(matches):
            for second in matches[i + 1:]:
                if first['category'] == second['category']:
                    continue
                common = sum(max(0, min(b, d) - max(a, c)) for a, b in first['intervals_m']
                             for c, d in second['intervals_m'])
                if common > 1:
                    conflicting.update((first['source_id'], second['source_id']))
        retained = []
        for match in matches:
            if match['source_id'] in conflicting:
                uncertain.append(dict(match, reason='conflicting_categories', confidence='uncertain'))
            else:
                retained.append(match)
        coverage = interval_length([interval for match in retained for interval in match['intervals_m']])
        categories = {}
        for category in sorted({match['category'] for match in retained}):
            length = interval_length([interval for match in retained if match['category'] == category
                                      for interval in match['intervals_m']])
            categories[category] = dict(matched_length_m=length, coverage_fraction=min(1, length / line.length))
        confirmed = interval_length([interval for match in retained if match['directional_applicability'] != 'unknown'
                                     for interval in match['intervals_m']])
        return dict(u=edge.u, v=edge.v, key=edge.key, status='matched' if retained else 'ambiguous' if uncertain else 'no_match',
                    matched_length_m=coverage, coverage_fraction=min(1, coverage / line.length),
                    confirmed_directional_coverage_fraction=min(1, confirmed / line.length),
                    categories=categories, matches=retained, ambiguous=uncertain,
                    osm_cycling_tags={key: value for key, value in edge.osm_tags.items()
                                      if key.startswith(('cycleway', 'bicycle', 'oneway'))},
                    projected_edge_length_m=line.length)


def build(router, *, sources_path=SOURCES, boundaries_path=network.BOUNDARIES, output=CACHE,
          report_path=REPORT, rebuild=False):
    started = perf_counter()
    identity = cache_identity(router, sources_path, boundaries_path)
    boundaries = json.loads(Path(boundaries_path).read_text(encoding='utf-8'))
    if network.boundary_hash(boundaries) != router.validation['provenance']['boundary_hash']:
        raise ValueError('Infrastructure boundaries do not match graph boundaries')
    if not rebuild:
        try:
            with CyclingInfrastructureAttributes(router, output, sources_path, boundaries_path) as cache:
                return dict(cache.coverage, cache_reused=True)
        except ValueError:
            pass
    document = json.loads(Path(sources_path).read_text(encoding='utf-8'))
    features = deduplicate(document['features'])
    matcher = FacilityMatcher(features, router.edges)
    polygons = city_polygons(boundaries)
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    groups, feature_matches, feature_ambiguous = defaultdict(Counter), set(), set()
    category_lengths, examples = Counter(), defaultdict(list)
    physical_intervals, physical_geometry = defaultdict(list), {}
    with NamedTemporaryFile(dir=output.parent, delete=False) as handle:
        temporary = Path(handle.name)
    connection = None
    try:
        connection = sqlite3.connect(temporary)
        connection.executescript('CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);'
            'CREATE TABLE edges(u INTEGER,v INTEGER,edge_key INTEGER,attributes TEXT NOT NULL,PRIMARY KEY(u,v,edge_key));'
            'CREATE TABLE features(id TEXT PRIMARY KEY,feature TEXT NOT NULL);'
            'CREATE TABLE relationships(u INTEGER,v INTEGER,edge_key INTEGER,source_id TEXT,status TEXT,coverage TEXT NOT NULL,'
            'PRIMARY KEY(u,v,edge_key,source_id));'
            'CREATE INDEX relationships_source ON relationships(source_id);')
        connection.executemany('INSERT INTO features VALUES(?,?)',
                               [(f['id'], json.dumps(f)) for f in features])
        for number, edge in enumerate(router.edges):
            result = matcher.match(edge)
            city = geometry_municipality(edge.geometry, polygons)
            if city not in document['municipalities'] or not document['municipalities'][city].get('available'):
                if result['status'] == 'no_match':
                    result['status'] = 'unavailable_or_outside_coverage'
            connection.execute('INSERT INTO edges VALUES(?,?,?,?)', (edge.u, edge.v, edge.key, json.dumps(result)))
            for status, relations in (('matched', result['matches']), ('ambiguous', result['ambiguous'])):
                for relation in relations:
                    connection.execute('INSERT INTO relationships VALUES(?,?,?,?,?,?)',
                        (edge.u, edge.v, edge.key, relation['source_id'], status, json.dumps(relation)))
                    (feature_matches if status == 'matched' else feature_ambiguous).add(relation['source_id'])
            for group in (groups[city], groups['overall']):
                group['edges'] += 1
                group[result['status']] += 1
                group['matched_length_m'] += result['matched_length_m']
                for category, coverage in result['categories'].items():
                    group['category_' + category + '_length_m'] += coverage['matched_length_m']
            for category, coverage in result['categories'].items():
                category_lengths[category] += coverage['matched_length_m']
            # Union in canonical source direction first: reversed interpolation can
            # otherwise produce near-coincident fragments a few nanometres apart.
            if result['matches']:
                line = network.transform(edge.geometry, network.TO_METRES)
                canonical = line if edge.direction == 1 else LineString(list(line.coords)[::-1])
                physical_geometry[edge.source_segment] = canonical
                for a, b in intervals_union([i for m in result['matches'] for i in m['intervals_m']]):
                    physical_intervals[edge.source_segment].append([a, b] if edge.direction == 1 else
                                                                  [line.length - b, line.length - a])
            if result['status'] in ('matched', 'ambiguous') and len(examples[city + ':' + result['status']]) < 3:
                examples[city + ':' + result['status']].append(dict(edge=[edge.u, edge.v, edge.key],
                    geometry=edge.geometry.__geo_interface__, attributes=result))
            if number % 50000 == 0:
                logger.info('Matched %d / %d directed edges', number, len(router.edges))
        cities = {}
        for city, source in document['municipalities'].items():
            ids = {f['id'] for f in features if f['municipality'] == city}
            matched = ids & feature_matches
            ambiguous = (ids & feature_ambiguous) - matched
            cities[city] = dict(source, matched_features=len(matched), ambiguous_features=len(ambiguous),
                                unmatched_features=len(ids - matched - ambiguous),
                                features_with_some_ambiguous_associations=len(ids & feature_ambiguous))
        for group in groups.values():
            group['matched_edge_percent'] = round(100 * group['matched'] / group['edges'], 3)
        physical_lines = []
        source_segment_length = 0
        for identifier, intervals in physical_intervals.items():
            line = physical_geometry[identifier]
            united = intervals_union(intervals)
            source_segment_length += interval_length(united)
            for a, b in united:
                physical_lines.append(set_precision(substring(line, max(0, a), min(line.length, b)), .01))
        report = dict(graph_sha256=identity['graph'], source_sha256=identity['sources'], municipalities=cities,
                      edge_coverage=dict(groups), category_directed_length_m=dict(category_lengths),
                      unique_geometric_matched_length_m=unary_union(physical_lines).length if physical_lines else 0,
                      source_segment_matched_length_m=source_segment_length,
                      unique_length_note='Approximate planar union on a 1 cm reporting grid; directed totals are separate.',
                      examples=dict(examples), seconds=round(perf_counter() - started, 3), cache_reused=False,
                      direction_note='Geometry associations are not confirmed directional coverage; unknown direction stays unknown.')
        if identity != cache_identity(router, sources_path, boundaries_path):
            raise ValueError('Sources changed during matching; cache not published')
        connection.executemany('INSERT INTO metadata VALUES(?,?)',
                               [('identity', json.dumps(identity)), ('coverage', json.dumps(report))])
        connection.commit()
        connection.close()
        connection = None
        temporary.replace(output)
        cycling_audit.write_json(Path(report_path), report)
        return report
    finally:
        if connection is not None:
            connection.close()
        temporary.unlink(missing_ok=True)


def validate_locations(router, *, cache_path=CACHE, sources_path=SOURCES,
                       boundaries_path=network.BOUNDARIES, output=OUTPUT / 'locations.json'):
    """Inspect actual graph/source associations near the six cached verified places.

    This is geometric validation, not a claim of surveyed or visual street verification.
    Both high-confidence and ambiguous associations are retained for manual review.
    """
    from pipeline.cycling_route import LOCATIONS

    locations = json.loads(LOCATIONS.read_text(encoding='utf-8'))['locations']
    lines = [network.transform(edge.geometry, network.TO_METRES) for edge in router.edges]
    tree = STRtree(lines)
    result = {}
    with CyclingInfrastructureAttributes(router, cache_path, sources_path, boundaries_path) as cache:
        for name, location in locations.items():
            point = Point(network.TO_METRES.transform(location['lng'], location['lat']))
            candidates = sorted(tree.query(point.buffer(750)), key=lambda index: lines[index].distance(point))
            samples, counts = defaultdict(list), Counter()
            for index in candidates:
                if lines[index].distance(point) > 750:
                    continue
                edge = router.edges[index]
                attributes = cache.get(edge.u, edge.v, edge.key)
                status = attributes['status']
                counts[status] += 1
                if status not in ('matched', 'ambiguous') or len(samples[status]) >= 2:
                    continue
                relationships = attributes['matches'] if status == 'matched' else attributes['ambiguous']
                samples[status].append(dict(edge=[edge.u, edge.v, edge.key], road_name=edge.name,
                    distance_to_landmark_m=lines[index].distance(point), edge_geometry=edge.geometry.__geo_interface__,
                    attributes=attributes, sources=[cache.feature(item['source_id']) for item in relationships]))
            result[name] = dict(location=location, radius_m=750, counts=dict(counts), samples=dict(samples))
    cycling_audit.write_json(Path(output), result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['build', 'report', 'validate'])
    parser.add_argument('--refresh', action='store_true', help='Re-fetch complete three-city municipal inventory')
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args()
    router = get_cycling_router()
    if args.command == 'build':
        acquire(refresh=args.refresh)
        result = build(router, rebuild=args.rebuild)
    elif args.command == 'validate':
        result = validate_locations(router)
        print(json.dumps({name: value['counts'] for name, value in result.items()}, indent=2))
        return
    else:
        with CyclingInfrastructureAttributes(router) as cache:
            result = cache.coverage
    print(json.dumps({key: value for key, value in result.items() if key != 'examples'}, indent=2))


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    main()
