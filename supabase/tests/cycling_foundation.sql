-- Disposable PostGIS database ONLY, after applying 20261119000000_cycling_foundation.sql.
-- Execute with psql -v ON_ERROR_STOP=1 -f supabase/tests/cycling_foundation.sql.
-- All fixture changes roll back. Never use this as a production migration.
begin;
set local search_path = cycling, public, extensions;

do $$
declare table_count integer;
begin
  select count(*) into table_count from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'cycling' and c.relkind = 'r' and c.relrowsecurity;
  if table_count <> 9 then raise exception 'Expected RLS on all 9 cycling tables'; end if;
  if has_schema_privilege('anon', 'cycling', 'USAGE')
    or has_schema_privilege('authenticated', 'cycling', 'USAGE') then
    raise exception 'Browser roles must not access cycling schema';
  end if;
  if has_table_privilege('anon', 'cycling.infrastructure_features', 'SELECT')
    or has_table_privilege('authenticated', 'cycling.infrastructure_features', 'SELECT') then
    raise exception 'Browser roles must not read cycling data';
  end if;
  if not has_table_privilege('service_role', 'cycling.infrastructure_features', 'INSERT') then
    raise exception 'Backend must be able to ingest';
  end if;
end $$;

insert into cycling.sources(source_key, publisher, dataset_kind, source_url)
values ('test_city', 'Disposable fixture', 'infrastructure', 'https://example.invalid'),
       ('test_city_2', 'Disposable fixture', 'infrastructure', 'https://example.invalid'),
       ('test_graph', 'Disposable fixture', 'network', 'https://example.invalid'),
       ('test_traffic', 'Disposable fixture', 'traffic', 'https://example.invalid');

insert into cycling.import_runs(import_id, source_key, completed_at, reported_count, fetched_count,
  unique_object_ids, retrieval_complete)
values ('00000000-0000-0000-0000-000000000001', 'test_city', now(), 2, 2, 2, true),
       ('00000000-0000-0000-0000-000000000002', 'test_city_2', now(), 1, 1, 1, true);

insert into cycling.infrastructure_features(source_key, source_record_id, arcgis_object_id,
  municipal_asset_id, raw_attributes, geom, geometry_status, import_id)
values
  ('test_city', '1', 1, 'shared-civic-id', '{}',
   st_multi(st_geomfromtext('LINESTRING(-80.5 43.4,-80.49 43.41)', 4326)), 'valid',
   '00000000-0000-0000-0000-000000000001'),
  ('test_city', '2', 2, 'shared-civic-id', '{}',
   st_geomfromtext('MULTILINESTRING((-80.5 43.4,-80.49 43.41),(-80.48 43.42,-80.47 43.43))', 4326), 'valid',
   '00000000-0000-0000-0000-000000000001'),
  ('test_city_2', '1', 1, null, '{}', null, 'missing',
   '00000000-0000-0000-0000-000000000002');

-- Repeatable source-scoped upsert; a duplicate civic ID does not merge two records.
insert into cycling.infrastructure_features(source_key, source_record_id, arcgis_object_id,
  raw_attributes, geometry_status, import_id)
values ('test_city_2', '1', 1, '{"updated":true}', 'missing', '00000000-0000-0000-0000-000000000002')
on conflict (source_key, source_record_id) do update
set raw_attributes = excluded.raw_attributes, last_imported_at = now();

insert into cycling.network_builds(network_id, source_key)
values ('00000000-0000-0000-0000-000000000003', 'test_graph');
insert into cycling.nodes(network_id, osm_node_id, geom)
values ('00000000-0000-0000-0000-000000000003', 1, st_geomfromtext('POINT(-80.5 43.4)', 4326)),
       ('00000000-0000-0000-0000-000000000003', 2, st_geomfromtext('POINT(-80.49 43.41)', 4326));
insert into cycling.edges(network_id, edge_id, from_osm_node_id, to_osm_node_id, length_m, geom)
values ('00000000-0000-0000-0000-000000000003', 'way:1:1:2:0', 1, 2, 1400,
        st_geomfromtext('LINESTRING(-80.5 43.4,-80.49 43.41)', 4326)),
       ('00000000-0000-0000-0000-000000000003', 'way:1:2:1:0', 2, 1, 1400,
        st_geomfromtext('LINESTRING(-80.49 43.41,-80.5 43.4)', 4326));

insert into cycling.edge_infrastructure_matches(network_id, edge_id, source_key, source_record_id, match_method)
values ('00000000-0000-0000-0000-000000000003', 'way:1:1:2:0', 'test_city', '1', 'fixture'),
       ('00000000-0000-0000-0000-000000000003', 'way:1:1:2:0', 'test_city', '2', 'fixture'),
       ('00000000-0000-0000-0000-000000000003', 'way:1:2:1:0', 'test_city', '1', 'fixture');

insert into cycling.traffic_observations(source_key, observation_key, road_segment_reference, aadt, count_year, flow_direction)
values ('test_traffic', 'road1:2025:N', 'road1', 5000, 2025, 'N'),
       ('test_traffic', 'road1:2026:S', 'road1', null, 2026, 'S');

do $$
begin
  if (select count(*) from cycling.infrastructure_features where source_key like 'test_city%') <> 3 then
    raise exception 'Upsert must preserve source scoping and duplicate civic IDs';
  end if;
  if (select count(*) from cycling.edge_infrastructure_matches where source_key = 'test_city') <> 3 then
    raise exception 'Many-to-many matches must work';
  end if;
  if exists (select 1 from cycling.infrastructure_features where source_key like 'test_city%'
             and is_physically_protected is not null) then
    raise exception 'Protection must remain unknown by default';
  end if;
  begin
    insert into cycling.infrastructure_features(source_key, source_record_id, raw_attributes, geometry_status, import_id)
    values ('test_city', 'bad-run', '{}', 'missing', '00000000-0000-0000-0000-000000000002');
    raise exception 'Cross-source import foreign key unexpectedly accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    update cycling.traffic_observations set aadt = -1 where source_key = 'test_traffic';
    raise exception 'Negative AADT unexpectedly accepted';
  exception when check_violation then null;
  end;
  begin
    update cycling.import_runs set fetched_count = 1 where source_key = 'test_city';
    raise exception 'Incomplete capture unexpectedly marked complete';
  exception when check_violation then null;
  end;
  begin
    update cycling.infrastructure_features set geometry_status = 'valid', geom = null where source_key = 'test_city_2';
    raise exception 'Missing valid geometry unexpectedly accepted';
  exception when check_violation then null;
  end;
  begin
    update cycling.infrastructure_features set geom = st_geomfromtext('MULTILINESTRING EMPTY', 4326)
    where source_key = 'test_city';
    raise exception 'Empty valid geometry unexpectedly accepted';
  exception when check_violation then null;
  end;
end $$;

-- Catalog checks verify indexes are valid, correctly typed and usable by spatial queries.
do $$
declare index_count integer; plan json; distance_m double precision; repeat_run integer;
begin
  for repeat_run in 1..3 loop
    insert into cycling.infrastructure_features(source_key, source_record_id, arcgis_object_id,
      raw_attributes, geometry_status, import_id)
    values ('test_city_2', '1', 1, jsonb_build_object('updated', true, 'revision', repeat_run),
      'missing', '00000000-0000-0000-0000-000000000002')
    on conflict (source_key, source_record_id) do update
      set raw_attributes = excluded.raw_attributes, last_imported_at = clock_timestamp();
  end loop;
  if (select count(*) from cycling.infrastructure_features) <> 3
    or not exists (select 1 from cycling.infrastructure_features where source_key = 'test_city_2'
      and source_record_id = '1' and raw_attributes @> '{"updated":true,"revision":3}'
      and last_imported_at >= first_imported_at) then
    raise exception 'Repeated upserts must update attributes/timestamps without adding rows';
  end if;
  select count(*) into index_count from pg_index i
    join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'cycling' and i.indisvalid and i.indisready;
  if index_count <> 25 then raise exception 'Expected 25 valid/ready indexes, got %', index_count; end if;
  select count(*) into index_count from pg_class c
    join pg_namespace n on n.oid = c.relnamespace join pg_am a on a.oid = c.relam
    where n.nspname = 'cycling' and c.relkind = 'i' and a.amname = 'gist';
  if index_count <> 4 then raise exception 'Expected 4 GiST spatial indexes'; end if;
  if (select count(*) from pg_policies where schemaname = 'cycling'
       and policyname = 'backend_only' and roles = array['service_role']::name[] and cmd = 'ALL') <> 9 then
    raise exception 'Expected a backend-only policy on each table';
  end if;
  if not exists (select 1 from cycling.infrastructure_features
    where source_key = 'test_city_2' and source_record_id = '1' and raw_attributes @> '{"updated":true}') then
    raise exception 'Upsert failed to update attributes';
  end if;
  if (select st_numgeometries(geom) from cycling.infrastructure_features
       where source_key = 'test_city' and source_record_id = '2') <> 2 then
    raise exception 'Multipart geometry was not preserved';
  end if;
  if (select count(*) from cycling.infrastructure_features
    where st_intersects(geom, st_makeenvelope(-80.51, 43.39, -80.48, 43.42, 4326))) <> 2 then
    raise exception 'Spatial intersection returned unexpected results';
  end if;
  select st_length(st_transform(geom, 26917)) into distance_m from cycling.infrastructure_features
    where source_key = 'test_city' and source_record_id = '1';
  if distance_m not between 1000 and 1500 then
    raise exception 'Projected metre distance out of range: %', distance_m;
  end if;
  perform set_config('enable_seqscan', 'off', true);
  execute 'explain (format json) select * from cycling.infrastructure_features
    where geom && st_makeenvelope(-80.51, 43.39, -80.48, 43.42, 4326)' into plan;
  if position('cycling_infrastructure_geom_idx' in plan::text) = 0 then
    raise exception 'Bounding-box query did not use the GiST index: %', plan;
  end if;
  perform set_config('enable_seqscan', 'on', true);
  begin
    update cycling.infrastructure_features set normalized_status = 'invented' where source_key = 'test_city';
    raise exception 'Invalid lifecycle unexpectedly accepted';
  exception when check_violation then null;
  end;
  begin
    update cycling.infrastructure_features set geometry_status = 'rejected' where source_key = 'test_city_2';
    raise exception 'Rejected geometry without a reason unexpectedly accepted';
  exception when check_violation then null;
  end;
  begin
    update cycling.infrastructure_features set raw_attributes = '[]' where source_key = 'test_city';
    raise exception 'Non-object raw JSON unexpectedly accepted';
  exception when check_violation then null;
  end;
  begin
    update cycling.infrastructure_features set geom = st_geomfromtext('MULTILINESTRING((500000 4800000,500010 4800010))', 26917)
    where source_key = 'test_city';
    raise exception 'Incorrect SRID unexpectedly accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    update cycling.infrastructure_features set geom = st_geomfromtext('POINT(-80.5 43.4)', 4326)
    where source_key = 'test_city';
    raise exception 'Incorrect geometry type unexpectedly accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    update cycling.infrastructure_features set arcgis_object_id = 1 where source_key = 'test_city' and source_record_id = '2';
    raise exception 'Duplicate source-scoped OID unexpectedly accepted';
  exception when unique_violation then null;
  end;
  begin
    update cycling.edges set to_osm_node_id = 999 where edge_id = 'way:1:1:2:0';
    raise exception 'Orphan graph endpoint unexpectedly accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    update cycling.edge_infrastructure_matches set source_record_id = 'absent'
      where source_key = 'test_city' and source_record_id = '1' and edge_id = 'way:1:1:2:0';
    raise exception 'Orphan infrastructure match unexpectedly accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    update cycling.edges set length_m = 'NaN' where edge_id = 'way:1:1:2:0';
    raise exception 'Nonfinite edge length unexpectedly accepted';
  exception when check_violation then null;
  end;
end $$;

-- Run with this role as well: tests the explicit backend RLS policy.
set local role service_role;
do $$
begin
  if (select count(*) from cycling.infrastructure_features where source_key like 'test_city%') <> 3 then
    raise exception 'Backend RLS policy prevented fixture reads';
  end if;
  insert into cycling.sources(source_key, publisher, dataset_kind, source_url)
    values ('backend_crud_probe', 'Disposable fixture', 'infrastructure', 'https://example.invalid');
  update cycling.sources set publisher = 'Updated' where source_key = 'backend_crud_probe';
  if not found then raise exception 'Backend UPDATE failed'; end if;
  delete from cycling.sources where source_key = 'backend_crud_probe';
  if not found then raise exception 'Backend DELETE failed'; end if;
end $$;
reset role;

-- First test real browser-role ACL denial, before temporarily granting ACLs to isolate RLS.
set local role anon;
do $$
begin
  begin
    perform 1 from cycling.sources;
    raise exception 'Anonymous role unexpectedly has schema/table access';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role authenticated;
do $$
begin
  begin
    perform 1 from cycling.sources;
    raise exception 'Authenticated role unexpectedly has schema/table access';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- All grants below are rolled back. Prove RLS independently of schema/table privilege denial.
grant usage on schema cycling to anon, authenticated;
grant select, insert, update, delete on all tables in schema cycling to anon, authenticated;
set local role anon;
do $$
begin
  if exists (select 1 from cycling.sources) then raise exception 'Anonymous RLS leaked rows'; end if;
  update cycling.sources set publisher = 'Unauthorized';
  if found then raise exception 'Anonymous RLS allowed UPDATE'; end if;
  delete from cycling.sources;
  if found then raise exception 'Anonymous RLS allowed DELETE'; end if;
  begin
    insert into cycling.sources(source_key, publisher, dataset_kind, source_url)
      values ('anon_probe', 'Unauthorized', 'infrastructure', 'https://example.invalid');
    raise exception 'Anonymous RLS allowed INSERT';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role authenticated;
do $$
begin
  if exists (select 1 from cycling.sources) then raise exception 'Authenticated RLS leaked rows'; end if;
  update cycling.sources set publisher = 'Unauthorized';
  if found then raise exception 'Authenticated RLS allowed UPDATE'; end if;
  delete from cycling.sources;
  if found then raise exception 'Authenticated RLS allowed DELETE'; end if;
  begin
    insert into cycling.sources(source_key, publisher, dataset_kind, source_url)
      values ('auth_probe', 'Unauthorized', 'infrastructure', 'https://example.invalid');
    raise exception 'Authenticated RLS allowed INSERT';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
rollback;
