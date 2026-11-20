"""Bounded-XML-memory reader for the existing OSMnx Step 3A GraphML schema.

The generic reader materializes the full XML tree (~5 GiB here). Stream nodes and
edges instead, retaining the exact graph/attribute semantics checked by the shared
Step 3A audit. This is intentionally not a general GraphML implementation.
"""
from __future__ import annotations

import ast
from contextlib import suppress
from functools import lru_cache
from xml.etree import ElementTree as ET

import networkx as nx
from shapely import from_wkt

NS = '{http://graphml.graphdrawing.org/xmlns}'
ALLOWED_TAGS = frozenset(NS + tag for tag in ('graphml', 'key', 'graph', 'node', 'edge', 'data'))
NODE_TYPES = dict(x=float, y=float, elevation=float, elevation_res=float, osmid=int, street_count=int)
EDGE_TYPES = dict(length=float, bearing=float, grade=float, grade_abs=float, speed_kph=float,
                  travel_time=float, osmid=int, source_u=int, source_v=int, cycling_direction=int)


def boolean(value):
    if value not in ('True', 'False'):
        raise ValueError('Invalid GraphML boolean')
    return value == 'True'


def load_graph(path):
    """Read OSMnx string attributes, numeric IDs and explicit MultiDiGraph keys.

    Repeated literal dictionaries are decoded once per distinct string, reducing
    both parse time and retained copies of identical raw way tags. No pickle/code
    evaluation or automatic network operation is involved.
    """
    graph, keys, parents = nx.MultiDiGraph(), {}, []
    graph_count = 0

    @lru_cache(maxsize=65536)
    def literal(value):
        if (value.startswith('[') and value.endswith(']')) or (value.startswith('{') and value.endswith('}')):
            with suppress(ValueError, SyntaxError):
                return ast.literal_eval(value)
        return value

    def attributes(element, target):
        result = {}
        for data in element:
            if data.tag != NS + 'data' or len(data):
                raise ValueError('Unsupported nested/default GraphML data')
            scope, name = keys[data.attrib['key']]
            if scope != target or name in result:
                raise ValueError('Duplicate or misplaced GraphML attribute')
            value = data.text or ''
            if target != 'graph':
                value = literal(value)
                types = NODE_TYPES if target == 'node' else EDGE_TYPES
                if name in types:
                    convert = types[name]
                    value = [convert(item) for item in value] if isinstance(value, list) else convert(value)
                if target == 'edge' and name in ('oneway', 'reversed'):
                    value = boolean(value)
                if name == 'geometry':
                    value = from_wkt(value)
            elif name in ('consolidated', 'simplified'):
                value = boolean(value)
            result[name] = value
        return result

    for event, element in ET.iterparse(path, events=('start', 'end')):
        if event == 'start':
            if element.tag not in ALLOWED_TAGS:
                raise ValueError('Unsupported cycling GraphML structure')
            if not parents and element.tag != NS + 'graphml':
                raise ValueError('Not a GraphML document')
            if element.tag == NS + 'graph':
                graph_count += 1
                if graph_count != 1 or element.attrib.get('edgedefault') != 'directed':
                    raise ValueError('Expected exactly one directed graph')
            if element.tag in {NS + 'hyperedge', NS + 'port', NS + 'locator'}:
                raise ValueError('Unsupported cycling GraphML structure')
            parents.append(element)
            continue
        parent = parents[-2] if len(parents) >= 2 else None
        if element.tag == NS + 'key':
            if len(element) or element.attrib.get('attr.type') != 'string' or element.attrib['id'] in keys:
                raise ValueError('Unsupported cycling GraphML key/default')
            keys[element.attrib['id']] = element.attrib['for'], element.attrib['attr.name']
        elif element.tag == NS + 'node':
            node = int(element.attrib['id'])
            if node in graph:
                raise ValueError('Duplicate cycling node ID')
            graph.add_node(node, **attributes(element, 'node'))
        elif element.tag == NS + 'edge':
            u, v, key = (int(element.attrib[name]) for name in ('source', 'target', 'id'))
            if element.attrib.get('directed', 'true') != 'true' or u not in graph or v not in graph or graph.has_edge(u, v, key):
                raise ValueError('Duplicate, undirected or dangling cycling edge')
            data = attributes(element, 'edge')
            data.pop('id', None)  # Match OSMnx's removal of extraneous GraphML IDs.
            graph.add_edge(u, v, key=key, **data)
        elif element.tag == NS + 'data' and parent is not None and parent.tag == NS + 'graph':
            scope, name = keys[element.attrib['key']]
            if scope != 'graph' or name in graph.graph or len(element):
                raise ValueError('Invalid graph metadata')
            value = element.text or ''
            graph.graph[name] = boolean(value) if name in ('consolidated', 'simplified') else value
        if element.tag in {NS + 'key', NS + 'node', NS + 'edge'} or (
                element.tag == NS + 'data' and parent is not None and parent.tag == NS + 'graph'):
            parent.remove(element)
            element.clear()
        parents.pop()
    if graph_count != 1:
        raise ValueError('Missing directed cycling graph')
    return graph
