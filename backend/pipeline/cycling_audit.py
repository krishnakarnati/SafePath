"""Full, read-only municipal cycling capture, ID reconciliation, validation and audit reports.

Run from backend: uv run --locked python -m pipeline.cycling_audit
No database connection, graph building or road-edge matching is performed.
"""
import argparse
import hashlib
import json
import logging
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
import shapely
from pyproj import Transformer
from pyproj.exceptions import ProjError
from shapely.geometry import shape

from pipeline.cycling import LAYERS, arcgis_json, check_layer, object_id_field
from pipeline.cycling_infrastructure import (
    MUNICIPALITIES,
    classify,
    fetch_records,
    validate_records,
    wgs84_geometry,
)
from safepath.config import PROCESSED_DIR, RAW_DIR

ROOT = Path(__file__).resolve().parents[2]
CAMBRIDGE_ITEM = '423bf24abf76441cad8a1f4b8b982ede'
ITEMS = {'waterloo': '416741dbcb40451899b84ca7e10a80ee', 'cambridge': CAMBRIDGE_ITEM}
logger = logging.getLogger(__name__)


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + '\n', encoding='utf-8')
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def source_index(url: str, oid: str):
    count = arcgis_json(url + '/query', where='1=1', returnCountOnly='true').get('count')
    index = arcgis_json(url + '/query', where='1=1', returnIdsOnly='true')
    ids = index.get('objectIds')
    if (type(count) is not int or count < 0 or index.get('objectIdFieldName') != oid
            or index.get('exceededTransferLimit') or not isinstance(ids, list)
            or any(type(value) is not int for value in ids)
            or len(ids) != len(set(ids)) or len(ids) != count):
        raise ValueError('Source count and unique object-ID index do not reconcile')
    return count, set(ids)


def capture(city: str, page_size: int, max_records: int | None = None):
    """Capture all IDs, or an explicitly incomplete pilot of the lowest IDs."""
    if max_records is not None and max_records < 1:
        raise ValueError('Pilot record limit must be positive')
    url, fields = LAYERS[f'{city}_cycling']
    started = datetime.now(UTC).isoformat()
    before = check_layer(url, fields)
    oid = object_id_field(before)
    count, ids = source_index(url, oid)
    diagnostics = {}
    records = fetch_records(city, max(1, count) if max_records is None else max_records, page_size, diagnostics)
    after_count, after_ids = source_index(url, oid)
    after = check_layer(url, fields)
    fetched_ids = [record['attributes'][oid] for record, _ in records]
    expected = ids if max_records is None else set(sorted(ids)[:max_records])
    if (len(fetched_ids) != len(set(fetched_ids)) or set(fetched_ids) != expected or ids != after_ids
            or count != after_count or before.get('editingInfo') != after.get('editingInfo')
            or before.get('fields') != after.get('fields')):
        raise ValueError(f'{city}: layer changed or retrieval is incomplete; repeat the audit')
    item_id = ITEMS.get(city)
    if item_id is None:
        service = arcgis_json(url.rsplit('/', 1)[0])
        item_id = service.get('serviceItemId')
    item = arcgis_json(f'https://www.arcgis.com/sharing/rest/content/items/{item_id}') if item_id else {}
    if city == 'cambridge' and (item.get('id') != CAMBRIDGE_ITEM or item.get('owner') != 'cambridge.ca'
                               or item.get('url', '').rstrip('/').lower() != url.lower()):
        raise ValueError('Cambridge service no longer matches the verified Ontario GeoHub item')
    evidence = dict(service_url=url, item=item, metadata=before, object_id_field=oid,
                    reported_count=count, unique_fetched_object_ids=len(set(fetched_ids)),
                    id_set_sha256=hashlib.sha256(json.dumps(sorted(ids)).encode()).hexdigest(),
                    complete=max_records is None, record_limit=max_records,
                    started_at=started, finished_at=datetime.now(UTC).isoformat(),
                    snapshot_limitation='Counts and IDs reconciled before/after; not an atomic server snapshot.',
                    edit_revision_available=before.get('editingInfo') is not None, **diagnostics)
    return records, evidence


def lifecycle(value):
    label = value.strip().casefold() if isinstance(value, str) else ''
    return {'active': 'active', 'in service': 'active', 'existing': 'active',
            'planned': 'planned', 'proposed': 'proposed', 'under construction': 'under_construction',
            'retired': 'retired', 'removed': 'removed', 'inactive': 'inactive'}.get(label, 'unknown')


def audit(city: str, records, evidence):
    features, legacy = validate_records(city, records)
    attrs = [record['attributes'] for record, _ in records]
    oid = evidence['object_id_field']
    id_field, category_field, status_field = MUNICIPALITIES[city]
    groups = defaultdict(list)
    for record, _ in records:
        key = record['attributes'].get(id_field)
        if (type(key) is int and key >= 0) or isinstance(key, str) and key.strip():
            groups[str(key)].append(record)
    duplicate_assets = [dict(value=key, occurrences=len(group), object_ids=[r['attributes'][oid] for r in group],
                             distinct_raw_geometries=len({json.dumps(r.get('geometry'), sort_keys=True) for r in group}))
                        for key, group in sorted(groups.items()) if len(group) > 1]
    rejected = []
    valid_ids = {f['properties']['arcgis_object_id'] for f in features}
    for record, epsg in records:
        if record['attributes'][oid] not in valid_ids:
            try:
                wgs84_geometry(record.get('geometry'), epsg)
            except (ValueError, ProjError, OverflowError) as exc:
                rejected.append(dict(object_id=record['attributes'][oid], reason=str(exc)))
    for feature in features:
        feature['properties']['normalized_status'] = lifecycle(feature['properties']['status'])
        feature['properties']['is_physically_protected'] = None
    geometry = [shape(f['geometry']) for f in features]
    extent = shapely.total_bounds(geometry).tolist() if geometry else None
    field_names = [f['name'] for f in evidence['metadata']['fields'] if f['type'] != 'esriFieldTypeGeometry']
    stats = dict(legacy, total_available=evidence['reported_count'], complete=evidence['complete'],
                 unique_object_ids=len({a[oid] for a in attrs}),
                 duplicate_object_id_rows=len(attrs) - len({a[oid] for a in attrs}),
                 municipal_asset_field=id_field, category_field=category_field, status_field=status_field,
                 unique_nonmissing_asset_ids=len(groups), duplicate_asset_groups=duplicate_assets,
                 duplicate_asset_group_count=len(duplicate_assets),
                 asset_identifier_stability='Uniqueness measured in this capture only; future stability is not proven.',
                 raw_statuses=dict(Counter(str(a.get(status_field)) for a in attrs)),
                 normalized_categories_all_records=dict(Counter(classify(city, a)['normalized_category'] for a in attrs)),
                 normalized_statuses=dict(Counter(lifecycle(a.get(status_field)) for a in attrs)),
                 attribute_distributions={name: dict(Counter(str(a.get(name)) for a in attrs))
                                          for name in ('ASSET_TYPE', 'CATEGORY', 'SUBCATEGORY', 'TYPE', 'FEATURE_TYPE',
                                                       'OWNERSHIP', 'SURFACE_MATERIAL') if name in field_names},
                 missing_attributes={name: sum(a.get(name) is None or a.get(name) == '' for a in attrs) for name in field_names},
                 geometry_types=dict(Counter(f['geometry']['type'] for f in features)),
                 wgs84_extent=extent, rejected_records=rejected,
                 source=dict(url=evidence['service_url'], object_id_field=oid,
                             native_reference=evidence['metadata'].get('sourceSpatialReference',
                                                                      evidence['metadata'].get('extent', {}).get('spatialReference')),
                             response_limit=evidence['metadata']['maxRecordCount'],
                             supports_pagination=evidence['metadata'].get('advancedQueryCapabilities', {}).get('supportsPagination'),
                             fields=evidence['metadata']['fields'],
                             item_id=evidence['item'].get('id'), owner=evidence['item'].get('owner'),
                             attribution=evidence['item'].get('accessInformation'), licence=evidence['item'].get('licenseInfo')),
                 retrieval={k: v for k, v in evidence.items() if k not in ('item', 'metadata')})
    return features, stats


def overlaps(city_features):
    """Compare municipal geometries only, never network edges; preserve every source record."""
    project = Transformer.from_crs(4326, 26917, always_xy=True).transform
    def project_coordinates(coordinates):
        return np.column_stack(project(coordinates[:, 0], coordinates[:, 1]))

    lines = {city: [shapely.transform(shape(f['geometry']), project_coordinates) for f in features]
             for city, features in city_features.items()}
    results = {}
    cities = list(lines)
    for i, first in enumerate(cities):
        for second in cities[i + 1:]:
            if not lines[first] or not lines[second]:
                results[f'{first}/{second}'] = dict(pairs_within_5m=0, positive_length_intersection_pairs=0, pairwise_overlap_m=0)
                continue
            pairs = shapely.STRtree(lines[second]).query(lines[first], predicate='dwithin', distance=5)
            lengths = [lines[first][a].intersection(lines[second][b]).length for a, b in pairs.T]
            results[f'{first}/{second}'] = dict(pairs_within_5m=len(lengths),
                                              positive_length_intersection_pairs=sum(length > 1 for length in lengths),
                                              pairwise_overlap_m=round(sum(lengths), 2))
    return results


def markdown(report):
    lines = ['# KWC cycling infrastructure audit', '', f"Captured: {report['captured_at']} (UTC).", '',
             'Full source counts and object-ID sets were reconciled before and after retrieval.',
             'Completeness means all published IDs were retrieved, not that every real-world facility is mapped.', '']
    for city, stats in report['municipalities'].items():
        lines += [f'## {city.title()}', '', f"Source: {stats['source']['url']}", '',
                  f"Available/fetched/unique IDs: **{stats['total_available']} / {stats['fetched']} / {stats['unique_object_ids']}**.",
                  f"Valid/rejected geometry: **{stats['valid_geometries']} / {stats['invalid_geometries']}**.",
                  f"Missing/invalid municipal IDs: **{stats['missing_or_invalid_municipal_ids']}**; duplicate asset groups: **{stats['duplicate_asset_group_count']}**.", '',
                  f"Duplicate fetched object-ID rows: **{stats['duplicate_object_id_rows']}**; repeated page rows: **{len(stats['retrieval'].get('duplicate_feature_rows', []))}**.",
                  f"Native CRS: `{stats['source']['native_reference']}`; response EPSG codes: `{stats['response_epsg']}`.",
                  f"Response limit: **{stats['source']['response_limit']}**; advertised pagination: **{stats['source']['supports_pagination']}**.", '',
                  '| Original category | Count |', '|---|---:|',
                  *[f'| {key} | {value} |' for key, value in sorted(stats['raw_categories'].items())], '',
                  f"Original statuses: `{json.dumps(stats['raw_statuses'], sort_keys=True)}`.",
                  f"Normalized statuses: `{json.dumps(stats['normalized_statuses'], sort_keys=True)}`.",
                  f"Normalized categories: `{json.dumps(stats['normalized_categories'], sort_keys=True)}`.",
                  f"Geometry types: `{json.dumps(stats['geometry_types'], sort_keys=True)}`.",
                  f"WGS 84 extent [west, south, east, north]: `{stats['wgs84_extent']}`.", '',
                  '| Missing attribute (NULL or empty string) | Count |', '|---|---:|',
                  *[f'| {key} | {value} |' for key, value in stats['missing_attributes'].items() if value], '',
                  'All other inspected attributes have zero missing values. Unknown numeric sentinels are not reinterpreted as NULL.', '',
                  'Full field-null counts, duplicate groups, rejected IDs/reasons, CRS and licence metadata are in `CYCLING_AUDIT.json`.', '']
    lines += ['## Municipal overlap checks', '', 'EPSG:26917 distances; no features were removed or matched to road edges.',
              'Near pairs can be legitimate parallel/bidirectional facilities. Pairwise overlap metres are not a deduplicated network length.', '',
              '```json', json.dumps(report['municipal_overlaps'], indent=2), '```', '',
              'See `docs/CYCLING_DATA.md` for regional coverage, licensing, schema decisions and Step 2B.2 readiness limitations.', '']
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--page-size', type=int, default=100)
    parser.add_argument('--report', type=Path, default=PROCESSED_DIR / 'CYCLING_AUDIT.json')
    parser.add_argument('--markdown', type=Path, default=PROCESSED_DIR / 'CYCLING_AUDIT.md')
    parser.add_argument('--output', type=Path, default=PROCESSED_DIR / 'cycling_infrastructure_kwc.geojson')
    parser.add_argument('--raw-dir', type=Path, default=RAW_DIR / 'cycling_audit')
    args = parser.parse_args(argv)
    if args.page_size < 1:
        parser.error('--page-size must be positive')
    now = datetime.now(UTC)
    run_dir = args.raw_dir / now.strftime('%Y%m%dT%H%M%S%fZ')
    city_features, summaries = {}, {}
    try:
        for city in MUNICIPALITIES:
            records, evidence = capture(city, args.page_size)
            features, summaries[city] = audit(city, records, evidence)
            city_features[city] = features
            write_json(run_dir / f'{city}.json', dict(evidence=evidence, records=[dict(feature=r, response_epsg=e) for r, e in records]))
            logger.info('%s: %s IDs verified, %s valid geometries', city, len(records), len(features))
        report = dict(captured_at=now.isoformat(), municipalities=summaries, municipal_overlaps=overlaps(city_features),
                      raw_capture_directory=str(run_dir.relative_to(ROOT)) if run_dir.is_relative_to(ROOT) else str(run_dir))
        write_json(args.output, dict(type='FeatureCollection', features=[f for features in city_features.values() for f in features]))
        write_json(args.report, report)
        args.markdown.parent.mkdir(parents=True, exist_ok=True)
        args.markdown.write_text(markdown(report), encoding='utf-8')
    except (OSError, ValueError) as exc:
        logger.error('Audit failed; no complete audit is claimed: %s', exc)
        return 1
    return 0


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    raise SystemExit(main())
