-- Historical segment-ID aliases survive feature-table replacement. A source may map to
-- multiple current segments when a street was split; NULL targets mean ambiguous/unmatched.
create table segment_id_mappings (
  id bigserial primary key,
  source_segment_id text not null,
  current_segment_id text,
  status text not null check (status in ('stable', 'mapped', 'split', 'ambiguous', 'unmatched')),
  coverage real not null check (coverage >= 0 and coverage <= 1),
  refreshed_at timestamptz not null default now()
);
create unique index segment_id_mappings_source_target_idx
  on segment_id_mappings (source_segment_id, coalesce(current_segment_id, ''));
create index segment_id_mappings_current_idx
  on segment_id_mappings (current_segment_id) where current_segment_id is not null;

comment on table segment_id_mappings is
  'Auditable historical segment IDs mapped to the current feature store; no FK so refreshes preserve history.';
comment on column segment_id_mappings.status is
  'stable/mapped are one-to-one, split is one-to-many, ambiguous/unmatched have NULL current_segment_id.';
