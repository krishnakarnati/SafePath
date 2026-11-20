"""Backend-only route CLI and explicit, reproducible KWC validation runs."""
from __future__ import annotations

import argparse
import json
import math
import platform
import sys
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter

from shapely.geometry import shape

from pipeline import cycling_network as network
from safepath.cycling_router import CyclingError, CyclingRouter, calculate_cycling_route, get_cycling_router

LOCATIONS = network.OUTPUT / 'routing_locations.json'
VALIDATION = network.OUTPUT / 'routing_validation.json'
QUERIES = {
    'uw': 'University of Waterloo, Waterloo, Ontario, Canada',
    'uptown': 'Waterloo Public Square, Waterloo, Ontario, Canada',
    'kitchener': 'Kitchener City Hall, Kitchener, Ontario, Canada',
    'victoria': 'Victoria Park, Kitchener, Ontario, Canada',
    'galt': 'Cambridge City Hall, Cambridge, Ontario, Canada',
    'preston': 'Preston Library, Cambridge, Ontario, Canada',
}
TRIPS = [('within_waterloo', 'uw', 'uptown'), ('within_kitchener', 'kitchener', 'victoria'),
         ('within_cambridge', 'galt', 'preston'), ('waterloo_kitchener', 'uptown', 'kitchener'),
         ('kitchener_cambridge', 'kitchener', 'galt')]


def verify_locations(path=LOCATIONS):
    """Explicit network operation, never called by routing or unit tests.

    Cache actual Nominatim results/IDs and source queries. No invented fallback points.
    Review the saved place types/display names before presenting a live demo.
    """
    import osmnx as ox

    old = (ox.settings.cache_folder, ox.settings.http_user_agent)
    locations = {}
    try:
        ox.settings.cache_folder = network.RAW / 'geocoding_cache'
        ox.settings.http_user_agent = 'SafePath/0.1 (University of Waterloo Futures Lab research project)'
        for key, query in QUERIES.items():
            record = ox.geocode_to_gdf(query, which_result=1).iloc[0]
            if 'Ontario' not in record.display_name or 'Canada' not in record.display_name:
                raise ValueError(f'Unexpected location result for {query}: {record.display_name}')
            if key == 'uw' and record['type'] != 'university':
                raise ValueError('University query did not identify the actual university')
            locations[key] = dict(query=query, lat=float(record['lat']), lng=float(record['lon']),
                                  osm_type=record.osm_type, osm_id=int(record.osm_id),
                                  place_type=record['type'], display_name=record.display_name)
    finally:
        ox.settings.cache_folder, ox.settings.http_user_agent = old
    result = dict(verified_at=datetime.now(UTC).isoformat(), source='OpenStreetMap Nominatim', locations=locations)
    network.write_json(path, result)
    return result


def memory_usage():
    """OS-reported peak process memory, without a new runtime dependency."""
    if sys.platform == 'win32':
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD),
                        *[(field, ctypes.c_size_t) for field in (
                            'PeakWorkingSetSize', 'WorkingSetSize', 'QuotaPeakPagedPoolUsage',
                            'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage', 'QuotaNonPagedPoolUsage',
                            'PagefileUsage', 'PeakPagefileUsage')]]

        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        kernel = ctypes.WinDLL('kernel32')
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        function = ctypes.WinDLL('psapi').GetProcessMemoryInfo
        function.argtypes = (wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD)
        function.restype = wintypes.BOOL
        if function(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return dict(peak_resident_mib=counters.PeakWorkingSetSize / 2**20, resident_mib=counters.WorkingSetSize / 2**20)
        return dict(unavailable=True)
    try:
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return dict(peak_resident_mib=peak / (2**20 if sys.platform == 'darwin' else 1024))
    except ImportError:
        return dict(unavailable=True)


def validate_kwc(router, locations_path=LOCATIONS, output=VALIDATION, *, cache_reused=None):
    document = json.loads(Path(locations_path).read_text(encoding='utf-8'))
    trips = list(TRIPS)
    # A verified source node from the Step 3A gap investigation. Its coordinates
    # come from this graph, not a guessed position or a hardcoded route outcome.
    fragment_node = 1976894076
    if fragment_node in router.node_index:
        lng, lat = router.lnglat[router.node_index[fragment_node]]
        document['locations']['uw_fragment'] = dict(lat=float(lat), lng=float(lng), osm_id=fragment_node,
            osm_type='node', source='Current cached graph; Step 3A UW access-gap regression')
        trips.append(('uw_fragment_regression', 'uw_fragment', 'uptown'))
    results = []
    for name, start, end in trips:
        origin, destination = document['locations'][start], document['locations'][end]
        started = perf_counter()
        try:
            route = calculate_cycling_route({k: origin[k] for k in ('lat', 'lng')},
                                            {k: destination[k] for k in ('lat', 'lng')}, router=router)
            initial_ms = (perf_counter() - started) * 1000
            verify_route(router, route)
            timings = []
            for _ in range(5):
                tick = perf_counter()
                repeated = calculate_cycling_route(origin=(origin['lat'], origin['lng']),
                                                   destination=(destination['lat'], destination['lng']), router=router)
                timings.append((perf_counter() - tick) * 1000)
                if repeated != route:
                    raise ValueError('Repeated route calculation was not deterministic')
            path = Path(output).parent / f'route_{name}.geojson'
            network.write_json(path, dict(type='Feature', properties=dict(
                trip=name, network_distance_m=route['network_distance_m'], connector_distance_m=route['connector_distance_m']),
                geometry=route['geometry']))
            results.append(dict(name=name, success=True, network_distance_m=route['network_distance_m'],
                                total_distance_m=route['distance_m'], connector_distance_m=route['connector_distance_m'],
                                edge_count=route['edge_count'], origin_snap_m=route['snapped_origin']['distance_m'],
                                destination_snap_m=route['snapped_destination']['distance_m'],
                                snapping_fallback_used=route['snapping_fallback_used'],
                                endpoint_access_used=route['endpoint_access_used'],
                                snapped_origin=route['snapped_origin'], snapped_destination=route['snapped_destination'],
                                initial_route_ms=initial_ms, repeated_route_ms=timings,
                                permissions_checked=True, geometry_continuous=True, deterministic=True,
                                highway_distance_m=route['highway_distance_m'], geojson_path=str(path)))
        except CyclingError as exc:
            results.append(dict(name=name, success=False, error_code=exc.code, message=str(exc),
                                details=exc.details,
                                computation_ms=(perf_counter() - started) * 1000))
    report = dict(validated_at=datetime.now(UTC).isoformat(), location_verification=document,
                  graph_content_sha256=router.validation['graph_content_sha256'],
                  graph_statistics=router.statistics, memory=memory_usage(), python_version=platform.python_version(),
                  cache_reused=cache_reused, results=results)
    network.write_json(output, report)
    return report


def verify_route(router, route):
    """Independently check exported distances, selected arcs and continuity."""
    coords = []
    for edge in route['edges']:
        u, v = router.node_index[edge['u']], router.node_index[edge['v']]
        lookup = router.endpoint_best if edge['access_scope'] == 'endpoint' else router.edge_for_pair
        selected = router.edges[lookup[u, v]]
        if (edge['key'], edge['cycling_edge_id']) != (selected.key, selected.identifier):
            raise ValueError('Route lost its exact directed edge identity')
        points = edge['geometry']['coordinates']
        if coords and coords[-1] != points[0]:
            raise ValueError('Exported route has a geometry gap')
        coords.extend(points if not coords else points[1:])
        if not math.isclose(network.line_length(shape(edge['geometry'])), edge['length_m'], abs_tol=1e-5):
            raise ValueError('Exported edge distance disagrees with its geometry')
    if coords and coords != route['geometry']['coordinates']:
        raise ValueError('Exported route geometry disagrees with selected edges')
    if not math.isclose(sum(edge['length_m'] for edge in route['edges']), route['network_distance_m'], abs_tol=1e-5):
        raise ValueError('Exported network distance disagrees with selected edges')
    for endpoint in ('origin', 'destination'):
        requested, snapped = route[endpoint], route['snapped_' + endpoint]
        distance = network.GEOD.inv(requested['lng'], requested['lat'], snapped['lng'], snapped['lat'])[2]
        if not math.isclose(distance, snapped['distance_m'], abs_tol=1e-5):
            raise ValueError('Snap distance disagrees with the actual coordinates')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', type=float, nargs=2, metavar=('LAT', 'LNG'))
    parser.add_argument('--destination', type=float, nargs=2, metavar=('LAT', 'LNG'))
    parser.add_argument('--max-snap-m', type=float, default=150)
    parser.add_argument('--verify-locations', action='store_true', help='explicitly geocode and cache real KWC test places')
    parser.add_argument('--validate-kwc', action='store_true', help='run real trips using locally cached verified locations')
    parser.add_argument('--full-audit', action='store_true', help='explicitly re-audit GraphML and refresh the local runtime cache')
    parser.add_argument('--output', type=Path, help='write a single route response or validation report')
    args = parser.parse_args()
    if args.verify_locations:
        print(json.dumps(verify_locations(), indent=2))
        return
    if args.validate_kwc:
        if not LOCATIONS.exists():
            parser.error('Verify real locations first: python -m pipeline.cycling_route --verify-locations')
        router = CyclingRouter.from_cache(full_audit=True) if args.full_audit else get_cycling_router()
        reused = None if args.full_audit else get_cycling_router() is router
        result = validate_kwc(router, output=args.output or VALIDATION, cache_reused=reused)
    elif args.origin and args.destination:
        options = dict(router=CyclingRouter.from_cache(full_audit=True)) if args.full_audit else {}
        result = calculate_cycling_route(args.origin, args.destination, max_snap_m=args.max_snap_m, **options)
        if args.output:
            network.write_json(args.output, result)
    else:
        parser.error('Supply --origin LAT LNG --destination LAT LNG, or --validate-kwc')
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == '__main__':
    try:
        main()
    except CyclingError as exc:
        print(json.dumps(dict(error=exc.code, message=str(exc), details=exc.details)), file=sys.stderr)
        raise SystemExit(1) from None
