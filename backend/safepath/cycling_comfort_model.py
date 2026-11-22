"""Transparent cycling estimates, separate from original graph lengths/access.

Municipal associations without directional evidence receive no confirmed benefit.
OSM facility evidence is explicitly separate from municipal match coverage.
"""
from __future__ import annotations

import math

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from .cycling_attributes import road_class


class CyclingPreferences(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    traffic_avoidance: StrictInt = Field(default=60, ge=0, le=100)
    infrastructure_preference: StrictInt = Field(default=75, ge=0, le=100)
    high_speed_avoidance: StrictInt = Field(default=60, ge=0, le=100)
    residential_preference: StrictInt = Field(default=50, ge=0, le=100)
    lighting: StrictInt = Field(default=60, ge=0, le=100)
    businesses: StrictInt = Field(default=25, ge=0, le=100)
    route_directness: StrictInt = Field(default=50, ge=0, le=100)


class CyclingComfortPolicy(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True, allow_inf_nan=False)
    cycling_speed_kmh: float = Field(default=15, ge=1, le=40)
    connector_speed_mps: float = Field(default=1.4, ge=.1, le=5)
    balanced_weight: float = Field(default=1, ge=0, le=10)
    comfort_weight: float = Field(default=3, ge=0, le=20)
    balanced_max_detour_ratio: float = Field(default=.30, ge=0, le=1)
    comfort_max_detour_ratio: float = Field(default=.60, ge=0, le=1)
    balanced_max_extra_s: float = Field(default=600, ge=0, le=1800)
    comfort_max_extra_s: float = Field(default=900, ge=0, le=1800)

    @model_validator(mode='after')
    def ordered(self):
        if (self.balanced_weight > self.comfort_weight or
                self.balanced_max_detour_ratio > self.comfort_max_detour_ratio or
                self.balanced_max_extra_s > self.comfort_max_extra_s):
            raise ValueError('Balanced must not have stronger weights or larger detour allowances than comfort')
        return self


DEFAULT_POLICY = CyclingComfortPolicy()
QUALITY = dict(protected_bike_lane=1.0, cycle_track=.95, buffered_bike_lane=.65,
               painted_bike_lane=.45, multi_use_path=.75, other_bicycle_facility=.25, shared_roadway=.15)
DEDICATED = {'protected_bike_lane', 'cycle_track', 'multi_use_path'}
MAJOR = {'motorway', 'trunk', 'primary', 'secondary'}
# These are stress proxies, never invented AADT or km/h observations.
TRAFFIC_PROXY = dict(motorway=1, trunk=.95, primary=.85, secondary=.7, tertiary=.5,
                     unclassified=.45, residential=.25, living_street=.1, service=.3,
                     cycleway=.05, path=.1, footway=.1, pedestrian=.1, track=.25)
SPEED_PROXY = dict(motorway=1, trunk=1, primary=.8, secondary=.65, tertiary=.4,
                   unclassified=.4, residential=.25, living_street=.05, service=.2,
                   cycleway=.05, path=.05, footway=.05, pedestrian=.05, track=.2)


def clamp(value):
    return max(0.0, min(1.0, value))


def municipal_coverage(infrastructure, *, base_quality=0.):
    """Integrate verified intervals once, rejecting contradictory covered portions."""
    if infrastructure.get('status') != 'matched':
        return 0., 0., 0.
    length = infrastructure.get('projected_edge_length_m', 0)
    if not isinstance(length, (int, float)) or not math.isfinite(length) or length <= 0:
        return 0., 0., 0.
    relationships = []
    for match in infrastructure.get('matches', []):
        if (match.get('confidence') != 'conservative_geometry' or match.get('reason') is not None or
                match.get('directional_applicability') not in ('forward', 'reverse', 'bidirectional') or
                not match.get('direction_evidence') or match.get('category') not in QUALITY):
            continue
        for a, b in match.get('intervals_m', []):
            if not (math.isfinite(a) and math.isfinite(b)):
                continue
            a, b = max(0, a), min(length, b)
            if b > a:
                relationships.append((a, b, match['category']))
    points = sorted({p for a, b, _ in relationships for p in (a, b)})
    covered, dedicated, quality = 0., 0., 0.
    for a, b in zip(points, points[1:]):
        categories = {category for start, end, category in relationships if start < b and end > a}
        if len(categories) != 1:
            continue
        category = next(iter(categories))
        covered += b - a
        quality += (b - a) * max(0, QUALITY[category] - base_quality)
        if category in DEDICATED:
            dedicated += b - a
    return clamp(covered / length), clamp(dedicated / length), clamp(quality / length)


def osm_road_facility(edge):
    """Supported on-road facility for this ORIGINAL-way direction, in right-driving KWC.

    Explicit side tags (including no/separate) override both/generic tags. Side
    oneway overrides permit bidirectional or contraflow facilities without changing
    the graph's legal riding directions. Unknown direction values earn no benefit.
    """
    tags = edge.osm_tags

    def tag(key):
        return str(tags.get(key, '')).strip().lower()

    general = tag('oneway') or ('yes' if tag('junction') == 'roundabout' else '')
    motor_direction = 1 if general in ('yes', 'true', '1') else -1 if general in ('-1', 'reverse') else None
    best_quality, best_dedicated = 0., False
    for side, default_direction in (('right', 1), ('left', -1)):
        key = next((key for key in (f'cycleway:{side}', 'cycleway:both', 'cycleway') if key in tags), None)
        if key is None:
            continue
        value = tag(key)
        direction_key = next((key for key in (f'cycleway:{side}:oneway', 'cycleway:both:oneway', 'cycleway:oneway')
                              if key in tags), None)
        if direction_key:
            raw = tag(direction_key)
            directions = ((1,) if raw in ('yes', 'true', '1') else (-1,) if raw in ('-1', 'reverse') else
                          (1, -1) if raw in ('no', 'false', '0') else ())
        elif value in ('opposite_lane', 'opposite_track'):
            directions = (-motor_direction,) if motor_direction is not None else ()
        else:
            directions = (motor_direction if motor_direction is not None else default_direction,)
        if edge.direction not in directions:
            continue
        quality = {'lane': .45, 'opposite_lane': .45, 'track': .95, 'opposite_track': .95,
                   'protected_lane': 1., 'shared_lane': .15, 'share_busway': .15}.get(value, 0.)
        dedicated = value in ('track', 'opposite_track', 'protected_lane')
        if value in ('lane', 'opposite_lane'):
            buffer_key = next((k for k in (f'cycleway:{side}:buffer', 'cycleway:both:buffer', 'cycleway:buffer')
                               if k in tags), None)
            buffer = tag(buffer_key) if buffer_key else ''
            try:
                buffered = math.isfinite(float(buffer)) and float(buffer) > 0
            except ValueError:
                buffered = buffer in ('yes', 'true')
            if buffered:
                quality = .65
        if quality > best_quality:
            best_quality, best_dedicated = quality, dedicated
    return best_quality, best_dedicated


def edge_components(edge, road, infrastructure):
    """Reusable exact-edge components; no preference-specific or routing state."""
    classification = road.get('road_classification') or road_class(edge.highway)
    category = classification.get('category')
    road_known = category is not None and classification.get('status') == 'known'
    speed = road.get('speed_limit', {}).get('kmh')
    speed_known = type(speed) in (float, int) and math.isfinite(speed) and 0 < speed <= 200
    aadt = road.get('aadt')
    aadt_known = (road.get('aadt_type_verified') is True and bool(road.get('aadt_source')) and
                  type(aadt) in (float, int) and math.isfinite(aadt) and aadt >= 0)
    # Physical OSM cycleways and explicitly bicycle-permitted paths are independent
    # evidence. Legal riding direction has already been validated by the graph.
    bicycle = str(edge.osm_tags.get('bicycle', '')).lower()
    osm_dedicated = category == 'cycleway'
    osm_path = category in ('path', 'footway', 'pedestrian') and bicycle in ('yes', 'designated', 'official')
    road_quality, road_dedicated = osm_road_facility(edge)
    osm_fraction = float(osm_dedicated or osm_path or road_quality > 0)
    osm_quality = max(.95 if osm_dedicated else .75 if osm_path else 0, road_quality)
    municipal, municipal_dedicated, municipal_increment = municipal_coverage(infrastructure, base_quality=osm_quality)
    covered = max(municipal, osm_fraction)
    dedicated = max(municipal_dedicated, float(osm_dedicated or osm_path or road_dedicated))
    quality = clamp(osm_quality + municipal_increment)
    # Unknown facility coverage carries a disclosed conservative penalty,
    # not the claim that the edge has no infrastructure.
    infrastructure_penalty = clamp(1 - quality)
    shielding = 1 - .85 * dedicated
    traffic = clamp(aadt / 20000) if aadt_known else TRAFFIC_PROXY.get(category, .6)
    speed_penalty = clamp((speed - 30) / 50) if speed_known else SPEED_PROXY.get(category, .6)
    residential = (0 if category in ('living_street', 'residential') else .15 if category == 'service' else
                   .05 if osm_dedicated or osm_path else .4 if category == 'tertiary' else .7 if category in MAJOR else .5)
    uncertain = max(0, infrastructure.get('coverage_fraction', 0) - municipal)
    return dict(traffic=traffic * shielding, high_speed=speed_penalty * shielding,
                residential=residential * shielding, infrastructure=infrastructure_penalty,
                infrastructure_fraction=covered, protected_dedicated_fraction=dedicated,
                municipal_fraction=municipal, uncertain_municipal_fraction=clamp(uncertain),
                osm_fraction=osm_fraction, major=float(category in MAJOR), road_known=float(road_known),
                speed_known=float(speed_known), aadt_known=float(aadt_known),
                measured_aadt=float(aadt_known and road.get('aadt_measurement_verified') is True),
                aadt_value=float(aadt) if aadt_known else 0., posted_kmh=float(speed) if speed_known else 0.,
                municipal_ambiguous=float(bool(infrastructure.get('ambiguous'))))


def stress_components(components, preferences):
    """Works on scalars or NumPy arrays; correlated motor exposures use max, not sum."""
    import numpy as np

    p = preferences
    environment = np.maximum.reduce([components['traffic'] * p.traffic_avoidance / 100,
                                     components['high_speed'] * p.high_speed_avoidance / 100,
                                     components['residential'] * p.residential_preference / 100])
    return .6 * environment + .4 * components['infrastructure'] * p.infrastructure_preference / 100
