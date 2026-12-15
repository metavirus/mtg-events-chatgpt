-- One write per canonical slot, not per upstream ticket. Keep every binding.
-- Patch the reviewed definitions in place (preserves owner, ACLs and search_path).
do $migration$
declare
  f record;
  ddl text;
  original text;
  slot_sql text;
  field text;
begin
  for f in select * from (values
    ('reconcile_new_event_series(uuid,boolean)', 'b76dbd11eb9edd4ec8e651e07471e745', 'c'),
    ('reconcile_event_ingest_run(uuid,uuid[],boolean)', 'a304c2359a2bc1c0ec78cba2ac56e283', 's'),
    ('reconcile_targeted_recurring_observations(uuid,boolean)', 'ef3f92c7aa203c257253771572023f66', 't'),
    ('reconcile_existing_event_lifecycle(uuid,boolean)', '7322c6c75d481a5657ab3b93b54a7378', 'lr')
  ) as spec(signature, digest, a)
  loop
    select pg_get_functiondef(oid) into strict ddl from pg_proc
      where oid=('public.' || f.signature)::regprocedure and md5(prosrc)=f.digest;
    if f.a='lr' then
      -- UPDATE FROM multiple bound observations must not pick an arbitrary price.
      original := 'from pg_temp.lifecycle_refresh lr' || chr(10) || '  where eo.id = lr.bound_occurrence_id';
      slot_sql := $q$from (
    select bound_occurrence_id,
      case when min(end_time)=max(end_time) then min(end_time) end as end_time,
      case when min(fee_amount)=max(fee_amount) then min(fee_amount) end as fee_amount,
      case when min(capacity)=max(capacity) then min(capacity) end as capacity,
      case when min(source_description)=max(source_description) then min(source_description) end as source_description
    from pg_temp.lifecycle_refresh group by bound_occurrence_id
  ) lr
  where eo.id = lr.bound_occurrence_id$q$;
    else
      if f.a='c' then
        -- Multiple prices on one day do not establish a weekly series.
        ddl := replace(ddl, 'when f.row_count > 1', 'when f.date_count > 1');
      end if;
      original := substring(ddl from 'insert into public.event_occurrences [(][^;]+  on conflict on constraint');
      slot_sql := replace(original, E'  select\n', format(
        E'  select distinct on (%1$s.series_id, %1$s.occurrence_date, %1$s.start_time)\n', f.a));
      foreach field in array array['end_time','fee_amount','capacity','source_description'] loop
        slot_sql := replace(slot_sql, f.a || '.' || field, format(
          'case when min(%1$s.%2$s) over slot = max(%1$s.%2$s) over slot then min(%1$s.%2$s) over slot end', f.a, field));
      end loop;
      slot_sql := replace(slot_sql,'  on conflict on constraint',format($q$  window slot as (partition by %1$s.series_id, %1$s.occurrence_date, %1$s.start_time)
  order by %1$s.series_id, %1$s.occurrence_date, %1$s.start_time, %1$s.source_family, %1$s.upstream_event_id
  on conflict on constraint$q$, f.a));
      ddl := replace(ddl, 'select ' || f.a || '.source_id, ', 'select distinct ' || f.a || '.source_id, ');
      if position('select distinct on' in slot_sql)=0 then raise exception 'Missing slot guard'; end if;
    end if;
    if original is null or position(original in ddl)=0 then raise exception 'Unexpected %', f.signature; end if;
    execute replace(ddl,original,slot_sql);
  end loop;
end
$migration$;
