-- SafePath Phase 1 schema: segment feature store, feedback, field survey, user study.
-- Phase 2 tables (profiles, preferences, private zones) are included so the data model leaves
-- room for them; they are unused until accounts ship.
--
-- The FastAPI backend connects with the database owner role and bypasses RLS. RLS is enabled
-- on every table so the public anon key can never read feedback or reports directly.

create extension if not exists postgis;

-- Feature store ---------------------------------------------------------------------------

create table build_meta (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table walk_nodes (
  idx integer primary key,               -- dense index used by the router
  osm_id bigint not null unique,
  geom geometry(Point, 4326) not null
);

create table segments (
  id text primary key,                   -- "<osm node a>-<osm node b>", a < b
  idx integer not null unique,
  u_idx integer not null references walk_nodes (idx),
  v_idx integer not null references walk_nodes (idx),
  name text,
  highway text not null,
  length_m real not null,
  lit_fraction real not null,            -- share within the lit radius of a light pole (0..1)
  help_dist_m real not null,             -- to nearest police station / hospital
  geom geometry(LineString, 4326) not null,
  built_at timestamptz not null default now()
);
create index segments_geom_idx on segments using gist (geom);

-- POIs come from OSM and the field survey only. Google Places content is never stored here;
-- google_place_id is the only Places field allowed.
create table pois (
  id text primary key,                   -- "node/123", "way/456"
  idx integer not null unique,
  kind text not null check (kind in ('business', 'bar', 'help', 'transit')),
  category text not null,
  name text,
  opening_hours text,                    -- OSM syntax, from OSM or observed by the survey
  hours_source text check (hours_source in ('osm', 'survey')),
  open_slots text,                       -- hex bitmask, 672 × 15-min slots from Monday 00:00
  google_place_id text,
  geom geometry(Point, 4326) not null
);
create index pois_geom_idx on pois using gist (geom);

create table segment_pois (
  segment_id text not null references segments (id) on delete cascade,
  poi_id text not null references pois (id) on delete cascade,
  distance_m real not null,
  primary key (segment_id, poi_id)
);

-- Light poles: City of Kitchener open data, OSM highway=street_lamp, field survey.
create table streetlights (
  id bigserial primary key,
  source text not null check (source in ('kitchener', 'osm', 'survey')),
  weight real not null default 1,
  geom geometry(Point, 4326) not null
);
create index streetlights_geom_idx on streetlights using gist (geom);

-- Field survey ------------------------------------------------------------------------------

create table survey_observations (
  id uuid primary key default gen_random_uuid(),
  observed_at timestamptz not null,
  surveyor text not null,
  kind text not null check (kind in ('lighting', 'dark_spot', 'streetlight', 'business_hours',
                                     'business_open', 'activity', 'sidewalk', 'winter')),
  rating smallint check (rating between 1 and 5),
  poi_id text,
  opening_hours text,
  notes text,
  geom geometry(Point, 4326) not null,
  created_at timestamptz not null default now()
);
create index survey_observations_geom_idx on survey_observations using gist (geom);

-- Feedback ----------------------------------------------------------------------------------
-- No origins, destinations or location history are stored.

create table route_feedback (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  request_id text,
  route_kind text not null check (route_kind in ('fastest', 'balanced', 'comfort')),
  rating smallint not null check (rating between 1 and 5),
  comment text,
  session_id text not null,
  departure_time timestamptz,
  route_metrics jsonb
);

-- Reports describe the environment or an experience, never who is there. They affect routing
-- only after several independent sessions report the same segment, and decay over time.
-- No foreign key to segments: the feature store is rebuilt on refresh and reports must survive.
create table segment_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  segment_id text not null,
  category text not null check (category in ('poor_lighting', 'few_people', 'harassment_experienced',
                                             'sidewalk_problem', 'winter_conditions', 'other')),
  observed_at timestamptz not null,
  is_night boolean not null,
  comment text,
  session_id text not null
);
create index segment_reports_segment_idx on segment_reports (segment_id, created_at);

-- User study --------------------------------------------------------------------------------

create table study_responses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  participant_id text not null,
  trip_id text not null,
  option_a text not null,
  option_b text not null,
  choice text not null check (choice in ('a', 'b')),
  reason text,
  request_id text,
  departure_time timestamptz,
  option_a_metrics jsonb,
  option_b_metrics jsonb
);

-- Phase 2: accounts, saved weights, private avoid/prefer zones -----------------------------

create table profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  weights jsonb not null default '{}',
  preset text,
  updated_at timestamptz not null default now()
);

-- Visible only to their owner. multiplier > 1 avoids, < 1 prefers (router floors it at 0.5).
create table user_zones (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  label text,
  multiplier real not null check (multiplier >= 0.5 and multiplier <= 10),
  geom geometry(Geometry, 4326) not null,
  created_at timestamptz not null default now()
);
create index user_zones_geom_idx on user_zones using gist (geom);

-- Row-level security ------------------------------------------------------------------------

alter table build_meta enable row level security;
alter table walk_nodes enable row level security;
alter table segments enable row level security;
alter table pois enable row level security;
alter table segment_pois enable row level security;
alter table streetlights enable row level security;
alter table survey_observations enable row level security;
alter table route_feedback enable row level security;
alter table segment_reports enable row level security;
alter table study_responses enable row level security;
alter table profiles enable row level security;
alter table user_preferences enable row level security;
alter table user_zones enable row level security;

create policy "own profile" on profiles for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own preferences" on user_preferences for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own zones" on user_zones for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
