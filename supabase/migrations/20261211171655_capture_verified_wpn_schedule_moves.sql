-- Append new verified WPN schedule transitions. No historical replay,
-- delivery grant, acknowledgement, or network call is installed here.
create schema if not exists podhop_internal;
revoke all on schema podhop_internal from public, anon, authenticated;

create table podhop_internal.verified_wpn_schedule_moves (
  revision bigint generated always as identity primary key,
  occurrence_id text not null,
  wpn_event_id text not null,
  source_url text not null,
  before_start timestamptz not null,
  after_start timestamptz not null,
  verified_at timestamptz not null default transaction_timestamp(),
  check (before_start <> after_start)
);
revoke all on table podhop_internal.verified_wpn_schedule_moves from public, anon, authenticated;
alter table podhop_internal.verified_wpn_schedule_moves enable row level security;
create index verified_wpn_moves_occurrence_revision_idx
  on podhop_internal.verified_wpn_schedule_moves (occurrence_id, revision desc);

comment on table podhop_internal.verified_wpn_schedule_moves is
  'Immutable verified schedule evidence. The owner preference, current action, and delivery receipt are checked separately.';

create or replace function public.apply_safe_bound_event_schedule_move(
  p_observation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_observation public.event_observations%rowtype;
  v_binding public.event_source_bindings%rowtype;
  v_occurrence public.event_occurrences%rowtype;
  v_series public.event_series%rowtype;
  v_before_start timestamptz;
  v_after_start timestamptz;
begin
  select * into v_observation
  from public.event_observations
  where id = p_observation_id;

  if not found
    or coalesce(v_observation.source_status, '') <> 'SCHEDULED'
    or v_observation.occurrence_date is null
  then
    return false;
  end if;

  select * into v_binding
  from public.event_source_bindings
  where source_family = v_observation.source_family
    and upstream_event_id = v_observation.upstream_event_id;

  if not found or v_binding.occurrence_id is null then
    return false;
  end if;

  select * into v_occurrence
  from public.event_occurrences
  where id = v_binding.occurrence_id
  for update;

  if not found or v_occurrence.occurrence_status not in ('confirmed', 'projected', 'at_risk') then
    return false;
  end if;

  select * into v_series
  from public.event_series
  where id = v_occurrence.series_id;

  if not found
    or v_series.venue_id is distinct from v_observation.venue_id
    or public.normalize_event_identity_text(v_series.title) is distinct from v_observation.normalized_title_key
  then
    return false;
  end if;

  if v_occurrence.occurrence_date = v_observation.occurrence_date
    and v_occurrence.start_time is not distinct from v_observation.start_time
  then
    return false;
  end if;

  if exists (
    select 1
    from public.event_occurrences target
    where target.series_id = v_occurrence.series_id
      and target.occurrence_date = v_observation.occurrence_date
      and target.start_time is not distinct from v_observation.start_time
      and target.id <> v_occurrence.id
  ) then
    return false;
  end if;

  -- Preserve both times before applying an exact confirmed WPN move.
  -- Missing clock or exact-source evidence does not change existing ingestion.
  if v_observation.source_family = 'wpn'
    and v_occurrence.occurrence_status = 'confirmed'
    and v_binding.match_confidence in ('exact', 'high')
    and v_observation.extraction_confidence in ('exact', 'high')
    and v_observation.source_timezone = 'America/Los_Angeles'
    and v_observation.upstream_event_id ~ '^[0-9]+$'
    and v_observation.source_url = 'https://locator.wizards.com/event/' || v_observation.upstream_event_id
    and v_occurrence.start_time is not null and v_observation.start_time is not null
  then
    v_before_start := (v_occurrence.occurrence_date + v_occurrence.start_time) at time zone 'America/Los_Angeles';
    v_after_start := (v_observation.occurrence_date + v_observation.start_time) at time zone 'America/Los_Angeles';
    if v_before_start <> v_after_start then
      insert into podhop_internal.verified_wpn_schedule_moves
        (occurrence_id, wpn_event_id, source_url, before_start, after_start)
      values (v_occurrence.id, v_observation.upstream_event_id, v_observation.source_url,
        v_before_start, v_after_start);
    end if;
  end if;

  update public.event_occurrences
  set occurrence_date = v_observation.occurrence_date,
      start_time = v_observation.start_time,
      end_time = coalesce(v_observation.end_time, end_time),
      updated_at = timezone('utc', now())
  where id = v_occurrence.id;

  update public.event_source_bindings
  set observation_id = v_observation.id,
      last_verified_at = timezone('utc', now()),
      updated_at = timezone('utc', now())
  where id = v_binding.id;

  update public.coordination_items
  set status = 'completed',
      disposition = 'completed',
      disposition_at = timezone('utc', now()),
      completed_at = timezone('utc', now()),
      disposition_reason = 'Automatically applied after stable source identity and an unoccupied target schedule slot were verified.',
      updated_at = timezone('utc', now())
  where deduplication_key = 'event-lifecycle:' || v_observation.source_family || ':' || v_observation.upstream_event_id || ':schedule_changed_review'
    and status not in ('completed', 'rejected', 'superseded');

  return true;
end;
$$;

revoke all on function public.apply_safe_bound_event_schedule_move(uuid) from public, anon, authenticated;
grant execute on function public.apply_safe_bound_event_schedule_move(uuid) to service_role;
