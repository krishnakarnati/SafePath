"""Explicit, read-only municipal infrastructure attributes; no network or rematching."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from .config import PROCESSED_DIR
from .cycling_runtime import digest

OUTPUT = PROCESSED_DIR / 'cycling_facilities'
SOURCES = OUTPUT / 'sources.json'
CACHE = OUTPUT / 'edge_facilities.sqlite'
SCHEMA = 1


def cache_identity(router, sources_path=SOURCES, boundaries_path=None):
    from pipeline.cycling_network import BOUNDARIES

    root = Path(__file__).resolve().parents[1]
    return dict(schema=SCHEMA, graph=router.validation['graph_content_sha256'],
                sources=digest(sources_path), boundaries=digest(boundaries_path or BOUNDARIES),
                code=[digest(__file__), digest(root / 'pipeline/cycling_matching.py'),
                      digest(root / 'pipeline/cycling_infrastructure.py'),
                      digest(root / 'pipeline/cycling_enrichment.py'), digest(root / 'pipeline/cycling_network.py')])


class CyclingInfrastructureAttributes:
    """Exact (u,v,key) lookups. Unknown direction is never confirmed travel coverage."""

    def __init__(self, router, path=CACHE, sources_path=SOURCES, boundaries_path=None):
        self.connection = None
        try:
            self.connection = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)
            metadata = dict(self.connection.execute('SELECT key,value FROM metadata'))
            if json.loads(metadata['identity']) != cache_identity(router, sources_path, boundaries_path):
                raise ValueError('Stale cache')
            if self.connection.execute('SELECT count(*) FROM edges').fetchone()[0] != len(router.edges):
                raise ValueError('Incomplete cache')
            self.coverage = json.loads(metadata['coverage'])
        except (OSError, sqlite3.Error, KeyError, ValueError):
            self.close()
            raise ValueError('Missing, stale or corrupt infrastructure cache; run '
                             'python -m pipeline.cycling_matching build') from None

    def get(self, u, v, key):
        row = self.connection.execute('SELECT attributes FROM edges WHERE u=? AND v=? AND edge_key=?',
                                      (u, v, key)).fetchone()
        if row is None:
            raise KeyError((u, v, key))
        return json.loads(row[0])

    def feature(self, identifier):
        row = self.connection.execute('SELECT feature FROM features WHERE id=?', (identifier,)).fetchone()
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
