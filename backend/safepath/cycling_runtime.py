"""Disposable, checksummed JSON-lines derivative of an audited cycling GraphML.

No pickle, downloads or database. GraphML remains authoritative; changing its
bytes, boundaries, or validation code invalidates this local acceleration cache.
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import orjson
from shapely import from_wkb

VERSION = 1


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def paths(graph_path):
    payload = Path(graph_path).with_suffix('.runtime.jsonl')
    return payload, payload.with_suffix('.manifest.json')


def fingerprint(graph_path, boundaries_path):
    from pipeline import cycling_access, cycling_network

    from . import cycling_cache, cycling_router

    modules = (cycling_access, cycling_network, cycling_cache, cycling_router)
    return dict(version=VERSION, graph=digest(graph_path), boundaries=digest(boundaries_path),
                code=[digest(module.__file__) for module in modules] + [digest(__file__)])


class RuntimeGraph:
    """Minimal read-only compilation input, retaining all nodes/parallel directed edges."""

    def __init__(self):
        self.graph, self.nodes, self.records = {}, {}, []

    def __iter__(self):
        return iter(self.nodes)

    def __len__(self):
        return len(self.nodes)

    def number_of_edges(self):
        return len(self.records)

    def edges(self, *, keys=False, data=False):
        for u, v, key, attributes in self.records:
            yield ((u, v, key, attributes) if keys and data else
                   (u, v, attributes) if data else (u, v, key) if keys else (u, v))


def read(graph_path, identity):
    """Return None for a missing/stale/corrupt derivative; never mask bad GraphML."""
    payload, manifest_path = paths(graph_path)
    try:
        manifest = orjson.loads(manifest_path.read_bytes())
        if manifest['identity'] != identity or digest(payload) != manifest['payload_sha256']:
            return None
        graph, tags = RuntimeGraph(), []
        with payload.open('rb') as stream:
            graph.graph.update(orjson.loads(next(stream)))
            tags = orjson.loads(next(stream))
            for line in stream:
                record = orjson.loads(line)
                if len(record) == 2:
                    node, attributes = record
                    if node in graph.nodes:
                        return None
                    graph.nodes[node] = attributes
                else:
                    u, v, key, attributes = record
                    attributes['geometry'] = from_wkb(attributes['geometry'])
                    attributes['osm_tags'] = tags[attributes['osm_tags']]
                    if u not in graph.nodes or v not in graph.nodes:
                        return None
                    graph.records.append((u, v, key, attributes))
        validation = manifest['validation']
        for field in ('weak_component_sizes', 'strong_component_sizes'):
            validation[field] = {int(key): count for key, count in validation[field].items()}
        if len(graph) != validation['nodes'] or graph.number_of_edges() != validation['directed_edges']:
            return None
        return graph, validation
    except (OSError, ValueError, KeyError, IndexError, TypeError, StopIteration):
        return None


def write(graph_path, identity, graph, validation):
    """Publish the manifest last; interrupted writes are harmless cache misses."""
    payload, manifest = paths(graph_path)
    temporary = []
    try:
        tags, tag_ids = [], {}
        for _, _, data in graph.edges(data=True):
            encoded = orjson.dumps(data['osm_tags'], option=orjson.OPT_SORT_KEYS)
            if encoded not in tag_ids:
                tag_ids[encoded] = len(tags)
                tags.append(data['osm_tags'])
        with NamedTemporaryFile(dir=payload.parent, delete=False) as stream:
            temporary.append(Path(stream.name))
            stream.write(orjson.dumps(graph.graph) + b'\n')
            stream.write(orjson.dumps(tags) + b'\n')
            for node, attributes in graph.nodes(data=True):
                stream.write(orjson.dumps([node, attributes]) + b'\n')
            for u, v, key, attributes in graph.edges(keys=True, data=True):
                data = dict(attributes, geometry=attributes['geometry'].wkb_hex,
                            osm_tags=tag_ids[orjson.dumps(attributes['osm_tags'], option=orjson.OPT_SORT_KEYS)])
                stream.write(orjson.dumps([u, v, key, data]) + b'\n')
        metadata = dict(identity=identity, validation=validation, payload_sha256=digest(temporary[0]))
        with NamedTemporaryFile(dir=payload.parent, delete=False) as stream:
            temporary.append(Path(stream.name))
            stream.write(orjson.dumps(metadata, option=orjson.OPT_NON_STR_KEYS))
        os.replace(temporary[0], payload)
        os.replace(temporary[1], manifest)
    finally:
        for path in temporary:
            path.unlink(missing_ok=True)
