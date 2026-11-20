"""Explicit, conservative riding-access rules. Raw OSM tags are never rewritten.

No routing, legal certification, comfort scoring or turn restriction engine lives here.
Directions are relative to the ORIGINAL OSM way-node order, not motor-traffic order.
"""
from dataclasses import dataclass

ALLOW = {'yes', 'designated', 'official', 'permissive', 'discouraged'}
ENDPOINT_ONLY = {'destination', 'customers', 'delivery'}
DENY = {'no', 'private', 'agricultural', 'forestry',
        'permit', 'permit_required', 'use_sidepath', 'dismount'}
ROAD_DEFAULT = {'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
                'unclassified', 'residential', 'living_street', 'service', 'road'}
EXCLUDED_HIGHWAYS = {'motorway', 'motorway_link', 'construction', 'proposed', 'planned', 'abandoned',
                     'razed', 'steps', 'elevator', 'escalator', 'platform', 'raceway', 'corridor',
                     'bus_guideway', 'rest_area', 'services', 'no'}
YES = {'yes', 'true', '1'}
NO = {'no', 'false', '0'}
REVERSE = {'-1', 'reverse'}
LANES = {'lane', 'track', 'shared_lane', 'share_busway', 'opposite', 'opposite_lane', 'opposite_track'}
CONDITIONAL = {'bicycle:conditional', 'vehicle:conditional', 'access:conditional', 'oneway:conditional',
               'oneway:bicycle:conditional', 'bicycle:forward:conditional', 'bicycle:backward:conditional',
               'vehicle:forward:conditional', 'vehicle:backward:conditional',
               'access:forward:conditional', 'access:backward:conditional'}


def tag(tags, key):
    value = tags.get(key)
    return str(value).strip().lower() if value is not None else ''


@dataclass(frozen=True)
class Decision:
    directions: tuple[int, ...]
    bases: tuple[str, ...] = ()
    ambiguities: tuple[str, ...] = ()
    excluded_reason: str | None = None
    endpoint_directions: tuple[int, ...] = ()


def conditional(tags):
    return any(tags.get(key) for key in CONDITIONAL)


def permission(tags, direction, *, node=False, allow_endpoint=False):
    suffix = 'forward' if direction == 1 else 'backward'
    endpoint_basis = None
    for key in (f'bicycle:{suffix}', 'bicycle', f'vehicle:{suffix}', 'vehicle', f'access:{suffix}', 'access'):
        value = tag(tags, key)
        if not value:
            continue
        if value in ENDPOINT_ONLY:
            if not allow_endpoint:
                return False, f'{key}={value}'
            endpoint_basis = f'endpoint:{key}={value}'
            if node or key.startswith(('bicycle', 'vehicle')):
                return True, endpoint_basis
            # Destination access alone does not establish bicycle permission on a footway.
            break
        if value in DENY:
            return False, f'{key}={value}'
        if value not in ALLOW:
            return False, f'ambiguous_{key}={value}'
        # Public pedestrian/trail access does not in itself establish bicycle permission.
        if key.startswith('bicycle'):
            return True, f'{key}={value}'
        if node or key.startswith('vehicle'):
            return True, f'{key}={value}'
        break
    if node:
        if tag(tags, 'barrier') in {'wall', 'fence', 'retaining_wall', 'block'}:
            return False, 'blocking_barrier'
        return True, endpoint_basis or 'node_no_explicit_prohibition'
    highway = tag(tags, 'highway')
    if highway in ROAD_DEFAULT:
        if tag(tags, 'service') == 'private':
            return False, 'service=private'
        return True, endpoint_basis or 'public_road_default'
    if highway == 'cycleway':
        return True, endpoint_basis or 'cycleway_default'
    return False, 'ambiguous_no_bicycle_permission'


def direction_values(value):
    if value in YES:
        return (1,)
    if value in REVERSE:
        return (-1,)
    if value in NO or not value:
        return (1, -1)
    return ()


def decide(tags, start_node=None, end_node=None, *, allow_endpoint=False):
    """Return riding directions, preserving uncertainty without guessing through restrictions."""
    nodes = (start_node or {}, end_node or {})
    highway = tag(tags, 'highway')
    if not highway or highway in EXCLUDED_HIGHWAYS or tag(tags, 'area') == 'yes':
        return Decision((), excluded_reason='non_riding_highway:' + (highway or 'missing'))
    if conditional(tags) or any(conditional(node) for node in nodes):
        return Decision((), ambiguities=('conditional_restriction_unresolved',), excluded_reason='conditional_restriction_unresolved')
    flags = []
    bicycle_oneway = tag(tags, 'oneway:bicycle')
    legacy_oneway = tag(tags, 'bicycle:oneway')
    if bicycle_oneway and legacy_oneway and direction_values(bicycle_oneway) != direction_values(legacy_oneway):
        return Decision((), ambiguities=('conflicting_bicycle_oneways',), excluded_reason='conflicting_bicycle_oneways')
    override = bicycle_oneway or legacy_oneway
    general = tag(tags, 'oneway')
    value = override or general or ('yes' if tag(tags, 'junction') == 'roundabout' else '')
    directions = set(direction_values(value))
    if not directions:
        return Decision((), ambiguities=('unknown_oneway_value',), excluded_reason='unknown_oneway_value')
    if legacy_oneway:
        flags.append('legacy_bicycle_oneway')
    if not override:
        if any(tag(tags, k) in {'opposite', 'opposite_lane', 'opposite_track'}
               for k in ('cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both')):
            directions.update((1, -1))
            flags.append('legacy_contraflow_tag')
        for key in ('cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both'):
            lane_direction = tag(tags, key + ':oneway')
            if lane_direction:
                if tag(tags, key) in LANES and direction_values(lane_direction):
                    directions.update(direction_values(lane_direction))
                else:
                    flags.append('unresolved_cycle_lane_direction')
    if highway in {'footway', 'pedestrian', 'path'} and general and not override:
        flags.append('path_general_oneway_applied_conservatively')
    for node in nodes:
        if tag(node, 'barrier') and not tag(node, 'bicycle'):
            flags.append('barrier_without_bicycle_permission')
    if highway == 'service' and not any(tag(tags, k) for k in ('access', 'vehicle', 'bicycle')):
        flags.append('service_access_unspecified')
    if any(tag(tags, k) for k in ('bicycle:lanes', 'access:lanes')):
        # Unsupported lane permissions must not be treated as whole-way permission.
        return Decision((), ambiguities=('lane_access_unresolved',), excluded_reason='lane_access_unresolved')
    allowed, bases, rejected, endpoint_directions = [], [], [], []
    for direction in sorted(directions, reverse=True):
        permitted, basis = permission(tags, direction, allow_endpoint=allow_endpoint)
        for node in nodes:
            node_allowed, node_basis = permission(node, direction, node=True, allow_endpoint=allow_endpoint)
            if not node_allowed:
                permitted, basis = False, 'node:' + node_basis
            elif permitted and node_basis.startswith('endpoint:'):
                basis = 'endpoint:node:' + node_basis.removeprefix('endpoint:') + ';' + basis
        if permitted:
            allowed.append(direction)
            bases.append(basis)
            if basis.startswith('endpoint:'):
                endpoint_directions.append(direction)
        else:
            rejected.append(basis)
            if 'ambiguous_' in basis:
                flags.append(basis)
    return Decision(tuple(allowed), tuple(bases), tuple(sorted(set(flags))),
                    None if allowed else (rejected[0] if rejected else 'no_permitted_direction'),
                    tuple(endpoint_directions))
