"""Read-only road attributes beside (never inside) the distance-routing graph."""
from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
from pathlib import Path

from .config import PROCESSED_DIR

OUTPUT = PROCESSED_DIR / 'cycling_traffic'
OBSERVATIONS = OUTPUT / 'observations.json'
CACHE = OUTPUT / 'edge_attributes.sqlite'
SCHEMA = 1
HIGHWAYS = frozenset('motorway trunk primary secondary tertiary unclassified residential living_street service '
                     'cycleway path track footway pedestrian steps bridleway road construction proposed'.split())


def road_class(raw):
    values = raw if isinstance(raw, list) else [raw]
    tokens = sorted({str(value).strip().lower() for value in values if value is not None and str(value).strip()})
    normalized = {token.removesuffix('_link') for token in tokens}
    category = next(iter(normalized)) if len(normalized) == 1 else None
    return dict(raw=raw, category=category if category in HIGHWAYS else 'other' if category else None,
                values=tokens, status='missing' if not tokens else 'multiple' if len(normalized) > 1 else
                'known' if category in HIGHWAYS else 'unrecognized', source='OpenStreetMap highway')


def speed_limit(raw, conditional=None):
    """Only explicit numbers/units. Multiple conflicting limits stay unknown."""
    parts = raw if isinstance(raw, list) else re.split(r'[;|]', str(raw)) if raw is not None else []
    speeds, invalid = [], False
    for part in parts:
        match = re.fullmatch(r'\s*(\d+(?:\.\d+)?)\s*(km/h|kmh|kph|mph)?\s*', str(part).lower())
        if isinstance(part, bool) or not match:
            invalid = True
            continue
        value = float(match[1]) * (1.609344 if match[2] == 'mph' else 1)
        if not 0 < value <= 200:
            invalid = True
        else:
            speeds.append(round(value, 6))
    values = sorted(set(speeds))
    status = ('conditional' if conditional else 'missing' if raw is None or raw == '' else
              'unsupported' if invalid or not values else 'multiple' if len(values) != 1 else 'known')
    return dict(raw=raw, conditional_raw=conditional, kmh=values[0] if status == 'known' else None,
                values_kmh=values, status=status, source='OpenStreetMap maxspeed')


def traffic_value(raw):
    if isinstance(raw, bool) or raw is None:
        return None
    try:
        value = float(raw)
        return value if math.isfinite(value) and value >= 0 else None
    except (TypeError, ValueError):
        return None


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def cache_identity(router, observations_path):
    root = Path(__file__).resolve().parents[1]
    return dict(schema=SCHEMA, graph=router.validation['graph_content_sha256'],
                observations=digest(observations_path),
                code=[digest(__file__), digest(root / 'pipeline/cycling_enrichment.py'),
                      digest(root / 'pipeline/cycling_traffic.py'), digest(root / 'pipeline/cycling_network.py')])


class CyclingRoadAttributes:
    """Explicit local load; no downloads, spatial matching, or graph mutation.

    A fresh instance per thread is inexpensive; SQLite connections are thread-bound.
    Rebuild explicitly if the graph, captured sources or normalization code changes.
    """

    def __init__(self, router, path=CACHE, observations_path=OBSERVATIONS):
        self.connection = None
        try:
            connection = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)
            self.connection = connection
            metadata = dict(connection.execute('SELECT key, value FROM metadata'))
            if json.loads(metadata['identity']) != cache_identity(router, observations_path):
                raise ValueError('Stale cycling road attributes; run python -m pipeline.cycling_enrichment build')
            self.coverage = json.loads(metadata['coverage'])
            if connection.execute('SELECT count(*) FROM edges').fetchone()[0] != len(router.edges):
                raise ValueError('Incomplete cycling edge-attribute cache')
        except (OSError, sqlite3.Error, KeyError, ValueError):
            self.close()
            raise ValueError('Missing, corrupt or stale cycling attributes; run python -m pipeline.cycling_enrichment build') from None

    def get(self, u, v, key):
        row = self.connection.execute('SELECT attributes FROM edges WHERE u=? AND v=? AND edge_key=?',
                                      (u, v, key)).fetchone()
        if row is None:
            raise KeyError((u, v, key))
        return json.loads(row[0])

    def observation(self, identifier):
        row = self.connection.execute('SELECT observation FROM observations WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise KeyError(identifier)
        return json.loads(row[0])

    def close(self):
        if self.connection is not None:
            self.connection.close()
            self.connection = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
