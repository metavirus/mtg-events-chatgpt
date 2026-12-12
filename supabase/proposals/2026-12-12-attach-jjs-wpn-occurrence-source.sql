-- The earlier known-title repair bound this observation but omitted the
-- event_sources row. Copy the exact source from the verified binding.
insert into public.event_sources (source_id, occurrence_id, relationship, source_url)
select o.source_id, b.occurrence_id, 'schedule', o.source_url
from public.event_source_bindings b
join public.event_observations o on o.id = b.observation_id
join public.event_occurrences d on d.id = b.occurrence_id
where b.source_family = 'wpn' and b.upstream_event_id = '12361439'
  and o.source_id = 'src-wpn-18648' and o.venue_id = 'jjs-collectibles'
  and d.occurrence_status = 'confirmed' and d.occurrence_date = date '2026-12-12'
  and d.start_time = time '19:00'
  and o.source_url = 'https://locator.wizards.com/event/12361439'
  and not exists (select 1 from public.event_sources e
    where e.occurrence_id = b.occurrence_id and e.source_id = o.source_id)
returning occurrence_id, source_url;
