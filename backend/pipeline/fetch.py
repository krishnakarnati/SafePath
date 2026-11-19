"""Download raw data for the study area into data/raw/.

    uv run python -m pipeline.fetch            # everything
    uv run python -m pipeline.fetch network pois

Sources: OSM walk network (OSMnx), OSM POIs, street lamps and named roads (Overpass API), City
of Kitchener streetlight poles (ArcGIS FeatureServer), and the Kitchener city boundary
(OSM/Nominatim).

Note: Kitchener's published streetlight layer (Hydro_Poles) is dense downtown but sparse on
residential streets, where lights hang on utility poles it doesn't include. The build step
therefore treats every lamp source as positive evidence only, never "no lamp = dark".
"""

from __future__ import annotations

import json
import sys
import time

import osmnx as ox
import requests
from shapely.geometry import mapping, shape

from pipeline.arcgis import fetch_json
from safepath.config import RAW_DIR, STUDY_AREA_PATH, UTM_EPSG

USER_AGENT = "SafePath/0.1 (University of Waterloo Futures Lab research project)"
OVERPASS_URLS = [
    "https://overpass-api.de/api",
    "https://maps.mail.ru/osm/tools/overpass/api",
    "https://overpass.kumi.systems/api",
]
KITCHENER_ARCGIS = "https://services1.arcgis.com/qAo1OsXi67t7XgmS/arcgis/rest/services"
# Hydro_Poles: every record has POLE_USE = STREETLIGHTING. Traffic_Poles adds light poles that
# carry signs (MOUNTING_TYPE below); duplicates are merged in the build step.
KITCHENER_LAYERS = {
    "Hydro_Poles": "1=1",
    "Traffic_Poles": "MOUNTING_TYPE IN ('LIGHT POLE','STREET LIGHT (CONCRETE)','DECORATIVE')",
}
NETWORK_BUFFER_M = 250
HELP_SEARCH_BUFFER_DEG = 0.02

ox.settings.useful_tags_way = list(dict.fromkeys(
    [*ox.settings.useful_tags_way, "lit", "sidewalk", "footway", "surface", "foot", "covered"]
))
ox.settings.requests_timeout = 300
ox.settings.http_user_agent = USER_AGENT


def study_area():
    return shape(json.loads(STUDY_AREA_PATH.read_text())["geometry"])


def buffered(poly, metres):
    import geopandas as gpd

    g = gpd.GeoSeries([poly], crs=4326).to_crs(UTM_EPSG).buffer(metres).to_crs(4326)
    return g.iloc[0]


def _with_overpass_fallback(fn):
    last = None
    for attempt in range(6):
        url = OVERPASS_URLS[attempt % len(OVERPASS_URLS)]
        try:
            return fn(url)
        except Exception as exc:  # noqa: BLE001 — public Overpass servers fail in many ways
            last = exc
            wait = 5 * 2 ** (attempt // len(OVERPASS_URLS))
            print(f"  Overpass {url} failed ({type(exc).__name__}: {str(exc)[:120]}); retry in {wait}s")
            time.sleep(wait)
    raise RuntimeError(f"All Overpass attempts failed: {last}")


def overpass(query: str) -> dict:
    def run(base):
        r = requests.post(f"{base}/interpreter", data={"data": query},
                          headers={"User-Agent": USER_AGENT}, timeout=300)
        r.raise_for_status()
        data = r.json()
        if data.get("remark") or data.get("error"):
            remark = data.get("remark") or data.get("error")
            raise RuntimeError(f"Overpass returned a non-success response with remark: {remark}")
        return data
    return _with_overpass_fallback(run)


def fetch_network():
    poly = buffered(study_area(), NETWORK_BUFFER_M)

    def run(base):
        ox.settings.overpass_url = base
        return ox.graph_from_polygon(poly, network_type="walk", simplify=True, retain_all=False)

    G = _with_overpass_fallback(run)
    ox.save_graphml(G, RAW_DIR / "walk_network.graphml")
    print(f"network: {G.number_of_nodes()} nodes, {G.number_of_edges()} directed edges")


def _poly_filter(poly) -> str:
    return " ".join(f"{lat:.6f} {lng:.6f}" for lng, lat in poly.exterior.coords)


def fetch_pois():
    poly = buffered(study_area(), 100)
    pf = _poly_filter(poly)
    minx, miny, maxx, maxy = study_area().bounds
    b = HELP_SEARCH_BUFFER_DEG
    bbox = f"{miny - b},{minx - b},{maxy + b},{maxx + b}"
    amenities = "|".join(sorted([
        "restaurant", "cafe", "fast_food", "pub", "bar", "nightclub", "ice_cream", "pharmacy",
        "fuel", "cinema", "theatre", "library", "community_centre", "food_court", "bank",
        "post_office", "arts_centre", "marketplace", "clinic", "bureau_de_change",
    ]))
    query = f"""
[out:json][timeout:180];
(
  nwr["shop"](poly:"{pf}");
  nwr["amenity"~"^({amenities})$"](poly:"{pf}");
  nwr["leisure"~"^(fitness_centre|sports_centre)$"](poly:"{pf}");
  nwr["tourism"~"^(hotel|hostel)$"](poly:"{pf}");
  nwr["amenity"~"^(police|hospital)$"]({bbox});
  node["highway"="bus_stop"](poly:"{pf}");
  node["railway"="tram_stop"](poly:"{pf}");
  node["highway"="street_lamp"](poly:"{pf}");
);
out center tags;
"""
    data = overpass(query)
    (RAW_DIR / "osm_pois.json").write_text(json.dumps(data))
    print(f"pois: {len(data['elements'])} OSM elements")


def fetch_named_roads():
    """Named road centrelines, used to name separately mapped sidewalks (which OSM leaves unnamed)."""
    pf = _poly_filter(buffered(study_area(), NETWORK_BUFFER_M))
    query = f"""
[out:json][timeout:180];
way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|service)(_link)?$"]["name"](poly:"{pf}");
out geom tags;
"""
    data = overpass(query)
    roads = [{"name": e["tags"]["name"], "highway": e["tags"]["highway"],
              "coords": [[g["lon"], g["lat"]] for g in e["geometry"]]}
             for e in data["elements"] if e.get("geometry")]
    (RAW_DIR / "named_roads.json").write_text(json.dumps(roads))
    print(f"named roads: {len(roads)} ways")


def _fetch_arcgis_page(url: str, params: dict) -> dict:
    def load() -> dict:
        response = requests.get(url, params=params, headers={"User-Agent": USER_AGENT}, timeout=120)
        response.raise_for_status()
        return response.json()

    def report_retry(url: str, exc: Exception, wait: int) -> None:
        print(f"  ArcGIS {url} failed ({type(exc).__name__}: {str(exc)[:120]}); retry in {wait}s")

    try:
        return fetch_json(url, load, error=RuntimeError, delays=(5, 10, 20, 40, 80, 160),
                          retryable=lambda _: True, report_retry=report_retry)
    except Exception as exc:
        raise RuntimeError(f"All ArcGIS attempts failed: {exc}") from exc


def fetch_kitchener_streetlights():
    minx, miny, maxx, maxy = study_area().bounds
    features = []
    for layer, where in KITCHENER_LAYERS.items():
        url = f"{KITCHENER_ARCGIS}/{layer}/FeatureServer/0/query"
        offset = 0
        while True:
            params = {
                "where": where, "outFields": "OBJECTID", "f": "json", "outSR": 4326,
                "geometry": f"{minx},{miny},{maxx},{maxy}", "geometryType": "esriGeometryEnvelope",
                "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
                "resultOffset": offset, "resultRecordCount": 2000, "orderByFields": "OBJECTID",
            }
            page = _fetch_arcgis_page(url, params)
            page_features = page.get("features", [])
            if not page_features:
                if page.get("exceededTransferLimit"):
                    raise RuntimeError(
                        f"{layer}: empty page while exceededTransferLimit is true at offset {offset}; "
                        "refusing to keep a partial data set."
                    )
                break
            for f in page_features:
                g = f.get("geometry") or {}
                if "x" in g:
                    features.append({"source": f"kitchener:{layer}",
                                     "id": f"{layer}/{f['attributes']['OBJECTID']}",
                                     "lng": g["x"], "lat": g["y"]})
            if not page.get("exceededTransferLimit"):
                break
            offset += len(page_features)
    (RAW_DIR / "kitchener_streetlights.json").write_text(json.dumps(features))
    print(f"kitchener streetlights: {len(features)} poles in study-area bbox")


def fetch_boundaries():
    gdf = ox.geocode_to_gdf("Kitchener, Ontario, Canada")
    geom = gdf.geometry.iloc[0]
    out = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"name": "City of Kitchener"}, "geometry": mapping(geom)},
    ]}
    (RAW_DIR / "city_boundaries.json").write_text(json.dumps(out))
    print("boundaries: Kitchener city limit saved")


STEPS = {
    "network": fetch_network,
    "pois": fetch_pois,
    "roads": fetch_named_roads,
    "streetlights": fetch_kitchener_streetlights,
    "boundaries": fetch_boundaries,
}


def main(argv: list[str]):
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for name in argv or list(STEPS):
        print(f"== fetch {name}")
        STEPS[name]()


if __name__ == "__main__":
    main(sys.argv[1:])
