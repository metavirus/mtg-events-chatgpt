-- Run only in a disposable PostgreSQL database.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create function public.normalize_event_identity_text(text) returns text
language sql immutable as $$ select lower($1) $$;
create table public.event_observations (
  id uuid primary key, source_family text, upstream_event_id text, source_status text,
  occurrence_date date, start_time time, end_time time, venue_id text,
  normalized_title_key text, source_timezone text, source_url text, extraction_confidence text,
  observed_at timestamptz default now(), created_at timestamptz default now()
);
create table public.event_source_bindings (
  id uuid primary key, source_family text, upstream_event_id text, occurrence_id text,
  observation_id uuid, match_confidence text, last_verified_at timestamptz, updated_at timestamptz
);
create table public.event_occurrences (
  id text primary key, series_id text, occurrence_status text, occurrence_date date,
  start_time time, end_time time, updated_at timestamptz,
  unique (series_id, occurrence_date, start_time)
);
create table public.event_series (id text primary key, venue_id text, title text);
create table public.coordination_items (
  deduplication_key text, status text, disposition text, disposition_at timestamptz,
  completed_at timestamptz, disposition_reason text, updated_at timestamptz
);
\ir ../supabase/migrations/20260812145922_auto_apply_safe_bound_event_schedule_moves.sql
\ir ../supabase/migrations/20261211171655_capture_verified_wpn_schedule_moves.sql

insert into public.event_series values ('series', 'venue', 'Fixture Draft');
insert into public.event_occurrences values ('occur','series','confirmed','2026-12-12','18:00',null,null);
insert into public.event_source_bindings values
  ('00000000-0000-4000-8000-000000000001','wpn','1234','occur',null,'exact',null,null);
insert into public.event_observations values
  ('00000000-0000-4000-8000-000000000002','wpn','1234','SCHEDULED','2026-12-12','19:00',null,
    'venue','fixture draft','America/Los_Angeles','https://locator.wizards.com/event/1234','exact');

do $$
begin
  if (select start_time from public.event_occurrences where id='occur') <> time '19:00'
     or (select count(*) from podhop_internal.verified_wpn_schedule_moves) <> 1
     or not exists (
       select 1 from podhop_internal.verified_wpn_schedule_moves
       where occurrence_id='occur' and wpn_event_id='1234'
         and before_start='2026-12-13T02:00:00Z' and after_start='2026-12-13T03:00:00Z'
     ) then raise exception 'Canonical move and exact evidence did not land together'; end if;
  if has_schema_privilege('anon','podhop_internal','USAGE')
     or has_schema_privilege('authenticated','podhop_internal','USAGE')
     or has_table_privilege('anon','podhop_internal.verified_wpn_schedule_moves','SELECT')
     or has_table_privilege('authenticated','podhop_internal.verified_wpn_schedule_moves','SELECT')
     then raise exception 'Browser role can access private schedule evidence'; end if;
end $$;

-- Re-observing the same slot cannot produce a second record.
update public.event_observations set start_time='19:00';
do $$ begin
  if (select count(*) from podhop_internal.verified_wpn_schedule_moves) <> 1
    then raise exception 'Repeated source created another revision'; end if;
end $$;

-- A collision protects the calendar, then a clean correction proceeds.
insert into public.event_occurrences values ('collision','series','confirmed','2026-12-12','20:00',null,null);
update public.event_observations set start_time='20:00';
do $$ begin
  if (select count(*) from podhop_internal.verified_wpn_schedule_moves) <> 1
    then raise exception 'A colliding target created verified evidence'; end if;
end $$;

savepoint before_correction;
update public.event_observations set start_time='21:00';
do $$ begin
  if not exists (
    select 1 from podhop_internal.verified_wpn_schedule_moves
    where revision > 1 and before_start='2026-12-13T03:00:00Z' and after_start='2026-12-13T05:00:00Z'
  ) then raise exception 'later correction did not create an ordered revision'; end if;
end $$;
rollback to before_correction;
do $$ begin
  if (select start_time from public.event_occurrences where id='occur') <> time '19:00'
     or (select count(*) from podhop_internal.verified_wpn_schedule_moves) <> 1
     then raise exception 'Evidence survived rollback of the canonical change'; end if;
end $$;

-- Missing time evidence must not disable the normal survey write.
update public.event_observations set start_time=null;
do $$ begin
  if (select start_time from public.event_occurrences where id='occur') is not null
     or (select count(*) from podhop_internal.verified_wpn_schedule_moves) <> 1
     then raise exception 'Missing time changed normal behavior or created an action'; end if;
end $$;
rollback;
