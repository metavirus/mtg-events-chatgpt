create table public.podhop_wizards_run (
  github_run_id bigint not null,
  attempt integer not null,
  ingest_run_id uuid not null references public.event_ingest_runs(id),
  primary key (github_run_id, attempt)
);
alter table public.podhop_wizards_run enable row level security;
revoke all on public.podhop_wizards_run from public, anon, authenticated, podhop_owner_actions;
create function public.podhop_wizards_publication(bigint, integer)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.podhop_wizards_run g
    join public.event_ingest_runs r on r.id = g.ingest_run_id
    where g.github_run_id = $1 and g.attempt = $2
      and r.run_status = 'reconciled' and r.presentation_status = 'published'
      and r.presented_at is not null
  )
$$;
revoke all on function public.podhop_wizards_publication(bigint, integer) from public, anon, authenticated;
grant execute on function public.podhop_wizards_publication(bigint, integer) to podhop_owner_actions;
grant select, insert on public.podhop_wizards_run to service_role;
