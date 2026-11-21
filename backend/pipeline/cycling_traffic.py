"""Explicit acquisition of official KWC traffic/road observations; no routing calls."""
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import UTC, datetime

from pipeline.cycling import arcgis_json, check_layer, object_id_field
from pipeline.cycling_audit import source_index, write_json
from pipeline.cycling_infrastructure import read_page, wgs84_geometry
from safepath.config import RAW_DIR
from safepath.cycling_attributes import OBSERVATIONS, traffic_value

RAW = RAW_DIR / 'cycling_traffic'
SOURCES = {
    'kitchener': dict(
        organization='City of Kitchener', dataset='Traffic Volumes',
        url='https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Traffic_Volumes/FeatureServer/0',
        item='426089c5166c4f8f8f4000acb2fef840', owner='KitchenerGIS',
        count='AADT', year='AADT_YEAR', name='STREET', road_id='ROADSEGMENTID',
        road_class='CARTO_CLASS', flow='FLOW_DIRECTION', speed='SPEED_LIMIT', status=None,
        licence='https://www.kitchener.ca/en/city-services/open-data.aspx',
        definitions='https://app2.kitchener.ca/appdocs/GISImages/GIS_Web_External/GIS_Metadata_Open_Data/Roads.html'),
    'waterloo': dict(
        organization='City of Waterloo', dataset='Roads',
        url='https://services.arcgis.com/ZpeBVw5o1kjit7LT/arcgis/rest/services/Roads/FeatureServer/0',
        item='a474a35db60a49e394c63878192aa6a0', owner='OpenData_Waterloo',
        count='AADT', year='AADT_DATE', name='STREET_NAME', road_id='SEGMENT_ID',
        road_class='CARTO_CLASS', flow='FLOW_DIRECTION', speed='SPEED_ZONE', status='STATUS_PHYSICAL',
        licence='https://data.waterloo.ca/pages/open-data-licence', definitions='https://data.waterloo.ca/'),
    'cambridge': dict(
        organization='City of Cambridge', dataset='Traffic Counts',
        url='https://maps.cambridge.ca/arcgispub03/rest/services/OpenData3/MapServer/3',
        item=None, owner=None, count='AADT', year=None, name='STREET_NAME', road_id='ROADSEGMENTID',
        road_class='TR_ROAD_CLASS', flow=None, speed='SPEED_ZONE', status='STATUS',
        licence='https://maps.cambridge.ca/images/opendata/Open%20data%20licence.pdf',
        definitions='https://geohub.cambridge.ca/'),
    'region': dict(
        organization='Region of Waterloo', dataset='Roads (AADT_2022)',
        url='https://utility.arcgis.com/usrsvcs/servers/ab85e142e5de445aa75a678b049048dd/rest/services/OpenData/OpenData/MapServer/2',
        item='ab85e142e5de445aa75a678b049048dd', owner='RegionOfWaterloo',
        count='AADT', year=None, name='FullStreetName', road_id='RMWID',
        road_class='CartoClass', flow='FlowDirection', speed='SpeedZone', status='LifeStatus',
        licence='https://www.regionofwaterloo.ca/government-and-council/transparency-and-accountability/open-data/',
        definitions='https://www.arcgis.com/home/item.html?id=ab85e142e5de445aa75a678b049048dd'),
}


def capture(spec, page_size=100):
    """Page an authoritative ID snapshot and reconcile count/IDs/revision afterwards."""
    if page_size < 1:
        raise ValueError('page_size must be positive')
    required = {spec['count'], spec['name'], spec['road_id']}
    before = check_layer(spec['url'], required)
    if spec['dataset'] == SOURCES['region']['dataset'] and not any(
            f['name'] == 'AADT' and f.get('alias') == 'AADT_2022' for f in before['fields']):
        raise ValueError('Regional AADT year alias changed; re-verify its definition')
    oid = object_id_field(before)
    count, ids = source_index(spec['url'], oid)
    records, diagnostics = [], {}
    ordered = sorted(ids)
    # Existing ArcGIS GET utility: keep ID batches below proxy/URL length limits.
    size = min(page_size, before['maxRecordCount'], 100)
    for offset in range(0, count, size):
        batch = ordered[offset:offset + size]
        page = arcgis_json(spec['url'] + '/query', objectIds=','.join(map(str, batch)),
                           outFields='*', returnGeometry='true', returnZ='false', returnM='false')
        features, epsg = read_page(page, oid, set(batch), diagnostics)
        records.extend(dict(feature=features[i], epsg=epsg) for i in batch)
    after_count, after_ids = source_index(spec['url'], oid)
    after = check_layer(spec['url'], required)
    if (count != after_count or ids != after_ids or before['fields'] != after['fields']
            or before.get('editingInfo') != after.get('editingInfo')):
        raise ValueError('Traffic source changed during capture; retry')
    item = arcgis_json('https://www.arcgis.com/sharing/rest/content/items/' + spec['item']) if spec['item'] else None
    if item and item.get('owner', '').lower() != spec['owner'].lower():
        raise ValueError('Source owner changed; re-verify official provenance')
    return dict(spec=spec, captured_at=datetime.now(UTC).isoformat(), metadata=before, item=item,
                object_id_field=oid, count=count, records=records, diagnostics=diagnostics,
                snapshot_limitation='Count, ID and available revision reconciliation; not an atomic snapshot')


def observation_year(value, field=None):
    if value is None or isinstance(value, bool):
        return None
    try:
        if field and field.endswith('_DATE'):
            year = datetime.fromtimestamp(float(value) / 1000, UTC).year
        else:
            year = int(str(value).strip())
        return year if 1900 <= year <= datetime.now(UTC).year else None
    except (ValueError, TypeError, OSError, OverflowError):
        return None


def normalize(key, spec, record, oid):
    feature = record['feature']
    attrs = feature['attributes']
    geometry = wgs84_geometry(feature.get('geometry'), record['epsg'])
    count = traffic_value(attrs.get(spec['count']))
    kind = str(attrs.get('AADT_TYPE') or 'aadt').strip().lower()
    estimated = 'estimat' in kind
    verified = kind in ('aadt', '24 hr aadt') and not estimated
    count_type = 'aadt' if verified else 'estimated_aadt' if estimated else 'other_count'
    year = observation_year(attrs.get(spec['year']), spec['year']) if spec['year'] else 2022 if key == 'region' else None
    flow = str(attrs.get(spec['flow'], '') if spec['flow'] else '').lower().replace('-', '')
    semantics = {'twoway': 'bidirectional_road_total', 'fromto': 'forward', 'tofrom': 'reverse'}.get(flow, 'unknown')
    status = str(attrs.get(spec['status']) or '').strip().lower() if spec['status'] else ''
    active = status in ('', 'active', 'built', 'existing', 'in service')
    return dict(id=f"{key}:{attrs[oid]}", source_key=key, source_organization=spec['organization'],
                source_dataset=spec['dataset'], source_url=spec['url'], source_record_id=attrs[oid],
                road_id=attrs.get(spec['road_id']), road_name=attrs.get(spec['name']),
                road_class_raw=attrs.get(spec['road_class']), value=count, raw_value=attrs.get(spec['count']),
                count_type=count_type, verified_aadt=verified and count is not None,
                units='vehicles/day' if verified or estimated else 'unknown',
                # An official AADT field verifies type, not how the value was collected.
                measurement_status='estimated' if estimated else 'observed' if kind == '24 hr aadt' else 'method_unknown',
                observation_year=year, observation_date_raw=attrs.get(spec['year']) if spec['year'] else None,
                directional_coverage=semantics, directional_basis='road flow field; observation-level directions not supplied',
                active=active, geometry=geometry, crs='EPSG:4326',
                speed_raw=attrs.get(spec['speed']), speed_kmh=None,
                speed_quality='units_or_current_field_definition_not_verified',
                divided=str(attrs.get('DividedRoad') or attrs.get('MEDIAN') or '').lower() not in ('', 'no', 'n', 'none'),
                level=None, quality='valid' if count is not None else 'missing_or_invalid_count', raw_attributes=attrs)


def deduplicate(observations):
    result = {}
    for observation in observations:
        identifier = observation['id']
        if identifier in result and result[identifier] != observation:
            raise ValueError(f'Conflicting traffic observation {identifier}')
        result[identifier] = observation
    return [result[key] for key in sorted(result)]


def acquire(*, refresh=False, raw_dir=RAW, output=OBSERVATIONS):
    sources, observations = {}, []
    for key, spec in SOURCES.items():
        path = raw_dir / (key + '.json')
        try:
            if refresh or not path.exists():
                snapshot = capture(spec)
                write_json(path, snapshot)
            else:
                snapshot = json.loads(path.read_text(encoding='utf-8'))
                critical = ('url', 'item', 'owner', 'count', 'year', 'name', 'road_id', 'road_class', 'flow', 'speed', 'status')
                if any(snapshot['spec'].get(field) != spec.get(field) for field in critical):
                    raise ValueError('Cached source configuration changed; run acquire --refresh')
            normalized, rejected = [], []
            for record in snapshot['records']:
                try:
                    normalized.append(normalize(key, spec, record, snapshot['object_id_field']))
                except (ValueError, TypeError, KeyError) as exc:
                    rejected.append(dict(record_id=record['feature'].get('attributes', {}).get(snapshot['object_id_field']),
                                         reason=str(exc)))
            observations.extend(normalized)
            sources[key] = dict(status='acquired', source=spec, captured_at=snapshot['captured_at'],
                                records=snapshot['count'], valid_geometry_records=len(normalized), rejected=rejected,
                                numeric_counts=sum(o['value'] is not None for o in normalized),
                                verified_aadt=sum(o['verified_aadt'] for o in normalized),
                                measurement_methods=dict(Counter(o['measurement_status'] for o in normalized)),
                                observation_years=dict(Counter(str(o['observation_year']) for o in normalized)),
                                licence_item_text=(snapshot.get('item') or {}).get('licenseInfo'),
                                licensing_reference=spec['licence'])
        except (OSError, ValueError, KeyError) as exc:
            sources[key] = dict(status='unavailable', source=spec, error=str(exc))
    result = dict(schema_version=1, acquired_at=datetime.now(UTC).isoformat(), sources=sources,
                  observations=deduplicate(observations))
    write_json(output, result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh', action='store_true', help='explicitly download new official snapshots')
    args = parser.parse_args()
    result = acquire(refresh=args.refresh)
    print(json.dumps(dict(sources=result['sources'], observation_records=len(result['observations'])), indent=2))


if __name__ == '__main__':
    main()
