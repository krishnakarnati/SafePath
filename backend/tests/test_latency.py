"""Route requests must return in under 1 second across the study area (success criterion)."""

import time
from datetime import datetime

import numpy as np
import pytest

from safepath import router
from safepath.config import FEATURE_ARRAYS_PATH, TZ

pytestmark = [
    pytest.mark.latency,
    pytest.mark.skipif(not FEATURE_ARRAYS_PATH.exists(), reason="run the pipeline first"),
]


def test_route_latency_across_study_area():
    from safepath.store import load_from_file

    store = load_from_file()
    rng = np.random.default_rng(7)
    nodes = store.routable_nodes
    when = datetime(2026, 11, 13, 23, 0, tzinfo=TZ)
    timings = []
    for _ in range(60):
        a, b = rng.choice(nodes, 2, replace=False)
        t0 = time.perf_counter()
        router.plan(store, (store.node_lat[a], store.node_lng[a]),
                    (store.node_lat[b], store.node_lng[b]), when, {})
        timings.append(time.perf_counter() - t0)
    p95 = float(np.percentile(timings, 95))
    print(f"\nroute latency over {len(timings)} random trips: median {np.median(timings) * 1000:.0f} ms, "
          f"p95 {p95 * 1000:.0f} ms, max {max(timings) * 1000:.0f} ms")
    assert p95 < 1.0


def test_maximum_stop_journey_latency():
    from safepath.store import load_from_file

    store = load_from_file()
    rng = np.random.default_rng(17)
    timings = []
    for _ in range(8):
        nodes = rng.choice(store.routable_nodes, 7, replace=False)
        points = [(store.node_lat[n], store.node_lng[n]) for n in nodes]
        t0 = time.perf_counter()
        result = router.plan(store, points[0], points[-1], datetime(2026, 11, 13, 23, tzinfo=TZ), {}, points[1:-1])
        timings.append(time.perf_counter() - t0)
        assert all(len(route["legs"]) == 6 for route in result["routes"])
    # Six legs may take longer than the single-trip target, but must stay bounded.
    p95 = float(np.percentile(timings, 95))
    print(f"\nmaximum-stop journey p95: {p95 * 1000:.0f} ms")
    assert p95 < 6.0
