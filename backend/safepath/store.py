"""In-memory feature store and walk graph used by the router.

Loaded once at startup, either from the pipeline's output files (``SAFEPATH_DATA_SOURCE=file``,
the default) or from Supabase/PostGIS (``SAFEPATH_DATA_SOURCE=postgres``).

The graph is a symmetric CSR matrix; per request the router fills its weights from the cost array
and runs SciPy's compiled Dijkstra, which keeps region-wide routes well under a second.
"""

from __future__ import annotations

import gzip
from dataclasses import dataclass, field

import numpy as np
import orjson
import shapely
from pyproj import Transformer
from scipy import sparse
from scipy.sparse import csgraph
from scipy.spatial import cKDTree

from . import opening_hours as oh
from .config import (
    DATA_SOURCE,
    DATABASE_URL,
    FEATURE_ARRAYS_PATH,
    FEATURE_STORE_PATH,
    HELP_EXCLUDE,
    INDOOR_HIGHWAYS,
    UTM_EPSG,
)
from .feedback import RecentReports

_to_utm = Transformer.from_crs(4326, UTM_EPSG, always_xy=True).transform


def project_points(places: list[tuple[float, float]]) -> np.ndarray:
    """Latitude/longitude points in the same metre-based coordinates as the walk graph."""
    if not places:
        return np.empty((0, 2))
    x, y = _to_utm([p[1] for p in places], [p[0] for p in places])
    return np.column_stack([x, y])


def unusable_help(pois: list[dict], study_area: dict) -> np.ndarray:
    """Police/hospital POIs to ignore: listed in HELP_EXCLUDE or outside the service area."""
    lnglat = np.array([[p["lng"], p["lat"]] for p in pois]).reshape(-1, 2)
    inside = shapely.contains_xy(shapely.geometry.shape(study_area["geometry"]), lnglat[:, 0], lnglat[:, 1])
    return np.array([p["kind"] == "help" and (p["id"] in HELP_EXCLUDE or not ok) for p, ok in zip(pois, inside)],
                    dtype=bool)


@dataclass
class FeatureStore:
    meta: dict
    study_area: dict
    bounds: dict
    node_osm_id: np.ndarray
    node_lng: np.ndarray
    node_lat: np.ndarray
    seg_u: np.ndarray
    seg_v: np.ndarray
    length: np.ndarray
    name: list[str | None]
    highway: list[str]
    lit_fraction: np.ndarray
    help_dist: np.ndarray
    coord_offsets: np.ndarray   # (S + 1,) into coords
    coords: np.ndarray          # (N, 2) lng, lat
    pois: list[dict]
    links: np.ndarray           # (n, 3): segment index, poi index, distance
    lamp_lnglat: np.ndarray     # (L, 2)
    lamp_source: list[str]      # (L,)
    # Derived
    seg_id: list[str] = field(init=False)
    seg_index: dict[str, int] = field(init=False)
    node_xy: np.ndarray = field(init=False)
    node_tree: cKDTree = field(init=False)
    area: shapely.Geometry = field(init=False)      # the study_area outline, prepared for lookups
    graph: sparse.csr_matrix = field(init=False)
    segment_tree: shapely.STRtree = field(init=False)
    graph_edge: np.ndarray = field(init=False)      # CSR entry → segment index
    routable_nodes: np.ndarray = field(init=False)
    indoor: np.ndarray = field(init=False)          # segment is inside a building
    poi_kind: np.ndarray = field(init=False)
    poi_slots: np.ndarray = field(init=False)       # (P, 672) bool
    poi_hours_known: np.ndarray = field(init=False)
    seg_poi: sparse.csr_matrix = field(init=False)  # (S, P) 1 where POI is near segment
    poi_link_rows: np.ndarray = field(init=False)
    poi_link_cols: np.ndarray = field(init=False)
    # Shared user-report penalties, refreshed from feedback (0 = no effect).
    report_penalty_night: np.ndarray = field(init=False)
    report_penalty_day: np.ndarray = field(init=False)
    # Recent reports (#57), replaced as a whole on each refresh.
    recent: RecentReports = field(init=False)

    def __post_init__(self):
        n_nodes, n_seg = len(self.node_lng), len(self.seg_u)
        osm = self.node_osm_id
        self.seg_id = [f"{a}-{b}" for a, b in zip(osm[self.seg_u].tolist(), osm[self.seg_v].tolist())]
        self.seg_index = {s: i for i, s in enumerate(self.seg_id)}
        x, y = _to_utm(self.node_lng, self.node_lat)
        self.node_xy = np.column_stack([x, y])

        rows = np.concatenate([self.seg_u, self.seg_v])
        cols = np.concatenate([self.seg_v, self.seg_u])
        edge = np.concatenate([np.arange(n_seg), np.arange(n_seg)])
        # Store edge index + 1 so no entry is an explicit zero, then read the permutation back.
        g = sparse.csr_matrix((edge + 1.0, (rows, cols)), shape=(n_nodes, n_nodes))
        g.sort_indices()
        self.graph_edge = g.data.astype(np.int64) - 1
        self.graph = g

        # Snap only to the largest connected component so every snapped pair is routable.
        _, labels = csgraph.connected_components(g, directed=False)
        main = np.argmax(np.bincount(labels))
        self.routable_nodes = np.flatnonzero(labels == main)
        self.node_tree = cKDTree(self.node_xy[self.routable_nodes])
        self.area = shapely.geometry.shape(self.study_area["geometry"])
        shapely.prepare(self.area)
        self.indoor = np.array([h in INDOOR_HIGHWAYS for h in self.highway], dtype=bool)
        # Build once before requests can access the store, avoiding concurrent first-use builds.
        xy = np.column_stack(_to_utm(self.coords[:, 0], self.coords[:, 1]))
        lines = shapely.linestrings(xy, indices=np.repeat(np.arange(n_seg), np.diff(self.coord_offsets)))
        self.segment_tree = shapely.STRtree(lines)

        self.poi_kind = np.array([p["kind"] for p in self.pois], dtype=object)
        # The build already drops these; doing it again here means a feature store built before an
        # exclusion was added is still shown and scored correctly.
        drop = unusable_help(self.pois, self.study_area)
        if drop.any():
            self.poi_kind[drop] = "help_excluded"
            self.help_dist = self._help_dist()
        slots = np.zeros((len(self.pois), oh.SLOTS_PER_WEEK), dtype=bool)
        known = np.zeros(len(self.pois), dtype=bool)
        for j, p in enumerate(self.pois):
            if p.get("slots"):
                slots[j] = oh.from_hex(p["slots"])
                known[j] = True
        self.poi_slots, self.poi_hours_known = slots, known
        if len(self.links):
            r, c = self.links[:, 0].astype(int), self.links[:, 1].astype(int)
            self.seg_poi = sparse.csr_matrix((np.ones(len(r)), (r, c)), shape=(n_seg, len(self.pois)))
        else:
            self.seg_poi = sparse.csr_matrix((n_seg, len(self.pois)))
        links = self.seg_poi.tocoo()
        self.poi_link_rows, self.poi_link_cols = links.row, links.col
        self.report_penalty_night = np.zeros(n_seg)
        self.report_penalty_day = np.zeros(n_seg)
        self.recent = RecentReports.build([], n_seg)

    def avoided_segments(self, places: list[tuple[float, float]], radius_m: float) -> tuple[np.ndarray, np.ndarray]:
        """Return the excluded streets and the projected points for endpoint checks."""
        blocked = np.zeros(len(self.length), dtype=bool)
        xy = project_points(places)
        xy = xy[np.isfinite(xy).all(axis=1)]
        if len(xy):
            matches = self.segment_tree.query(shapely.points(xy), predicate="dwithin", distance=radius_m)
            blocked[matches[1]] = True
        return blocked, xy

    def _help_dist(self) -> np.ndarray:
        """Distance from each segment's midpoint to the nearest usable police station / hospital."""
        n_seg = len(self.seg_u)
        help_idx = np.flatnonzero(self.poi_kind == "help")
        if not len(help_idx):
            return np.full(n_seg, 1e5)
        xy = np.column_stack(_to_utm(self.coords[:, 0], self.coords[:, 1]))
        lines = shapely.linestrings(xy, indices=np.repeat(np.arange(n_seg), np.diff(self.coord_offsets)))
        mids = shapely.get_coordinates(shapely.line_interpolate_point(lines, 0.5, normalized=True))
        pts = np.column_stack(_to_utm([self.pois[j]["lng"] for j in help_idx], [self.pois[j]["lat"] for j in help_idx]))
        return cKDTree(pts).query(mids)[0]

    def snap(self, lat: float, lng: float) -> tuple[int, float]:
        """Nearest routable node and its distance in metres."""
        x, y = _to_utm(lng, lat)
        d, k = self.node_tree.query([x, y])
        return int(self.routable_nodes[k]), float(d)

    def in_service_area(self, lat: float, lng: float) -> bool:
        """Inside the study_area outline (the walk network itself reaches a little past it)."""
        return bool(shapely.contains_xy(self.area, lng, lat))

    def nearest_segment(self, lat: float, lng: float) -> tuple[int, float]:
        """Nearest street segment and its distance in metres."""
        x, y = _to_utm(lng, lat)
        idx, dist = self.segment_tree.query_nearest(shapely.Point(x, y), return_distance=True)
        return int(idx[0]), float(dist[0])

    def segment_coords(self, i: int) -> np.ndarray:
        return self.coords[self.coord_offsets[i]:self.coord_offsets[i + 1]]

    def edge_between(self, a: int, b: int) -> int:
        lo, hi = self.graph.indptr[a], self.graph.indptr[a + 1]
        k = lo + np.searchsorted(self.graph.indices[lo:hi], b)
        return int(self.graph_edge[k])

    def segment_pois(self, seg_indices: np.ndarray) -> np.ndarray:
        return np.unique(self.seg_poi[seg_indices].indices)


def load_from_file(arrays_path=FEATURE_ARRAYS_PATH, doc_path=FEATURE_STORE_PATH) -> FeatureStore:
    a = np.load(arrays_path)
    with gzip.open(doc_path, "rb") as f:
        d = orjson.loads(f.read())
    names = d["meta"]["lamp_source_names"]
    return FeatureStore(
        meta=d["meta"], study_area=d["study_area"], bounds=d["bounds"],
        node_osm_id=a["node_osm_id"], node_lng=a["node_lng"], node_lat=a["node_lat"],
        seg_u=a["seg_u"].astype(np.int64), seg_v=a["seg_v"].astype(np.int64), length=a["length"],
        name=d["names"], highway=d["highway"], lit_fraction=a["lit_fraction"].astype(float),
        help_dist=a["help_dist"].astype(float), coord_offsets=a["coord_offsets"], coords=a["coords"],
        pois=d["pois"], links=a["links"].astype(float), lamp_lnglat=a["lamp_lnglat"],
        lamp_source=[names[i] for i in a["lamp_source"]],
    )


def _postgres_batches(conn, query, size=8192):
    """Bound Python row memory using one server-side cursor at a time."""
    with conn.cursor(name='safepath_feature_rows') as cur:
        cur.execute(query)
        while rows := cur.fetchmany(size):
            yield rows


def load_from_postgres(dsn: str) -> FeatureStore:
    import psycopg

    chunks = {key: [] for key in ('osm', 'lng', 'lat', 'u', 'v', 'length', 'lit', 'help',
                                  'counts', 'coords', 'links', 'lamps')}
    names, highways, pois, sources = [], [], [], []
    with psycopg.connect(dsn) as conn:
        # All streamed tables must belong to the same snapshot, including during an import.
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        with conn.cursor() as cur:
            cur.execute("select value from build_meta where key = 'feature_store'")
            row = cur.fetchone()
            if row is None:
                raise RuntimeError("Supabase has no feature store yet; run `python -m pipeline.load_postgis`")
            doc = row[0]
        for rows in _postgres_batches(conn, "select osm_id, st_x(geom), st_y(geom) from walk_nodes order by idx"):
            chunks['osm'].append(np.array([r[0] for r in rows], dtype=np.int64))
            chunks['lng'].append(np.array([r[1] for r in rows], dtype=float))
            chunks['lat'].append(np.array([r[2] for r in rows], dtype=float))
        for rows in _postgres_batches(conn, "select u_idx, v_idx, length_m, lit_fraction, help_dist_m, name, highway, "
                                     "st_asbinary(geom) from segments order by idx"):
            for column, key in enumerate(('u', 'v', 'length', 'lit', 'help')):
                chunks[key].append(np.array([r[column] for r in rows], dtype=np.int64 if column < 2 else float))
            names.extend(r[5] for r in rows)
            highways.extend(r[6] for r in rows)
            geoms = shapely.from_wkb([r[7] for r in rows])
            chunks['counts'].append(shapely.get_num_coordinates(geoms))
            chunks['coords'].append(shapely.get_coordinates(geoms))
        keys = ['id', 'kind', 'category', 'name', 'lat', 'lng', 'opening_hours', 'hours_source', 'slots']
        for rows in _postgres_batches(conn, "select id, kind, category, name, st_y(geom), st_x(geom), opening_hours, hours_source, "
                                     "open_slots from pois order by idx"):
            pois.extend(dict(zip(keys, r)) for r in rows)
        for rows in _postgres_batches(conn, "select s.idx, p.idx, sp.distance_m from segment_pois sp "
                                     "join segments s on s.id = sp.segment_id join pois p on p.id = sp.poi_id"):
            chunks['links'].append(np.array(rows, dtype=float).reshape(-1, 3))
        for rows in _postgres_batches(conn, "select st_x(geom), st_y(geom), source from streetlights"):
            chunks['lamps'].append(np.array([[r[0], r[1]] for r in rows], dtype=float))
            sources.extend(r[2] for r in rows)

    def joined(key, shape=None):
        parts = chunks.pop(key)
        return np.concatenate(parts) if parts else np.empty(shape if shape else (0,))

    return FeatureStore(
        meta=doc['meta'], study_area=doc['study_area'], bounds=doc['bounds'],
        node_osm_id=joined('osm'), node_lng=joined('lng'), node_lat=joined('lat'),
        seg_u=joined('u'), seg_v=joined('v'), length=joined('length'),
        lit_fraction=joined('lit'), help_dist=joined('help'), name=names, highway=highways,
        coord_offsets=np.concatenate([[0], np.cumsum(joined('counts'))]), coords=joined('coords', (0, 2)),
        pois=pois, links=joined('links', (0, 3)), lamp_lnglat=joined('lamps', (0, 2)), lamp_source=sources,
    )


def load() -> FeatureStore:
    if DATA_SOURCE == "postgres":
        if not DATABASE_URL:
            raise RuntimeError("SAFEPATH_DATA_SOURCE=postgres requires DATABASE_URL")
        return load_from_postgres(DATABASE_URL)
    return load_from_file()
