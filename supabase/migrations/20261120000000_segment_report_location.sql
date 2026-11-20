-- Report while walking (#57): a report can be sent from where the person is. The location is kept
-- (rounded to about 10 m) to group reports made near each other, so that reports from two people
-- steer routes away from that spot for a few hours.
-- Reports from tapping the map leave these empty. Safe to run more than once.
alter table segment_reports add column if not exists lat double precision;
alter table segment_reports add column if not exists lng double precision;
do $$
begin
  alter table segment_reports add constraint segment_reports_location_pair
    check ((lat is null) = (lng is null));
exception when duplicate_object then
  null;  -- already added by an earlier run
end $$;
create index if not exists segment_reports_created_idx on segment_reports (created_at);
