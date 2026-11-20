"""Offline KWC road enrichment. Does not change the routing graph or its costs."""
from __future__ import annotations

import argparse
import json
import math
import re
import sqlite3
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import perf_counter

import orjson
from shapely import STRtree
from shapely.geometry import shape

from pipeline import cycling_network as network
from pipeline.cycling_audit import write_json
from pipeline.cycling_traffic import deduplicate
from safepath.cycling_attributes import (
    CACHE,
    OBSERVATIONS,
    OUTPUT,
    CyclingRoadAttributes,
    cache_identity,
    road_class,
    speed_limit,
)
from safepath.cycling_router import get_cycling_router

REPORT = OUTPUT / 'coverage.json'
ROAD_CLASSES = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified',
                'residential', 'living_street', 'service', 'road'}
ABBREVIATIONS = dict(st='street', rd='road', ave='avenue', av='avenue', blvd='boulevard', dr='drive',
                     cres='crescent', crt='court', ct='court', pl='place', ln='lane', hwy='highway',
                     n='north', s='south', e='east', w='west', pkwy='parkway')


def names(raw):
    values = raw if isinstance(raw, list) else [raw]
    result = set()
    for value in values:
        if not isinstance(value, str):
            continue
        value = unicodedata.normalize('NFKD', value).encode('ascii', 'ignore').decode().lower()
        tokens = re.findall(r'[a-z0-9]+', value)
        if tokens:
            result.add(' '.join(ABBREVIATIONS.get(token, token) for token in tokens))
    return result


def class_compatible(category, source_class):
    source = str(source_class or '').lower()
    if not source:
        return True  # Missing classification is disclosed; name/geometry still required.
    if category in ('residential', 'living_street') and any(word in source for word in ('arterial', 'highway', 'expressway', 'freeway')):
        return False
    if category in ('primary', 'trunk', 'motorway') and source in ('local', 'local street', 'cul-de-sac', 'alleyway / lane'):
        return False
    return True


def elevated(tags):
    return any(str(tags.get(field, '')).lower() not in ('', 'no', 'false', '0', 'none')
               for field in ('bridge', 'tunnel', 'layer'))


class TrafficMatcher:
    """Conservative name + local heading + >=85% overlap in an 8 m corridor.

    Unknown grade separation, divided roads, competing same-source segments and
    unknown direction semantics never produce a confident traffic assignment.
    """

    def __init__(self, observations, edges=()):
        self.observations = observations
        self.lines = [network.transform(shape(o['geometry']), network.TO_METRES) for o in observations]
        self.tree = STRtree(self.lines)
        self.names = [names(o['road_name']) for o in observations]
        unique = {edge.source_segment: edge for edge in edges
                  if road_class(edge.osm_tags.get('highway', edge.highway))['category'] in ROAD_CLASSES
                  and not elevated(edge.osm_tags)}
        self.graph_roads = list(unique.values())
        self.graph_names = [names(edge.name) for edge in self.graph_roads]
        self.graph_lines = [network.transform(edge.geometry, network.TO_METRES) for edge in self.graph_roads]
        self.graph_tree = STRtree(self.graph_lines)

    def parallel_competitor(self, edge, geometry, source_line, edge_names):
        midpoint = geometry.interpolate(.5, normalized=True)
        a, b = geometry.interpolate(.25, normalized=True), geometry.interpolate(.75, normalized=True)
        dx, dy = b.x - a.x, b.y - a.y
        for index in self.graph_tree.query(geometry.buffer(10)):
            other, line = self.graph_roads[index], self.graph_lines[index]
            if other.osm_way == edge.osm_way or not self.graph_names[index] & edge_names:
                continue
            if line.distance(midpoint) > 8 or line.distance(source_line) > geometry.distance(source_line) + 1:
                continue
            c, d = line.interpolate(.25, normalized=True), line.interpolate(.75, normalized=True)
            ex, ey = d.x - c.x, d.y - c.y
            norm = math.hypot(dx, dy) * math.hypot(ex, ey)
            if norm and abs((dx * ex + dy * ey) / norm) >= math.cos(math.radians(20)):
                if geometry.intersection(line.buffer(8)).length / geometry.length >= .7:
                    return True
        return False

    def match(self, edge):
        edge_names = names(edge.name)
        category = road_class(edge.osm_tags.get('highway', edge.highway))['category']
        empty = dict(status='unmatched', confidence=None, reason='no_name_and_geometry_match',
                     source_ids=[], rejected=[], candidates=0, observation=None)
        if category not in ROAD_CLASSES:
            return dict(empty, status='rejected', reason='separate_trail_or_non_motor_road')
        if not edge_names:
            return dict(empty, reason='missing_osm_road_name')
        if elevated(edge.osm_tags):
            return dict(empty, status='rejected', reason='unverified_bridge_tunnel_or_level')
        geometry = network.transform(edge.geometry, network.TO_METRES)
        if geometry.length < 3:
            return dict(empty, status='rejected', reason='short_intersection_geometry')
        matches, rejected = defaultdict(list), []
        for index in self.tree.query(geometry.buffer(12)):
            o, line = self.observations[index], self.lines[index]
            if not (edge_names & self.names[index]) or not o['active']:
                continue
            if not class_compatible(category, o.get('road_class_raw')):
                rejected.append(dict(id=o['id'], reason='classification_conflict'))
                continue
            if o.get('divided'):
                rejected.append(dict(id=o['id'], reason='divided_road_total_not_allocated'))
                continue
            if line.geom_type == 'MultiLineString':
                line = min(line.geoms, key=geometry.distance)
            if not line.length:
                continue
            middle = geometry.interpolate(.5, normalized=True)
            position = line.project(middle)
            a, b = line.interpolate(max(0, position - 5)), line.interpolate(min(line.length, position + 5))
            c, d = geometry.interpolate(.25, normalized=True), geometry.interpolate(.75, normalized=True)
            dx, dy, ex, ey = b.x - a.x, b.y - a.y, d.x - c.x, d.y - c.y
            norm = math.hypot(dx, dy) * math.hypot(ex, ey)
            cosine = (dx * ex + dy * ey) / norm if norm else 0
            overlap = geometry.intersection(line.buffer(8)).length / geometry.length
            if abs(cosine) < math.cos(math.radians(20)) or overlap < .85:
                rejected.append(dict(id=o['id'], reason='alignment_or_overlap'))
                continue
            # Do not propagate an intersection count around the corner or across
            # a source segment's end merely because its buffer reaches this edge.
            if position < 3 or line.length - position < 3:
                rejected.append(dict(id=o['id'], reason='intersection_or_source_endpoint'))
                continue
            if self.parallel_competitor(edge, geometry, line, edge_names):
                rejected.append(dict(id=o['id'], reason='parallel_osm_road_competitor'))
                continue
            semantics = o['directional_coverage']
            if semantics == 'forward' and cosine < 0 or semantics == 'reverse' and cosine > 0:
                rejected.append(dict(id=o['id'], reason='opposite_observed_direction'))
                continue
            # A bidirectional centreline total must not be silently allocated to
            # one-way motor carriageways, even if bicycle contraflow is permitted.
            oneway = str(edge.osm_tags.get('oneway', '')).lower() in ('yes', 'true', '1', '-1')
            if semantics == 'bidirectional_road_total' and oneway:
                rejected.append(dict(id=o['id'], reason='possible_divided_carriageway'))
                continue
            matches[o['source_key']].append((geometry.distance(line), o))
        if any(len(group) > 1 for group in matches.values()):
            return dict(empty, status='ambiguous', reason='competing_source_segments',
                        source_ids=sorted(o['id'] for group in matches.values() for _, o in group),
                        rejected=rejected[:8], candidates=sum(map(len, matches.values())))
        selected = [group[0][1] for group in matches.values()]
        applicable = [o for o in selected if o['verified_aadt'] and o['directional_coverage'] != 'unknown']
        applicable.sort(key=lambda o: (-(o['observation_year'] or 0), o['id']))
        observation = applicable[0] if applicable else None
        if observation:
            peers = [o for o in applicable if o['observation_year'] == observation['observation_year']]
            if len({o['value'] for o in peers}) > 1:
                return dict(empty, status='ambiguous', reason='conflicting_same_year_counts',
                            source_ids=sorted(o['id'] for o in selected), rejected=rejected[:8], candidates=len(selected))
        ambiguous = any(value['reason'] == 'parallel_osm_road_competitor' for value in rejected)
        return dict(empty, status='matched' if selected else 'ambiguous' if ambiguous else 'rejected' if rejected else 'unmatched',
                    confidence='conservative_geometric' if selected else None,
                    reason='reported_aadt' if observation else 'no_eligible_aadt' if selected else empty['reason'],
                    source_ids=sorted(o['id'] for o in selected), rejected=rejected[:8],
                    candidates=len(selected), observation=observation)


def enriched(edge, match):
    observation = match['observation']
    classification = road_class(edge.osm_tags.get('highway', edge.highway))
    speed = speed_limit(edge.osm_tags.get('maxspeed'), edge.osm_tags.get('maxspeed:conditional'))
    return dict(u=edge.u, v=edge.v, key=edge.key, cycling_edge_id=edge.identifier,
                source_segment_id=edge.source_segment, road_classification=classification, speed_limit=speed,
                aadt=observation['value'] if observation else None,
                aadt_year=observation['observation_year'] if observation else None,
                aadt_source=observation['source_organization'] if observation else None,
                aadt_source_id=observation['id'] if observation else None,
                aadt_scope=observation['directional_coverage'] if observation else None,
                aadt_type_verified=observation['verified_aadt'] if observation else False,
                aadt_measurement_verified=bool(observation and observation['measurement_status'] == 'observed'),
                aadt_measurement_status=observation['measurement_status'] if observation else 'missing',
                traffic_match={key: value for key, value in match.items() if key != 'observation'},
                availability=dict(road_class=classification['category'] is not None, speed=speed['kmh'] is not None,
                                  reported_aadt=observation is not None,
                                  measured_aadt=bool(observation and observation['measurement_status'] == 'observed')))


def city_polygons(document):
    return {feature['properties']['municipality']: shape(feature['geometry']) for feature in document['features']}


def geometry_municipality(geometry, polygons, outside='outside_city_buffer'):
    midpoint = geometry.interpolate(.5, normalized=True)
    hits = sorted(city for city, polygon in polygons.items() if polygon.covers(midpoint))
    return hits[0] if len(hits) == 1 else 'boundary' if hits else outside


def municipality(edge, polygons):
    return geometry_municipality(edge.geometry, polygons)


def build(router, *, observations_path=OBSERVATIONS, boundaries_path=network.BOUNDARIES,
          output=CACHE, report_path=REPORT, rebuild=False):
    started = perf_counter()
    identity = cache_identity(router, observations_path)
    boundaries = json.loads(Path(boundaries_path).read_text(encoding='utf-8'))
    if network.boundary_hash(boundaries) != router.validation['provenance']['boundary_hash']:
        raise ValueError('Coverage boundaries do not match the cycling graph')
    if not rebuild:
        try:
            with CyclingRoadAttributes(router, output, observations_path) as cache:
                report = dict(cache.coverage, cache_reused=True)
                write_json(report_path, report)
                return report
        except ValueError:
            pass
    document = json.loads(Path(observations_path).read_text(encoding='utf-8'))
    observations = deduplicate(document['observations'])
    matcher = TrafficMatcher(observations, router.edges)
    polygons = city_polygons(boundaries)
    acquired = defaultdict(Counter)
    for observation in observations:
        city = geometry_municipality(shape(observation['geometry']), polygons, 'outside_cities')
        acquired[city]['normalized_source_records'] += 1
        acquired[city]['numeric_count_observations'] += observation['value'] is not None
        acquired[city]['aadt_type_verified'] += observation['verified_aadt']
        acquired[city]['measurement_method_verified'] += observation['measurement_status'] == 'observed'
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    groups, used, geometric = defaultdict(Counter), set(), set()
    with NamedTemporaryFile(dir=output.parent, delete=False) as stream:
        temporary = Path(stream.name)
    connection = None
    try:
        connection = sqlite3.connect(temporary)
        connection.executescript('''
            CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE edges (u INTEGER, v INTEGER, edge_key INTEGER, attributes TEXT NOT NULL,
                                PRIMARY KEY (u, v, edge_key)) WITHOUT ROWID;
            CREATE TABLE observations (id TEXT PRIMARY KEY, observation TEXT NOT NULL);
        ''')
        connection.executemany('INSERT INTO observations VALUES (?, ?)',
                               ((o['id'], orjson.dumps(o).decode()) for o in observations))
        for edge in router.edges:
            match = matcher.match(edge)
            attributes = enriched(edge, match)
            city = municipality(edge, polygons)
            attributes['municipality'] = city
            for group in ('kwc_overall', city):
                counts = groups[group]
                counts['total_edges'] += 1
                for name, available in attributes['availability'].items():
                    counts[name] += bool(available)
                counts['missing_measured_aadt'] += not attributes['availability']['measured_aadt']
                counts['missing_reported_aadt'] += not attributes['availability']['reported_aadt']
                counts['traffic_' + match['status']] += 1
                counts['reason:' + match['reason']] += 1
            geometric.update(match['source_ids'])
            if attributes['aadt_source_id']:
                used.add(attributes['aadt_source_id'])
            connection.execute('INSERT INTO edges VALUES (?, ?, ?, ?)',
                               (edge.u, edge.v, edge.key, orjson.dumps(attributes).decode()))
        coverage = {}
        for city in ('waterloo', 'kitchener', 'cambridge', 'kwc_overall', 'outside_city_buffer', 'boundary'):
            counts = groups[city]
            total = counts['total_edges']
            fields = ('road_class', 'speed', 'reported_aadt', 'measured_aadt', 'missing_measured_aadt',
                      'missing_reported_aadt', 'traffic_matched', 'traffic_unmatched', 'traffic_ambiguous', 'traffic_rejected')
            coverage[city] = dict(total_edges=total, **{key: dict(count=counts[key],
                                  percent=round(100 * counts[key] / total, 3) if total else 0) for key in fields},
                                  match_reasons={key[7:]: value for key, value in counts.items() if key.startswith('reason:')})
        report = dict(schema_version=1, graph_content_sha256=router.validation['graph_content_sha256'],
                      graph_edges=len(router.edges), sources=document['sources'], coverage=coverage,
                      observation_records=len(observations),
                      acquired_observations_by_geography={city: dict(counts) for city, counts in acquired.items()},
                      valid_count_observations=sum(o['value'] is not None for o in observations),
                      geometrically_matched_observations=len(geometric), matched_aadt_observations=len(used),
                      matching_seconds=perf_counter() - started, cache_reused=False,
                      geography='Actual municipal polygons, geometry midpoint; buffer/boundary groups reported separately',
                      measurement_caveat='Official AADT field values are reported AADT; collection method may be unknown. '
                                         'Measured coverage requires an explicitly verified observed-count method.')
        if cache_identity(router, observations_path) != identity:
            raise ValueError('Traffic sources or matching code changed while building; retry')
        connection.executemany('INSERT INTO metadata VALUES (?, ?)',
                               [('identity', json.dumps(identity)),
                                ('coverage', json.dumps(report))])
        connection.commit()
        if connection.execute('SELECT count(*) FROM edges').fetchone()[0] != len(router.edges):
            raise ValueError('Enrichment did not cover the full graph')
        connection.close()
        connection = None
        temporary.replace(output)
        write_json(report_path, report)
        return report
    finally:
        if connection is not None:
            connection.close()
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['build', 'report'])
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args()
    if args.command == 'build':
        result = build(get_cycling_router(), rebuild=args.rebuild)
    else:
        with CyclingRoadAttributes(get_cycling_router()) as cache:
            result = cache.coverage
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
