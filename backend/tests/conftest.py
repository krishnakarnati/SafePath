"""A tiny synthetic feature store: the plan's worked example as a three-node graph.

    A ──── dark 200 m park trail, no businesses ──── B
     \\                                             /
      └── 350 m lit King St ── C ── 350 m lit King St
              (8 open shops per segment)
"""

import numpy as np
import pytest

from safepath import opening_hours as oh
from safepath.store import FeatureStore

LNG0, LAT0 = -80.52, 43.46
DLNG_200M = 200 / 80_800
DLAT_300M = 300 / 111_000
A = (LAT0, LNG0)
B = (LAT0, LNG0 + DLNG_200M)
C = (LAT0 + DLAT_300M, LNG0 + DLNG_200M / 2)
ALWAYS_OPEN = oh.to_hex(oh.parse("24/7"))


def make_store(hours: dict[int, str] | None = None, extra_pois: list[dict] | None = None,
               highway: list[str] | None = None) -> FeatureStore:
    """``hours`` overrides opening hours for shops by index (0–7 first King St block, 8–15 second).
    ``highway`` overrides the OSM class of the three segments (A–B, A–C, C–B).

    POI 16 is a hospital near C.
    """
    lng = np.array([A[1], B[1], C[1]])
    lat = np.array([A[0], B[0], C[0]])
    pois = [{"id": f"node/{k}", "kind": "business", "category": "shop:convenience",
             "name": f"Shop {k}", "lat": C[0], "lng": C[1], "opening_hours": "24/7",
             "slots": ALWAYS_OPEN} for k in range(16)]
    for k, value in (hours or {}).items():
        pois[k].update(opening_hours=value, slots=oh.to_hex(oh.parse(value)))
    # A hospital just past C: beside King St, ~300 m from the park trail. Not linked to segments.
    pois.append({"id": "node/99", "kind": "help", "category": "hospital", "name": "General Hospital",
                 "lat": C[0] + 0.0005, "lng": C[1], "opening_hours": None, "slots": None})
    pois += extra_pois or []
    links = [(1, k, 5.0) for k in range(8)] + [(2, k, 5.0) for k in range(8, 16)]
    poly = {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [
        [[LNG0 - 0.01, LAT0 - 0.01], [LNG0 + 0.01, LAT0 - 0.01], [LNG0 + 0.01, LAT0 + 0.01],
         [LNG0 - 0.01, LAT0 + 0.01], [LNG0 - 0.01, LAT0 - 0.01]]]}}
    coords = [[A[1], A[0]], [B[1], B[0]], [A[1], A[0]], [C[1], C[0]], [B[1], B[0]], [C[1], C[0]]]
    s = FeatureStore(
        meta={"built_at": "test", "counts": {"segments": 3, "nodes": 3, "pois": 17, "lamps": 2}},
        study_area=poly, bounds={"west": LNG0 - 0.01, "south": LAT0 - 0.01, "east": LNG0 + 0.01, "north": LAT0 + 0.01},
        node_osm_id=np.array([1, 2, 3]), node_lng=lng, node_lat=lat,
        seg_u=np.array([0, 0, 1]), seg_v=np.array([1, 2, 2]),
        length=np.array([200.0, 350.0, 350.0]), name=["Park trail", "King Street", "King Street"],
        highway=highway or ["path", "footway", "footway"],
        lit_fraction=np.array([0.1, 1.0, 1.0]), help_dist=np.zeros(3),
        coord_offsets=np.array([0, 2, 4, 6]), coords=np.array(coords),
        pois=pois, links=np.array(links, dtype=float),
        lamp_lnglat=np.array([[C[1], C[0]], [B[1], B[0]]]), lamp_source=["kitchener", "osm"],
    )
    s.help_dist = s._help_dist()  # what the build computes: midpoint → nearest police/hospital
    return s


@pytest.fixture
def store():
    return make_store()


@pytest.fixture(autouse=True)
def no_background_cycling_load(monkeypatch):
    """API fixtures use synthetic stores; real cycling initialization is tested explicitly."""
    monkeypatch.setenv("SAFEPATH_CYCLING_PREWARM", "false")
