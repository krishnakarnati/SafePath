"""Local cycling comfort invocation and six-trip KWC validation; no public API."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from statistics import median
from time import perf_counter

from pipeline.cycling_audit import write_json
from pipeline.cycling_route import LOCATIONS, TRIPS
from safepath.config import PROCESSED_DIR
from safepath.cycling_comfort import calculate_cycling_alternatives, get_cycling_comfort_router
from safepath.cycling_comfort_model import CyclingPreferences

OUTPUT = PROCESSED_DIR / 'cycling_comfort'


def validate_kwc(engine, *, output=OUTPUT / 'validation.json', repetitions=3):
    locations = json.loads(LOCATIONS.read_text(encoding='utf-8'))['locations']
    router = engine.router
    lng, lat = router.lnglat[router.node_index[1976894076]]
    locations['uw_fragment'] = dict(lat=float(lat), lng=float(lng))
    trips = [*TRIPS, ('uw_fragment_regression', 'uw_fragment', 'uptown')]
    results = []
    for name, start, end in trips:
        before = router.route(locations[start], locations[end])
        response = calculate_cycling_alternatives(locations[start], locations[end], engine=engine)
        times = []
        for _ in range(repetitions):
            tick = perf_counter()
            repeated = calculate_cycling_alternatives(locations[start], locations[end], engine=engine)
            times.append((perf_counter() - tick) * 1000)
            if repeated['routes'] != response['routes']:
                raise ValueError('Cycling alternatives are not deterministic')
        if router.route(locations[start], locations[end]) != before:
            raise ValueError('Comfort routing changed distance-only routing')
        for route in response['routes']:
            if not route['detour_limit_respected']:
                raise ValueError('Cycling detour exceeds explicit cap')
            if abs(route['network_distance_m'] - sum(e['length_m'] for e in route['edges'])) > 1e-6:
                raise ValueError('Route lost exact edge distances')
            for edge in route['edges']:
                original = router.edges[engine.index[edge['u'], edge['v'], edge['key']]]
                if edge['cycling_edge_id'] != original.identifier or edge['length_m'] != original.length:
                    raise ValueError('Route lost exact directed/parallel edge identity')
        results.append(dict(name=name, success=True, response=response,
                            warm_median_ms=median(times), warm_samples_ms=times))
    report = dict(graph_sha256=router.validation['graph_content_sha256'], results=results,
                  original_distance_routes_unchanged=True,
                  warm_median_ms=median(item['warm_median_ms'] for item in results))
    write_json(Path(output), report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--validate-kwc', action='store_true')
    parser.add_argument('--origin', nargs=2, type=float, metavar=('LAT', 'LNG'))
    parser.add_argument('--destination', nargs=2, type=float, metavar=('LAT', 'LNG'))
    parser.add_argument('--preferences', type=Path, help='JSON file with the five 0–100 cycling preferences')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--repetitions', type=int, default=3)
    args = parser.parse_args()
    if args.repetitions < 1:
        parser.error('--repetitions must be positive')
    preferences = CyclingPreferences.model_validate(json.loads(args.preferences.read_text()) if args.preferences else {})
    if not args.validate_kwc and not (args.origin and args.destination):
        parser.error('Provide --validate-kwc or both --origin and --destination')
    started = perf_counter()
    engine = get_cycling_comfort_router()
    cold_seconds = perf_counter() - started
    if args.validate_kwc:
        if args.preferences:
            parser.error('The reproducible KWC validation uses default preferences; use coordinates to test custom preferences')
        result = validate_kwc(engine, output=args.output or OUTPUT / 'validation.json', repetitions=args.repetitions)
        result['cold_graph_and_component_loading_s'] = cold_seconds
        write_json(args.output or OUTPUT / 'validation.json', result)
        summary = dict(cold_loading_s=cold_seconds, warm_median_ms=result['warm_median_ms'],
            results=[dict(name=r['name'], warm_ms=r['warm_median_ms'],
                          routes=[{key: route[key] for key in ('kind', 'network_distance_m', 'duration_s', 'comfort_score',
                                  'infrastructure_share', 'extra_duration_s', 'same_as', 'detour_limit_respected', 'reason')}
                                  for route in r['response']['routes']]) for r in result['results']])
    else:
        summary = calculate_cycling_alternatives(args.origin, args.destination, preferences, engine=engine)
        if args.output:
            write_json(args.output, summary)
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main()
