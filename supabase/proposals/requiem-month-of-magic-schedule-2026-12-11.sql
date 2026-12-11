-- Reviewed WPN correction: 22 exact source IDs, same dates and venue.
-- Reverse: restore noon on these same occurrence IDs only if they still
-- carry this correction and a later source revision has not superseded it.
do $repair$
declare
  matched integer;
  changed integer;
  expected_changes integer;
begin
  create temporary table requiem_schedule_fix on commit drop as
  select eo.id, o.occurrence_date, eo.start_time as prior_time, b.upstream_event_id
  from public.event_source_bindings b
  join public.event_observations o using (source_family, upstream_event_id)
  join public.event_occurrences eo on eo.id = b.occurrence_id
  join public.event_series es on es.id = eo.series_id
  where b.source_family = 'wpn'
    and b.upstream_event_id in (
      select n::text from generate_series(12455297, 12455318) n
    )
    and b.observation_id = o.id
    and b.series_id = es.id
    and es.venue_id = 'requiem-coffee-tea-and-fantasy'
    and o.venue_id = es.venue_id
    and es.title = 'Month of Magic (Free Packs!)'
    and o.normalized_title_key = 'month of magic'
    and o.source_status = 'SCHEDULED'
    and o.source_url = 'https://locator.wizards.com/event/' || b.upstream_event_id
    and eo.occurrence_status = 'confirmed'
    and eo.occurrence_date = date '2026-12-10' + (b.upstream_event_id::integer - 12455297)
    and o.occurrence_date = eo.occurrence_date
    and eo.start_time in (time '12:00', time '18:00')
    and eo.end_time is null and o.end_time is null
    and o.start_time = time '18:00'
    and (o.source_native_payload->>'scheduledStartTime')::timestamptz
        at time zone 'America/Los_Angeles' = eo.occurrence_date + time '18:00'
    and not exists (
      select 1 from public.event_source_bindings other
      where other.occurrence_id = eo.id and other.id <> b.id
    )
    and not exists (
      select 1 from public.event_occurrences target
      where target.series_id = eo.series_id and target.occurrence_date = eo.occurrence_date
        and target.start_time = time '18:00' and target.id <> eo.id
    );
  select count(*), count(*) filter (where prior_time = time '12:00')
    into matched, expected_changes from requiem_schedule_fix;
  if matched <> 22 or expected_changes not in (0, 22) then
    raise exception 'Unexpected Requiem evidence or mixed apply state: % matched, % at noon', matched, expected_changes;
  end if;

  update public.event_occurrences eo set start_time = time '18:00', updated_at = now()
  from requiem_schedule_fix r
  where eo.id = r.id and eo.occurrence_date = r.occurrence_date
    and eo.start_time = r.prior_time and r.prior_time = time '12:00';
  get diagnostics changed = row_count;
  if changed <> expected_changes then
    raise exception 'Requiem occurrences changed concurrently';
  end if;

  update public.coordination_items ci
  set status = 'completed', disposition = 'completed', disposition_at = now(),
      completed_at = now(), updated_at = now(),
      disposition_reason = 'Verified the exact Wizards listing and corrected the start to 6 PM Pacific; the listing date and venue were unchanged.'
  from requiem_schedule_fix r
  where ci.deduplication_key in (
    'event-lifecycle:wpn:' || r.upstream_event_id || ':schedule_changed_review',
    'event-lifecycle:wpn:' || r.upstream_event_id || ':title_changed_review'
  )
    and ci.related_entity_id = r.id
    and ci.status not in ('completed', 'rejected', 'superseded');
end
$repair$;
