-- Only actual overlapping weekly schedules can obstruct a new listing.
-- Preserve exact-title/binding and dated slot guards.
do $migration$
declare
  ddl text := pg_get_functiondef('public.reconcile_new_event_series(uuid,boolean)'::regprocedure);
  anchor text := $anchor$            and es.default_start_time is not distinct from o.start_time
        ) occupied$anchor$;
  replacement text := $replacement$            and es.default_start_time is not distinct from o.start_time
            and es.event_status = 'active'
            and (es.start_date is null or es.start_date <= o.occurrence_date)
            and (es.end_date is null or es.end_date >= o.occurrence_date)
        ) occupied$replacement$;
begin
  if (length(ddl) - length(replace(ddl, anchor, ''))) <> length(anchor) then
    raise exception 'Cannot locate the weekly occupied-slot guard uniquely';
  end if;
  execute replace(ddl, anchor, replacement);
end
$migration$;
