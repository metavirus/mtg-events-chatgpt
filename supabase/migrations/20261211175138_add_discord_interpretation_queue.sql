create role podhop_discord_interpreter nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create table podhop_internal.discord_interpretation_queue (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  source_url text not null check (source_url ~ '^https://discord\.com/channels/[0-9]+/[0-9]+/[0-9]+$'),
  excerpt text check (length(excerpt) between 1 and 360),
  observed_at timestamptz not null,
  entity_type text not null check (entity_type in ('community','venue')),
  entity_id text not null,
  completed_at timestamptz,
  kind text,
  failure text,
  retry_after timestamptz
);
alter table podhop_internal.discord_interpretation_queue enable row level security;
revoke all on podhop_internal.discord_interpretation_queue from public, anon, authenticated;
create index discord_interpret_pending_idx on podhop_internal.discord_interpretation_queue (observed_at,key)
  where completed_at is null;

create function podhop_internal.next_discord_interpretation()
returns table(key text,excerpt text,observed_at timestamptz)
language sql stable security definer set search_path=''
as $$
 select q.key,q.excerpt,q.observed_at
 from podhop_internal.discord_interpretation_queue q
 where q.completed_at is null and (q.retry_after is null or q.retry_after<=now())
 order by q.observed_at,q.key limit 16
$$;

create function podhop_internal.finish_discord_interpretation(p_key text,p_kind text,p_summary text)
returns boolean
language plpgsql security definer set search_path=''
as $$
declare candidate podhop_internal.discord_interpretation_queue%rowtype;
begin
  if p_kind not in ('dated_event','noteworthy_non_calendar','ambiguous_lead','routine','retry') then
    raise exception 'Invalid Discord interpretation result';
  end if;
  select * into candidate from podhop_internal.discord_interpretation_queue
  where key=p_key and completed_at is null for update;
  if not found then return false; end if;
  if p_kind='retry' then
    update podhop_internal.discord_interpretation_queue
      set retry_after=now()+interval '5 minutes',failure='Classification not confirmed; retry pending.'
      where key=p_key;
    return false;
  end if;
  if p_kind <> 'routine' then
    if p_summary is null or length(p_summary) not between 1 and 360 then
      raise exception 'Invalid Discord interpretation summary';
    end if;
    perform public.submit_coordination_item(
      'automation','codex','research_finding','Review Discord interpretation',
      p_summary, jsonb_build_object('inboxKind','discord_interpretation','kind',p_kind),
      jsonb_build_array(jsonb_build_object('url',candidate.source_url,'source_modality','discord',
        'supported_claim','Open the original announcement before acting.')),
      65::smallint,'ready_for_review',candidate.entity_type,candidate.entity_id,
      p_deduplication_key := 'discord-interpretation:'||p_key
    );
  end if;
  update podhop_internal.discord_interpretation_queue
    set completed_at=now(),kind=p_kind,excerpt=null,failure=null,retry_after=null where key=p_key;
  return true;
end $$;

revoke all on function podhop_internal.next_discord_interpretation() from public, anon, authenticated;
revoke all on function podhop_internal.finish_discord_interpretation(text,text,text) from public, anon, authenticated;
grant usage on schema podhop_internal to podhop_discord_interpreter;
grant execute on function podhop_internal.next_discord_interpretation() to podhop_discord_interpreter;
grant execute on function podhop_internal.finish_discord_interpretation(text,text,text) to podhop_discord_interpreter;
