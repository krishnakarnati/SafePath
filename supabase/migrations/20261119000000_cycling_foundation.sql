-- Step 2B.1 PREPARATION ONLY. Do not deploy before the Step 2B.2 approval/checklist.
-- Independent of all existing public walking/account/feedback tables; no data is inserted.
-- Schema is private: no anon/authenticated access or browser-facing policies.
begin;
create extension if not exists postgis;
create schema cycling;
set local search_path = cycling, public, extensions;
revoke all on schema cycling from public, anon, authenticated;
grant usage on schema cycling to service_role;

create table cycling.sources (
  source_key text primary key,
  publisher text not null,
  municipality text,
  dataset_kind text not null check (dataset_kind in ('infrastructure', 'network', 'traffic')),
  source_url text not null,
  arcgis_item_id text,
  object_id_field text,
  municipal_asset_field text,
  native_srid integer check (native_srid > 0),
  licence_url text,
  licence_verified_at timestamptz,
  attribution text,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object'),
  publication_revision text,
  identifier_stability text not null default 'unverified',
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table cycling.import_runs (
  import_id uuid primary key default gen_random_uuid(),
  source_key text not null references cycling.sources(source_key),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  reported_count bigint check (reported_count >= 0),
  fetched_count bigint check (fetched_count >= 0),
  unique_object_ids bigint check (unique_object_ids >= 0),
  valid_geometry_count bigint check (valid_geometry_count >= 0),
  rejected_geometry_count bigint check (rejected_geometry_count >= 0),
  retrieval_complete boolean not null default false,
  id_set_sha256 text,
  audit jsonb not null default '{}' check (jsonb_typeof(audit) = 'object'),
  unique (source_key, import_id),
  check (not retrieval_complete or (completed_at is not null and reported_count is not null
    and fetched_count is not null and unique_object_ids is not null
    and reported_count = fetched_count and fetched_count = unique_object_ids))
);

-- Current publication records. Object IDs are unique only within a source/publication;
-- do not mistake current uniqueness for stable identity after a municipal service republish.
-- Asset IDs are deliberately NOT unique: duplicate/missing civic IDs occur in real data.
create table cycling.infrastructure_features (
  source_key text not null references cycling.sources(source_key),
  source_record_id text not null check (length(source_record_id) > 0),
  arcgis_object_id bigint,
  municipal_asset_id text,
  raw_category text,
  normalized_category text not null default 'unknown',
  raw_status text,
  normalized_status text not null default 'unknown'
    check (normalized_status in ('active', 'planned', 'proposed', 'under_construction', 'retired', 'removed', 'inactive', 'unknown')),
  is_physically_protected boolean, -- NULL until evidence beyond a category label supports it
  road_segment_reference text,
  raw_attributes jsonb not null check (jsonb_typeof(raw_attributes) = 'object'),
  raw_geometry jsonb,             -- original Esri geometry, including rejected features
  source_spatial_reference jsonb,
  geom geometry(MultiLineString, 4326),
  geometry_status text not null check (geometry_status in ('valid', 'missing', 'rejected')),
  geometry_rejection_reason text,
  source_updated_at timestamptz,   -- NULL when the source supplies no reliable per-record date
  first_imported_at timestamptz not null default now(),
  last_imported_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  import_id uuid not null,
  primary key (source_key, source_record_id),
  unique (source_key, arcgis_object_id),
  foreign key (source_key, import_id) references cycling.import_runs(source_key, import_id),
  check ((geometry_status = 'valid' and geom is not null and not st_isempty(geom) and st_isvalid(geom))
    or (geometry_status <> 'valid' and geom is null)),
  check (geometry_status <> 'rejected' or geometry_rejection_reason is not null)
);
create index cycling_infrastructure_geom_idx on cycling.infrastructure_features using gist (geom);
create index cycling_infrastructure_asset_idx on cycling.infrastructure_features(source_key, municipal_asset_id);
create index cycling_infrastructure_road_idx on cycling.infrastructure_features(source_key, road_segment_reference);
create index cycling_infrastructure_category_idx on cycling.infrastructure_features(normalized_category, normalized_status);
create index cycling_infrastructure_import_idx on cycling.infrastructure_features(source_key, import_id);

-- Future graph builds: no graph construction or municipal-to-edge matching in Step 2B.1.
create table cycling.network_builds (
  network_id uuid primary key default gen_random_uuid(),
  source_key text not null references cycling.sources(source_key),
  built_at timestamptz not null default now(),
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object')
);
create table cycling.nodes (
  network_id uuid not null references cycling.network_builds(network_id) on delete cascade,
  osm_node_id bigint not null,
  geom geometry(Point, 4326) not null check (not st_isempty(geom) and st_isvalid(geom)),
  imported_at timestamptz not null default now(),
  primary key (network_id, osm_node_id)
);
create index cycling_nodes_geom_idx on cycling.nodes using gist (geom);

create table cycling.edges (
  network_id uuid not null references cycling.network_builds(network_id) on delete cascade,
  edge_id text not null, -- directed way + endpoints + repeatable discriminator; not OSMnx's build-local key
  from_osm_node_id bigint not null,
  to_osm_node_id bigint not null,
  osm_way_ids bigint[],
  road_class text,
  bicycle_access text,
  length_m double precision not null check (length_m > 0 and length_m < 'Infinity'::double precision),
  raw_tags jsonb not null default '{}' check (jsonb_typeof(raw_tags) = 'object'),
  geom geometry(LineString, 4326) not null check (not st_isempty(geom) and st_isvalid(geom)),
  imported_at timestamptz not null default now(),
  primary key (network_id, edge_id),
  foreign key (network_id, from_osm_node_id) references cycling.nodes(network_id, osm_node_id),
  foreign key (network_id, to_osm_node_id) references cycling.nodes(network_id, osm_node_id)
);
create index cycling_edges_geom_idx on cycling.edges using gist (geom);
create index cycling_edges_from_idx on cycling.edges(network_id, from_osm_node_id);
create index cycling_edges_to_idx on cycling.edges(network_id, to_osm_node_id);
create index cycling_edges_ways_idx on cycling.edges using gin (osm_way_ids);

create table cycling.edge_infrastructure_matches (
  network_id uuid not null,
  edge_id text not null,
  source_key text not null,
  source_record_id text not null,
  match_method text not null,
  overlap_share double precision check (overlap_share between 0 and 1),
  distance_m double precision check (distance_m >= 0 and distance_m < 'Infinity'::double precision),
  confidence double precision check (confidence between 0 and 1),
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object'),
  matched_at timestamptz not null default now(),
  primary key (network_id, edge_id, source_key, source_record_id),
  foreign key (network_id, edge_id) references cycling.edges(network_id, edge_id) on delete cascade,
  foreign key (source_key, source_record_id) references cycling.infrastructure_features(source_key, source_record_id)
);
create index cycling_matches_feature_idx on cycling.edge_infrastructure_matches(source_key, source_record_id);

-- Observation-ready schema only: no traffic downloading or inserts in this step.
-- observation_key must identify an observation (including year/direction where needed), not just a road.
create table cycling.traffic_observations (
  source_key text not null references cycling.sources(source_key),
  observation_key text not null,
  road_segment_reference text,
  aadt bigint check (aadt >= 0),
  count_year smallint check (count_year between 1800 and 2200),
  flow_direction text,
  road_class text,
  raw_attributes jsonb not null default '{}' check (jsonb_typeof(raw_attributes) = 'object'),
  geom geometry(MultiLineString, 4326) check (geom is null or (not st_isempty(geom) and st_isvalid(geom))),
  observed_at timestamptz,
  imported_at timestamptz not null default now(),
  primary key (source_key, observation_key)
);
create index cycling_traffic_road_idx on cycling.traffic_observations(source_key, road_segment_reference, count_year);
create index cycling_traffic_geom_idx on cycling.traffic_observations using gist (geom);
create table cycling.edge_traffic_matches (
  network_id uuid not null,
  edge_id text not null,
  source_key text not null,
  observation_key text not null,
  match_method text not null,
  matched_at timestamptz not null default now(),
  primary key (network_id, edge_id, source_key, observation_key),
  foreign key (network_id, edge_id) references cycling.edges(network_id, edge_id) on delete cascade,
  foreign key (source_key, observation_key) references cycling.traffic_observations(source_key, observation_key)
);
create index cycling_traffic_matches_observation_idx on cycling.edge_traffic_matches(source_key, observation_key);

-- Restrict both schema privileges and row access. Backend owner connections already bypass RLS;
-- service_role is explicitly supported without relying on Supabase's BYPASSRLS attribute.
do $$
declare name text;
begin
  foreach name in array array['sources', 'import_runs', 'infrastructure_features', 'network_builds',
    'nodes', 'edges', 'edge_infrastructure_matches', 'traffic_observations', 'edge_traffic_matches']
  loop
    execute format('alter table cycling.%I enable row level security', name);
    execute format('revoke all on cycling.%I from public, anon, authenticated', name);
    execute format('grant select, insert, update, delete on cycling.%I to service_role', name);
    execute format('create policy backend_only on cycling.%I for all to service_role using (true) with check (true)', name);
  end loop;
end $$;
commit;
