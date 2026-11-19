-- Cycling ingestion runs with the existing backend database owner connection.
create schema cycling;
revoke all on schema cycling from public, anon, authenticated;

create table cycling.sources (
  source_key text primary key,
  dataset_kind text not null check (dataset_kind in ('infrastructure', 'traffic', 'network')),
  publisher text not null,
  source_url text not null,
  license_url text,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object'),
  checked_at timestamptz not null default now()
);

-- Source attributes and coordinates as returned, plus a spatially indexed WGS 84 copy.
create table cycling.municipal_features (
  source_key text not null references cycling.sources,
  source_record_id text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  geom geometry(MultiLineString, 4326),
  source_updated_at timestamptz,
  imported_at timestamptz not null default now(),
  primary key (source_key, source_record_id)
);
create index cycling_municipal_geom_idx on cycling.municipal_features using gist (geom);

create table cycling.nodes (
  osm_node_id bigint primary key,
  source_key text not null references cycling.sources,
  geom geometry(Point, 4326) not null,
  imported_at timestamptz not null default now()
);
create index cycling_nodes_geom_idx on cycling.nodes using gist (geom);

-- IDs are assigned by the future importer from source topology, independent of graph row order.
create table cycling.edges (
  edge_id text primary key,
  source_key text not null references cycling.sources,
  from_node_id bigint not null references cycling.nodes,
  to_node_id bigint not null references cycling.nodes,
  osm_way_id bigint not null,
  highway text,
  tags jsonb not null check (jsonb_typeof(tags) = 'object'),
  geom geometry(LineString, 4326) not null,
  imported_at timestamptz not null default now()
);
create index cycling_edges_from_idx on cycling.edges (from_node_id);
create index cycling_edges_to_idx on cycling.edges (to_node_id);
create index cycling_edges_way_idx on cycling.edges (osm_way_id);
create index cycling_edges_geom_idx on cycling.edges using gist (geom);

-- Multiple source records can overlap a directed edge. AADT belongs to a source observation.
create table cycling.edge_matches (
  edge_id text not null references cycling.edges,
  source_key text not null,
  source_record_id text not null,
  match_method text not null,
  matched_at timestamptz not null default now(),
  aadt integer check (aadt >= 0),
  aadt_year smallint check (aadt_year > 0),
  infrastructure_type text,
  protected boolean,
  primary key (edge_id, source_key, source_record_id),
  foreign key (source_key, source_record_id)
    references cycling.municipal_features (source_key, source_record_id)
);
create index cycling_matches_feature_idx
  on cycling.edge_matches (source_key, source_record_id);

alter table cycling.sources enable row level security;
alter table cycling.municipal_features enable row level security;
alter table cycling.nodes enable row level security;
alter table cycling.edges enable row level security;
alter table cycling.edge_matches enable row level security;
