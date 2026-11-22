"""Prepare cached temporal attribution or validate real KWC trips, entirely locally."""
from __future__ import annotations

import argparse
from datetime import datetime
from statistics import median
from time import perf_counter

import numpy as np
import orjson

from pipeline.cycling_route import LOCATIONS, TRIPS
from safepath.config import PROCESSED_DIR, TZ
from safepath.cycling_comfort import get_cycling_comfort_router
from safepath.cycling_comfort_model import CyclingPreferences
from safepath.store import load_from_file


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--validate-kwc', action='store_true')
    args = parser.parse_args()
    tick = perf_counter()
    store = load_from_file()
    engine = get_cycling_comfort_router(store=store)
    attribution = engine.temporal
    print(f'Temporal cache ready in {perf_counter() - tick:.2f}s; '
          f'{int(attribution.light_known.sum())} edges have lighting evidence; '
          f'{len(set(attribution.pois))} businesses associated.', flush=True)
    if not args.validate_kwc:
        return
    locations = orjson.loads(LOCATIONS.read_bytes())['locations']
    results = []
    defaults = CyclingPreferences()
    cases = [(name, hour, {}) for name, hour in [('day', 12), ('evening', 16), ('dark', 19), ('late', 23)]]
    cases += [('lighting_off', 19, {'lighting': 0}), ('lighting_high', 19, {'lighting': 100}),
              ('business_off', 19, {'businesses': 0}), ('business_high', 19, {'businesses': 100})]
    for name, origin, destination in TRIPS:
        for case, hour, changes in cases:
            departure = datetime(2026, 11, 22, hour, tzinfo=TZ)
            tick = perf_counter()
            response = engine.alternatives(locations[origin], locations[destination],
                defaults.model_copy(update=changes), departure_time=departure)
            elapsed = (perf_counter() - tick) * 1000
            assert all(r['detour_limit_respected'] for r in response['routes'])
            assert all(np.isfinite(s['score']) and 0 <= s['score'] <= 1 for r in response['routes'] for s in r['segments'])
            results.append(dict(trip=name, case=case, warm_ms=elapsed, response=response))
            print(f'{name} / {case}: {elapsed:.0f}ms', flush=True)
    output = PROCESSED_DIR / 'cycling_time_validation.json'
    output.write_bytes(orjson.dumps(dict(results=results, warm_median_ms=median(r['warm_ms'] for r in results)),
                                   option=orjson.OPT_INDENT_2))
    print(f'Validated {len(results)} trips; warm median {median(r["warm_ms"] for r in results):.0f}ms. {output}', flush=True)


if __name__ == '__main__':
    main()
