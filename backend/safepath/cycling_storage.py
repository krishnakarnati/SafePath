"""Compact, read-only storage for the loaded cycling graph.

Keeps edge, node and pair-lookup values in arrays instead of ~a million Python objects, while handing out exactly
the same values (``edges[i]`` is an identical ``Edge``). Anything an array can't hold exactly is kept as the object.
"""
from __future__ import annotations

import operator
from array import array
from collections.abc import Mapping, Sequence

import numpy as np
import shapely

INT64 = np.iinfo(np.int64)
EDGE_CACHE_SIZE = 32_768
LOOKUP_CACHE_SIZE = 16_384


def plain_ints(values):
    """An int64 array when every value is a Python int that fits, else None (keep the objects)."""
    if all(type(value) is int and INT64.min <= value <= INT64.max for value in values):
        return np.array(values, dtype=np.int64)
    return None


class _Recent:
    """Answers to recent lookups, so route searches that revisit the same streets stay as fast as a
    dict. Bounded: emptied whenever it reaches LOOKUP_CACHE_SIZE entries."""

    __slots__ = ('data',)

    def __init__(self):
        self.data = {}

    def get(self, key):
        try:
            return self.data.get(key)
        except TypeError:  # unhashable key: just look it up
            return None

    def put(self, key, value):
        if len(self.data) >= LOOKUP_CACHE_SIZE:
            self.data.clear()
        try:
            self.data[key] = value
        except TypeError:
            pass
        return value


def edge_column(edges, name):
    """One numeric field of every edge, from an ``EdgeTable`` or any sequence of ``Edge`` records."""
    if isinstance(edges, EdgeTable):
        return edges.column(name)
    return np.array([getattr(edge, name) for edge in edges], dtype=float if name == 'length' else None)


class _Column:
    """Values of one field: an exact array where possible, otherwise the original objects."""

    def __init__(self, values, convert):
        array = convert(values)
        self.array, self.objects = (array, None) if array is not None else (None, list(values))

    @classmethod
    def of_array(cls, array):
        column = cls.__new__(cls)
        column.array, column.objects = array, None
        return column

    def get(self, i):
        return self.array[i].item() if self.objects is None else self.objects[i]

    def values(self):
        return self.array if self.objects is None else np.array(self.objects)


class _Strings:
    """Text values packed into one UTF-8 buffer (a separate str object per edge costs ~60 bytes)."""

    def __init__(self, values):
        if all(type(value) is str for value in values):
            encoded = [value.encode('utf-8') for value in values]
            self.offsets = np.zeros(len(encoded) + 1, dtype=np.int64)
            np.cumsum([len(b) for b in encoded], out=self.offsets[1:])
            self.buffer, self.objects = b''.join(encoded), None
        else:
            self.buffer, self.offsets, self.objects = b'', None, list(values)

    @classmethod
    def packed(cls, buffer, offsets):
        strings = cls.__new__(cls)
        strings.buffer, strings.offsets, strings.objects = buffer, offsets, None
        return strings

    def get(self, i):
        if self.objects is not None:
            return self.objects[i]
        return self.buffer[self.offsets[i]:self.offsets[i + 1]].decode('utf-8')


class _Shared:
    """Values repeated across many edges (street names, road classes), each stored once."""

    def __init__(self, values):
        self.values, codes, seen = [], np.empty(len(values), dtype=np.int32), {}
        for i, value in enumerate(values):
            try:
                key = (type(value), value)
                code = seen.get(key)
                if code is None:
                    code = seen[key] = len(self.values)
                    self.values.append(value)
            except TypeError:  # unhashable: kept as its own entry
                code = len(self.values)
                self.values.append(value)
            codes[i] = code
        self.codes = codes

    @classmethod
    def of(cls, values, codes):
        shared = cls.__new__(cls)
        shared.values, shared.codes = values, codes
        return shared

    def get(self, i):
        return self.values[self.codes[i]]


class EdgeTable(Sequence):
    """The router's edges, stored column-wise. ``table[i]`` builds the same ``Edge`` as before."""

    INTS = ('u', 'v', 'key', 'osm_way', 'source_u', 'source_v', 'direction')
    TEXT = ('identifier', 'source_segment')
    SHARED = ('highway', 'name', 'access_basis', 'ambiguities')

    def __init__(self, edge_type, fields, tags, tag_codes, geometries):
        """``fields``: per-field lists of values in edge order; ``tags``: distinct tag dicts and each edge's code."""
        self.edge_type = edge_type
        self.size = len(geometries)
        self.ints = {name: _Column(fields[name], plain_ints) for name in self.INTS}
        self.length = np.array(fields['length'], dtype=np.float64)
        self.endpoint_only = np.array(fields['endpoint_only'], dtype=bool)
        self.text = {name: _Strings(fields[name]) for name in self.TEXT}
        self.shared = {name: _Shared(fields[name]) for name in self.SHARED}
        self.tags, self.tag_codes = tags, np.asarray(tag_codes, dtype=np.int32)
        self._store_geometries(geometries)
        self._finish()

    @classmethod
    def from_columns(cls, edge_type, ints, length, endpoint_only, text, shared, tags, tag_codes,
                     coords, coord_offsets, special_geometries):
        """From finished arrays (the streaming runtime reader); values are already exact."""
        table = cls.__new__(cls)
        table.edge_type, table.size = edge_type, len(length)
        table.ints = {name: _Column.of_array(ints[name]) for name in cls.INTS}
        table.length, table.endpoint_only = length, endpoint_only
        table.text = {name: _Strings.packed(*text[name]) for name in cls.TEXT}
        table.shared = {name: _Shared.of(*shared[name]) for name in cls.SHARED}
        table.tags, table.tag_codes = tags, tag_codes
        table.coords, table.coord_offsets, table.special_geometries = coords, coord_offsets, special_geometries
        table._finish()
        return table

    def _finish(self):
        # One row per edge, so building an Edge reads its whole numbers in one step.
        self.int_rows = None
        if all(column.objects is None for column in self.ints.values()):
            self.int_rows = np.column_stack([self.ints[name].array for name in self.INTS]) if self.size else \
                np.empty((0, len(self.INTS)), dtype=np.int64)
            for j, name in enumerate(self.INTS):
                self.ints[name].array = self.int_rows[:, j]
        # Recently used edges, so repeated route searches over the same streets don't rebuild them.
        # Bounded: at most EDGE_CACHE_SIZE edges (~15 MB) are ever held here.
        self._cache = {}

    def _store_geometries(self, geometries):
        array = np.empty(len(geometries), dtype=object)
        array[:] = geometries
        # Plain 2D LineStrings with real coordinates are rebuilt exactly from their coordinates;
        # anything else (None, other types, Z/M values, too few points) is kept as is.
        simple = np.zeros(len(array), dtype=bool)
        present = np.array([g is not None and isinstance(g, shapely.Geometry) for g in array], dtype=bool)
        if present.any():
            candidates = array[present]
            simple[present] = ((shapely.get_type_id(candidates) == 1) & (shapely.get_coordinate_dimension(candidates) == 2)
                               & (shapely.get_num_coordinates(candidates) >= 2) & ~shapely.has_m(candidates))
        counts = np.zeros(len(array), dtype=np.int64)
        if simple.any():
            counts[simple] = shapely.get_num_coordinates(array[simple])
            self.coords = shapely.get_coordinates(array[simple])
        else:
            self.coords = np.empty((0, 2))
        self.coord_offsets = np.zeros(len(array) + 1, dtype=np.int64)
        np.cumsum(counts, out=self.coord_offsets[1:])
        self.special_geometries = {int(i): array[i] for i in np.flatnonzero(~simple)}

    # -- Sequence ------------------------------------------------------------------------------------

    def __len__(self):
        return self.size

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self[j] for j in range(*i.indices(self.size)))
        i = operator.index(i)
        if i < 0:
            i += self.size
        if not 0 <= i < self.size:
            raise IndexError('edge index out of range')
        edge = self._cache.get(i)
        if edge is None:
            edge = self._build(i)
            if len(self._cache) >= EDGE_CACHE_SIZE:
                self._cache.clear()
            self._cache[i] = edge
        return edge

    def _build(self, i):
        if self.int_rows is not None:
            u, v, key, osm_way, source_u, source_v, direction = self.int_rows[i].tolist()
        else:
            u, v, key, osm_way, source_u, source_v, direction = (self.ints[name].get(i) for name in self.INTS)
        text, shared = self.text, self.shared
        return self.edge_type(
            u, v, key, self.length[i].item(), self.geometry(i), text['identifier'].get(i),
            text['source_segment'].get(i), osm_way, shared['highway'].get(i), shared['name'].get(i),
            shared['access_basis'].get(i), shared['ambiguities'].get(i), self.tags[self.tag_codes[i]],
            source_u, source_v, direction, bool(self.endpoint_only[i]))

    def __iter__(self):
        # A full pass (startup work) builds edges without filling the cache meant for route searches.
        for i in range(self.size):
            edge = self._cache.get(i)
            yield edge if edge is not None else self._build(i)

    # -- Vectorised access for startup work ----------------------------------------------------------

    def geometry(self, i):
        special = self.special_geometries.get(i, self)
        if special is not self:
            return special
        return shapely.linestrings(self.coords[self.coord_offsets[i]:self.coord_offsets[i + 1]])

    def column(self, name):
        """All values of a numeric field, in edge order."""
        if name == 'length':
            return self.length
        if name == 'endpoint_only':
            return self.endpoint_only
        return self.ints[name].values()

    def identifier(self, i):
        return self.text['identifier'].get(i)

    def coordinates(self):
        """What ``shapely.get_coordinates([e.geometry for e in edges], return_index=True)`` returns."""
        counts = np.diff(self.coord_offsets)
        rows = np.repeat(np.arange(self.size), counts)
        if not self.special_geometries:
            return self.coords, rows
        parts, part_rows = [self.coords], [rows]
        for i, geometry in self.special_geometries.items():
            extra = shapely.get_coordinates(geometry)
            parts.append(extra)
            part_rows.append(np.full(len(extra), i, dtype=rows.dtype))
        coords, rows = np.concatenate(parts), np.concatenate(part_rows)
        order = np.argsort(rows, kind='stable')
        return coords[order], rows[order]

    def key_index(self):
        """``{(u, v, key): index}`` for every edge, without one dict entry per edge."""
        u, v, key = (self.ints[name] for name in ('u', 'v', 'key'))
        if any(column.objects is not None for column in (u, v, key)):
            return {(e.u, e.v, e.key): i for i, e in enumerate(self)}
        index = EdgeKeyIndex(*(np.ascontiguousarray(column.array) for column in (u, v, key)))
        return index if index.sorted else {(e.u, e.v, e.key): i for i, e in enumerate(self)}


class EdgeKeyIndex(Mapping):
    """Edge index by ``(u, v, key)``; the router stores edges sorted that way."""

    def __init__(self, u, v, key):
        self.u, self.v, self.key = u, v, key
        order = np.lexsort((key, v, u))
        self.sorted = bool(np.array_equal(order, np.arange(len(u))) and strictly_increasing_triples(u, v, key))
        self.recent = _Recent()

    def __getitem__(self, triple):
        found = self.recent.get(triple)
        if found is not None:
            return found
        try:
            u, v, key = triple
            lo = int(np.searchsorted(self.u, u, side='left'))
            hi = int(np.searchsorted(self.u, u, side='right'))
        except (TypeError, ValueError, OverflowError):
            raise KeyError(triple) from None
        for i in range(lo, hi):
            if self.v[i] == v and self.key[i] == key:
                return self.recent.put(triple, i)
        raise KeyError(triple)

    def __len__(self):
        return len(self.u)

    def __iter__(self):
        yield from zip(self.u.tolist(), self.v.tolist(), self.key.tolist(), strict=True)


def strictly_increasing_triples(u, v, key):
    if len(u) < 2:
        return True
    same_u = u[1:] == u[:-1]
    same_uv = same_u & (v[1:] == v[:-1])
    return bool(np.all((u[1:] > u[:-1]) | (same_u & (v[1:] > v[:-1])) | (same_uv & (key[1:] > key[:-1]))))


class PairIndex(Mapping):
    """``{(row a, row b): value}`` for node-row pairs, as sorted arrays."""

    def __init__(self, keys, values, n):
        keys, values = np.asarray(keys, dtype=np.int64), np.asarray(values, dtype=np.int64)
        order = np.argsort(keys, kind='stable')
        self.keys, self.values, self.n = keys[order], values[order], int(n)
        if len(self.keys) > 1 and not np.all(np.diff(self.keys) > 0):
            raise ValueError('Duplicate node pair in cycling pair index')
        self.recent = _Recent()

    @classmethod
    def from_dict(cls, pairs, n):
        """From ``{a * n + b: value}``."""
        keys = np.fromiter(pairs.keys(), dtype=np.int64, count=len(pairs))
        values = np.fromiter(pairs.values(), dtype=np.int64, count=len(pairs))
        return cls(keys, values, n)

    def _position(self, pair):
        try:
            a, b = pair
            a, b = operator.index(a), operator.index(b)
        except (TypeError, ValueError):
            raise KeyError(pair) from None
        if not (0 <= a < self.n and 0 <= b < self.n):
            raise KeyError(pair)
        key = a * self.n + b
        i = int(np.searchsorted(self.keys, key))
        if i == len(self.keys) or self.keys[i] != key:
            raise KeyError(pair)
        return i

    def __getitem__(self, pair):
        found = self.recent.get(pair)
        if found is not None:
            return found
        return self.recent.put(pair, int(self.values[self._position(pair)]))

    def __contains__(self, pair):
        try:
            self._position(pair)
        except KeyError:
            return False
        return True

    def __len__(self):
        return len(self.keys)

    def __iter__(self):
        for key in self.keys.tolist():
            yield divmod(key, self.n)

    def items(self):
        return [(divmod(key, self.n), value) for key, value in zip(self.keys.tolist(), self.values.tolist(), strict=True)]

    def rows(self, dtype=np.int32):
        return (self.keys // self.n).astype(dtype)

    def cols(self, dtype=np.int32):
        return (self.keys % self.n).astype(dtype)


class NodeIds(Sequence):
    """Sorted OSM node ids; items are plain Python ints, like the tuple they replace."""

    def __init__(self, ids):
        self.array = ids

    def __len__(self):
        return len(self.array)

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self.array[i].tolist())
        return int(self.array[i])

    def __iter__(self):
        return iter(self.array.tolist())

    def __contains__(self, node):
        try:
            i = int(np.searchsorted(self.array, node))
        except (TypeError, ValueError, OverflowError):
            return False
        return i < len(self.array) and self.array[i] == node


class NodeIndex(Mapping):
    """``{node id: row}`` over the sorted ids, without one dict entry per node."""

    def __init__(self, ids):
        self.ids = ids
        self.recent = _Recent()

    def __getitem__(self, node):
        found = self.recent.get(node)
        if found is not None:
            return found
        try:
            key = operator.index(node)
            i = int(np.searchsorted(self.ids, key))
        except (TypeError, ValueError, OverflowError):
            raise KeyError(node) from None
        if i == len(self.ids) or self.ids[i] != key:
            raise KeyError(node)
        return self.recent.put(node, i)

    def __len__(self):
        return len(self.ids)

    def __iter__(self):
        return iter(self.ids.tolist())

    def rows(self, nodes):
        """Rows of many node ids at once; every id must be present."""
        nodes = np.asarray(nodes)
        rows = np.searchsorted(self.ids, nodes)
        if len(nodes) and (np.any(rows >= len(self.ids)) or np.any(self.ids[np.minimum(rows, len(self.ids) - 1)] != nodes)):
            raise KeyError('node not in cycling graph')
        return rows


class NodeAttributes(Mapping):
    """Each node's attribute dict. Coordinates come from ``lnglat``; the other attributes (174
    distinct combinations across ~190,000 KWC nodes) are stored once each."""

    def __init__(self, index, lnglat, attributes):
        self.index, self.lnglat = index, lnglat
        self.recent = _Recent()
        self.templates, self.codes, self.own = [], np.empty(len(lnglat), dtype=np.int32), {}
        seen = {}
        for row, attrs in enumerate(attributes):
            x, y = lnglat[row]
            # Keep the exact original dict when x/y aren't the stored floats (never expected).
            if attrs.get('x') != x or attrs.get('y') != y or type(attrs.get('x')) is not float or type(attrs.get('y')) is not float:
                self.own[row] = attrs
                self.codes[row] = -1
                continue
            template = tuple((k, None if k in ('x', 'y') else v) for k, v in attrs.items())
            try:
                code = seen.get(template)
                if code is None:
                    code = seen[template] = len(self.templates)
                    self.templates.append(template)
            except TypeError:  # an unhashable attribute value
                self.own[row] = attrs
                code = -1
            self.codes[row] = code

    def __getitem__(self, node):
        found = self.recent.get(node)
        if found is not None:
            return found
        row = self.index[node]
        code = self.codes[row]
        if code < 0:
            return self.own[row]
        x, y = self.lnglat[row].tolist()
        return self.recent.put(node, {k: (x if k == 'x' else y if k == 'y' else v) for k, v in self.templates[code]})

    @classmethod
    def from_templates(cls, index, lnglat, templates, codes):
        """From templates built while streaming (every node had float x/y and hashable attributes)."""
        attributes = cls.__new__(cls)
        attributes.index, attributes.lnglat, attributes.recent = index, lnglat, _Recent()
        attributes.templates, attributes.codes, attributes.own = templates, codes, {}
        return attributes

    def __len__(self):
        return len(self.lnglat)

    def __iter__(self):
        return iter(self.index)


# -- Streaming construction from the runtime derivative ---------------------------------------------

class Unsupported(Exception):
    """A value the streaming reader can't store exactly; the record-by-record reader is used instead."""


GEOMETRY_CHUNK = 16_384
GATHER_CHUNK = 65_536


def _simple_lines(geometries):
    """Plain 2D LineStrings with at least two points: rebuilt exactly from their coordinates."""
    present = np.array([g is not None and isinstance(g, shapely.Geometry) for g in geometries], dtype=bool)
    simple = np.zeros(len(geometries), dtype=bool)
    if present.any():
        candidates = geometries[present]
        simple[present] = ((shapely.get_type_id(candidates) == 1) & (shapely.get_coordinate_dimension(candidates) == 2)
                           & (shapely.get_num_coordinates(candidates) >= 2) & ~shapely.has_m(candidates))
    return simple


class StreamedNodes:
    """Node records, one at a time: ids and coordinates in arrays, other attributes as shared templates."""

    def __init__(self):
        self.ids, self.x, self.y, self.codes = array('q'), array('d'), array('d'), array('i')
        self.templates, self.seen = [], {}

    def __len__(self):
        return len(self.ids)

    def add(self, node, attributes):
        if type(node) is not int or type(attributes) is not dict:
            raise Unsupported
        x, y = attributes.get('x'), attributes.get('y')
        if type(x) is not float or type(y) is not float or x != x or y != y:
            raise Unsupported
        template = tuple((k, None if k in ('x', 'y') else v) for k, v in attributes.items())
        try:
            code = self.seen.get(template)
        except TypeError:
            raise Unsupported from None
        if code is None:
            code = self.seen[template] = len(self.templates)
            self.templates.append(template)
        try:
            self.ids.append(node)
        except OverflowError:
            raise Unsupported from None
        self.x.append(x)
        self.y.append(y)
        self.codes.append(code)

    def sorted(self):
        """(ids, lnglat, template codes) in id order; Unsupported if an id repeats."""
        ids = np.frombuffer(self.ids, dtype=np.int64)
        order = np.argsort(ids, kind='stable')
        ids = ids[order]
        if len(ids) > 1 and not np.all(np.diff(ids) > 0):
            raise Unsupported
        lnglat = np.column_stack([np.frombuffer(self.x, dtype=np.float64)[order],
                                  np.frombuffer(self.y, dtype=np.float64)[order]])
        return ids, lnglat, np.frombuffer(self.codes, dtype=np.int32)[order].copy()


class StreamedEdges:
    """Edge records, one at a time, straight into arrays: no per-edge objects outlive their line."""

    def __init__(self, tag_count):
        self.tag_count = tag_count
        self.ints = {name: array('q') for name in EdgeTable.INTS}
        self.length, self.endpoint, self.tag_codes = array('d'), bytearray(), array('i')
        self.text = {name: (bytearray(), array('q', [0])) for name in EdgeTable.TEXT}
        self.shared = {name: ({}, [], array('i')) for name in EdgeTable.SHARED}
        self.pending, self.coord_parts, self.counts, self.special = [], [], array('q'), {}

    def __len__(self):
        return len(self.length)

    def add(self, u, v, key, data):
        """The fields CyclingRouter compiles, checked to be exactly storable before anything is stored."""
        try:
            ints = (u, v, key, data['osmid'], data['source_u'], data['source_v'], data['cycling_direction'])
            length, wkb, tag = data['length'], data['geometry'], data['osm_tags']
            texts = (data['cycling_edge_id'], data['source_segment_id'])
            shared = (data.get('highway', 'unknown'), data.get('name'), data['access_basis'], tuple(data['ambiguities']))
            endpoint = data['access_scope'] == 'endpoint'
        except (KeyError, TypeError):
            raise Unsupported from None
        if (any(type(value) is not int or not INT64.min <= value <= INT64.max for value in ints)
                or type(length) not in (float, int) or type(wkb) is not str or type(tag) is not int
                or not 0 <= tag < self.tag_count or any(type(text) is not str for text in texts)):
            raise Unsupported
        keys = []
        for value in shared:
            try:
                hash((type(value), value))
            except TypeError:
                raise Unsupported from None
            keys.append((type(value), value))
        for name, value in zip(EdgeTable.INTS, ints, strict=True):
            self.ints[name].append(value)
        self.length.append(float(length))
        self.endpoint.append(1 if endpoint else 0)
        self.tag_codes.append(tag)
        for name, text in zip(EdgeTable.TEXT, texts, strict=True):
            buffer, offsets = self.text[name]
            encoded = text.encode('utf-8')
            buffer.extend(encoded)
            offsets.append(offsets[-1] + len(encoded))
        for name, value, value_key in zip(EdgeTable.SHARED, shared, keys, strict=True):
            seen, values, codes = self.shared[name]
            code = seen.get(value_key)
            if code is None:
                code = seen[value_key] = len(values)
                values.append(value)
            codes.append(code)
        self.pending.append(wkb)
        if len(self.pending) >= GEOMETRY_CHUNK:
            self._flush()

    def _flush(self):
        if not self.pending:
            return
        try:
            geometries = shapely.from_wkb(np.array(self.pending, dtype=object))
        except Exception:  # noqa: BLE001 - the record-by-record reader reports it as before
            raise Unsupported from None
        start = len(self.counts)
        simple = _simple_lines(geometries)
        counts = np.zeros(len(geometries), dtype=np.int64)
        if simple.any():
            counts[simple] = shapely.get_num_coordinates(geometries[simple])
            self.coord_parts.append(shapely.get_coordinates(geometries[simple]))
        self.counts.extend(counts.tolist())
        for j in np.flatnonzero(~simple):
            self.special[start + int(j)] = geometries[j]
        self.pending = []

    def table(self, order):
        """The columns with the edges in ``order``, and each edge's tag code (before way pooling)."""
        self._flush()
        n = len(order)
        inverse = np.empty(n, dtype=np.int64)
        inverse[order] = np.arange(n)
        ints = {name: np.frombuffer(values, dtype=np.int64)[order] for name, values in self.ints.items()}
        length = np.frombuffer(self.length, dtype=np.float64)[order]
        endpoint = np.frombuffer(self.endpoint, dtype=np.uint8)[order].astype(bool)
        text = {name: _gather_text(bytes(buffer), np.frombuffer(offsets, dtype=np.int64), order)
                for name, (buffer, offsets) in self.text.items()}
        shared = {name: (values, np.frombuffer(codes, dtype=np.int32)[order].copy())
                  for name, (_, values, codes) in self.shared.items()}
        counts = np.frombuffer(self.counts, dtype=np.int64)
        starts = np.zeros(n + 1, dtype=np.int64)
        np.cumsum(counts, out=starts[1:])
        coords = np.concatenate(self.coord_parts) if self.coord_parts else np.empty((0, 2))
        new_counts = counts[order]
        offsets = np.zeros(n + 1, dtype=np.int64)
        np.cumsum(new_counts, out=offsets[1:])
        rows = np.repeat(starts[:-1][order] - offsets[:-1], new_counts) + np.arange(offsets[-1])
        coords = coords[rows]
        special = {int(inverse[i]): geometry for i, geometry in self.special.items()}
        tag_codes = np.frombuffer(self.tag_codes, dtype=np.int32)[order].copy()
        return ints, length, endpoint, text, shared, coords, offsets, special, tag_codes


def _gather_text(buffer, offsets, order):
    """The packed strings reordered, in bounded chunks (no per-string objects)."""
    data = np.frombuffer(buffer, dtype=np.uint8)
    lengths = np.diff(offsets)[order]
    starts = offsets[:-1][order]
    new_offsets = np.zeros(len(order) + 1, dtype=np.int64)
    np.cumsum(lengths, out=new_offsets[1:])
    out = bytearray()
    for a in range(0, len(order), GATHER_CHUNK):
        b = min(a + GATHER_CHUNK, len(order))
        index = np.repeat(starts[a:b] - (new_offsets[a:b] - new_offsets[a]), lengths[a:b]) + \
            np.arange(new_offsets[b] - new_offsets[a])
        out.extend(data[index].tobytes())
    return bytes(out), new_offsets


def pool_tags(ways, codes, tags):
    """The router's per-way tag pooling, over codes: each edge's final tag dict code and the distinct list."""
    final, final_codes, code_of, by_way = [], np.empty(len(codes), dtype=np.int32), {}, {}
    for i, (way, code) in enumerate(zip(ways.tolist(), codes.tolist(), strict=True)):
        edge_tags = tags[code]
        pooled = by_way.setdefault(way, edge_tags)
        if pooled == edge_tags:
            edge_tags = pooled
        final_code = code_of.get(id(edge_tags))
        if final_code is None:
            final_code = code_of[id(edge_tags)] = len(final)
            final.append(edge_tags)
        final_codes[i] = final_code
    return final, final_codes
