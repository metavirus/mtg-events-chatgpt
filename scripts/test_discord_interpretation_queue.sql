-- Disposable PostgreSQL only.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at=now(); return new; end $$;
create schema podhop_internal;
revoke all on schema podhop_internal from public, anon, authenticated;
\ir ../supabase/migrations/20260721221500_add_coordination_queue.sql
\ir ../supabase/migrations/20261211175138_add_discord_interpretation_queue.sql
\ir ../supabase/migrations/20261212190139_retain_structured_discord_candidates.sql
insert into podhop_internal.discord_interpretation_queue
  (key,source_url,excerpt,observed_at,entity_type,entity_id)
values (repeat('a',64),'https://discord.com/channels/123/456/789','Lantern Night at Example Cafe on Dec 12 at 6 PM.','2026-12-11T12:00:00Z','community','fixture'),
       (repeat('b',64),'https://discord.com/channels/123/456/790','Fixture routine chatter.',now(),'community','fixture');
set local role podhop_discord_interpreter;
do $$ begin
  if (select count(*) from podhop_internal.next_discord_interpretation())<>2
      or has_table_privilege(current_user,'podhop_internal.discord_interpretation_queue','SELECT')
      or has_table_privilege(current_user,'public.coordination_items','SELECT,INSERT,UPDATE') then
    raise exception 'Unexpected scoped interpreter access';
  end if;
  if podhop_internal.finish_discord_interpretation(repeat('a',64),'retry','') then
    raise exception 'Retry became terminal';
  end if;
  if (select count(*) from podhop_internal.next_discord_interpretation())<>1 then
    raise exception 'Retry held other items or was not deferred';
  end if;
  if not podhop_internal.finish_discord_interpretation(repeat('b',64),'routine','') then
    raise exception 'Routine item was not handled';
  end if;
end $$;
reset role;
update podhop_internal.discord_interpretation_queue set retry_after=now() where key=repeat('a',64);
set local role podhop_discord_interpreter;
do $$
declare facts jsonb := '{"title":"Lantern Night","venue":"Example Cafe","start":"2026-12-12T18:00:00-08:00"}';
begin
  if not podhop_internal.finish_discord_interpretation(repeat('a',64),'dated_event','Fixture meetup at 6 PM.',facts)
    or podhop_internal.finish_discord_interpretation(repeat('a',64),'dated_event','Duplicate',facts) then
    raise exception 'Linked result did not save once';
  end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.coordination_items where details->>'inboxKind'='discord_interpretation')<>1
    or not exists(select 1 from public.coordination_items where details->>'verification'='source_required'
      and details->'candidateFacts'->>'venue'='Example Cafe')
    or (select count(*) from public.coordination_sources where url='https://discord.com/channels/123/456/789')<>1
    or exists(select 1 from podhop_internal.discord_interpretation_queue where excerpt is not null)
    then raise exception 'Review source link, dedupe or excerpt disposal failed'; end if;
end $$;
rollback;
