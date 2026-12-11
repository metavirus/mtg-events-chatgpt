-- The deployment operator binds one verified owner and provisions LOGIN
-- separately. No password, owner identity, or network destination in Git.
create role podhop_owner_actions nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;

create table podhop_internal.owner_action_binding (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null
);
alter table podhop_internal.owner_action_binding enable row level security;
revoke all on podhop_internal.owner_action_binding from public, anon, authenticated;

create function podhop_internal.poll_wpn_owner_moves()
returns table (
  revision bigint, occurrence_id text, wpn_event_id text, source_url text,
  before_start timestamptz, after_start timestamptz, verified_at timestamptz,
  id text, title text, occurrence_date date, start_time time,
  occurrence_status text, evidence_state text, saved boolean, sourced boolean
)
language sql stable security definer set search_path = ''
as $$
  select m.revision, m.occurrence_id, m.wpn_event_id, m.source_url,
    m.before_start, m.after_start, m.verified_at, o.id, e.title, o.occurrence_date,
    o.start_time, o.occurrence_status, o.evidence_state, true, true
  from podhop_internal.verified_wpn_schedule_moves m
  join public.event_occurrences o on o.id = m.occurrence_id
  join public.event_series e on e.id = o.series_id
  cross join podhop_internal.owner_action_binding owner
  where m.verified_at between now() - interval '48 hours' and now()
    and m.after_start > now()
    and least(m.before_start,m.after_start) <= now() + interval '30 days'
    and (
      (m.before_start at time zone 'America/Los_Angeles')::date <> (m.after_start at time zone 'America/Los_Angeles')::date
      or abs(extract(epoch from m.after_start - m.before_start)) >= 1800
    )
    and (o.occurrence_date + o.start_time) at time zone 'America/Los_Angeles' = m.after_start
    and o.occurrence_status in ('confirmed','moved')
    and o.evidence_state in ('single_source','corroborated')
    and not exists (
      select 1 from podhop_internal.verified_wpn_schedule_moves newer
      where newer.occurrence_id=m.occurrence_id and newer.revision>m.revision
    )
    and exists (
      select 1 from public.entity_preferences p where p.user_id=owner.owner_id
        and ((p.entity_type='event_occurrence' and p.entity_id=o.id
              and (p.is_favorite or p.planning_state='interested'))
          or (p.entity_type='event_series' and p.entity_id=o.series_id and p.is_favorite))
    )
    and not exists (
      select 1 from public.entity_preferences p where p.user_id=owner.owner_id
        and ((p.entity_type='event_occurrence' and p.entity_id=o.id)
          or (p.entity_type='event_series' and p.entity_id=o.series_id))
        and (p.visibility_preference <> 'normal' or p.rating=1 or p.planning_state='skipped')
    )
    and (
      exists(select 1 from public.event_sources s where s.occurrence_id=o.id and s.source_url=m.source_url)
      or exists (
        select 1 from public.event_source_bindings b
        join public.event_observations a on a.id=b.observation_id
        where b.occurrence_id=o.id and b.source_family='wpn' and b.upstream_event_id=m.wpn_event_id
          and b.match_confidence in ('high','exact')
          and a.extraction_confidence in ('high','exact') and a.source_url=m.source_url
      )
    )
  order by m.revision;
$$;
revoke all on function podhop_internal.poll_wpn_owner_moves() from public, anon, authenticated;
grant usage on schema podhop_internal to podhop_owner_actions;
grant execute on function podhop_internal.poll_wpn_owner_moves() to podhop_owner_actions;
