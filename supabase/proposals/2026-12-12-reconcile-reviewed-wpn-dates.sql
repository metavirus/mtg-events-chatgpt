-- Run in a short transaction after the expired-slot migration. This correction
-- uses the same production writers but admits only the reviewed source IDs.
do $repair$
declare
  run_id constant uuid := '8fcbd697-d4f3-4d61-8916-8689c04b080b';
  d text;
  needle constant text := 'where o.ingest_run_id = p_ingest_run_id';
  outcome record;
  expected record;
  reviewed_count integer := 0;
begin
  for expected in select * from (values
    ('12323607', 'the-game-cellar', date '2026-12-12', time '13:00', 'the-game-cellar-commander-in-the-cellar-6-12-00'),
    ('12323611', 'the-game-cellar', date '2026-12-13', time '13:00', 'the-game-cellar-commander-in-the-cellar-0-12-00'),
    ('11980307', 'next-gen-games', date '2026-12-17', time '19:30', 'next-gen-legacy-thursday'),
    ('12466436', 'endless-entertainment-los-angeles', date '2026-12-12', time '17:00', null),
    ('12217124', 'collectors-lounge-cypress', date '2026-12-12', time '17:30', null),
    ('12217125', 'collectors-lounge-cypress', date '2026-12-19', time '17:30', null),
    ('12237123', 'collectors-lounge-cypress', date '2026-12-26', time '17:30', null)
  ) as checks(upstream, venue_id, day, starts, series_id)
  loop
    perform 1 from public.event_observations o
    where o.source_family = 'wpn' and o.upstream_event_id = expected.upstream
      and o.venue_id = expected.venue_id and o.occurrence_date = expected.day
      and o.start_time = expected.starts and o.ingest_run_id = run_id
      and o.reconcile_state = 'pending' and o.promotion_eligibility = 'eligible'
      and o.source_status = 'SCHEDULED'
    for update;
    if not found then raise exception 'Reviewed source changed: %', expected.upstream; end if;
    if expected.series_id is not null then
      update public.event_observations set target_series_id = expected.series_id
      where source_family = 'wpn' and upstream_event_id = expected.upstream;
    end if;
  end loop;

  select pg_get_functiondef('public.reconcile_targeted_recurring_observations(uuid,boolean)'::regprocedure) into d;
  if regexp_count(d, needle) <> 1 then raise exception 'Targeted writer changed'; end if;
  d := replace(d, 'FUNCTION public.reconcile_targeted_recurring_observations(', 'FUNCTION pg_temp.repair_reviewed_recurring(');
  if strpos(d, 'FUNCTION pg_temp.repair_reviewed_recurring(') = 0 then raise exception 'Writer not scoped'; end if;
  execute replace(d, needle, needle || $scope$ and o.source_family = 'wpn'
    and o.upstream_event_id in ('12323607','12323611','11980307')$scope$);
  for outcome in select * from pg_temp.repair_reviewed_recurring(run_id, false)
  loop
    if not outcome.wrote then raise exception 'Recurring repair did not write: %', outcome.outcome; end if;
    reviewed_count := reviewed_count + 1;
  end loop;
  if reviewed_count <> 3 then raise exception 'Expected exactly three recurring repairs'; end if;

  select pg_get_functiondef('public.reconcile_new_event_series(uuid,boolean)'::regprocedure) into d;
  if regexp_count(d, needle) <> 1 then raise exception 'New-series writer changed'; end if;
  d := replace(d, 'FUNCTION public.reconcile_new_event_series(', 'FUNCTION pg_temp.repair_reviewed_one_off(');
  if strpos(d, 'FUNCTION pg_temp.repair_reviewed_one_off(') = 0 then raise exception 'Writer not scoped'; end if;
  -- The current Saturday description lets players agree on bracket in person.
  -- End the obsolete optimized projection without moving its saved preferences
  -- or rewriting its past evidence.
  update public.event_series s set end_date = date '2026-12-11', updated_at = now()
  where s.id = 'collectors-lounge-cypress-saturday-optimized-commander-6-17'
    and s.event_status = 'active' and s.end_date is null
    and not exists (select 1 from public.event_occurrences d where d.series_id = s.id and d.occurrence_date >= date '2026-12-12');
  if not found then raise exception 'Collectors Lounge prior series changed'; end if;

  execute replace(d, needle, needle || $scope$ and o.source_family = 'wpn'
    and o.upstream_event_id in ('12466436','12217124','12217125','12237123')$scope$);
  reviewed_count := 0;
  for outcome in select * from pg_temp.repair_reviewed_one_off(run_id, false)
  loop
    if not outcome.wrote then raise exception 'New listing did not write: %', outcome.outcome; end if;
    reviewed_count := reviewed_count + 1;
  end loop;
  if reviewed_count <> 4 then raise exception 'Expected four new listings'; end if;

  -- The targeted writer attaches the WPN store source. Pin the exact listing
  -- URL as the other WPN reconciliation lanes do.
  update public.event_sources e
  set source_url = 'https://locator.wizards.com/event/' || b.upstream_event_id
  from public.event_source_bindings b
  join public.event_observations o on o.id = b.observation_id
  where b.source_family = 'wpn' and b.upstream_event_id in ('12323607','12323611','11980307','12466436','12217124','12217125','12237123')
    and e.occurrence_id = b.occurrence_id and e.source_id = o.source_id;
  get diagnostics reviewed_count = row_count;
  if reviewed_count <> 7 then raise exception 'Expected seven exact event source links'; end if;
end
$repair$;
