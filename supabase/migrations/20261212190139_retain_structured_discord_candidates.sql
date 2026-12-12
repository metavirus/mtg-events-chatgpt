-- Keep the three-argument function usable for an older worker during rollout.
-- This overload is not a calendar writer and does not expose the private queue.
create function podhop_internal.finish_discord_interpretation(p_key text,p_kind text,p_summary text,p_facts jsonb)
returns boolean
language plpgsql security definer set search_path=''
as $$
declare candidate podhop_internal.discord_interpretation_queue%rowtype;
begin
  if p_facts is null or p_facts = 'null'::jsonb then
    if p_kind = 'dated_event' then
      raise exception 'Dated Discord candidate requires structured facts';
    end if;
    return podhop_internal.finish_discord_interpretation(p_key,p_kind,p_summary);
  end if;
  if p_kind is distinct from 'dated_event' or jsonb_typeof(p_facts) <> 'object' then
    raise exception 'Unexpected Discord candidate facts';
  end if;
  if not (p_facts ?& array['title','venue','start']) or p_facts - array['title','venue','start'] <> '{}'::jsonb
    or jsonb_typeof(p_facts->'title') <> 'string' or jsonb_typeof(p_facts->'venue') <> 'string'
    or jsonb_typeof(p_facts->'start') <> 'string'
    or length(btrim(p_facts->>'title')) not between 1 and 160
    or length(btrim(p_facts->>'venue')) not between 1 and 160
    or p_facts->>'start' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00-0[78]:00$'
    or coalesce(length(p_summary),0) not between 1 and 360 then
    raise exception 'Invalid Discord candidate facts';
  end if;

  select * into candidate from podhop_internal.discord_interpretation_queue
  where key=p_key and completed_at is null for update;
  if not found then return false; end if;
  if strpos(lower(candidate.excerpt),lower(p_facts->>'title')) = 0
    or strpos(lower(candidate.excerpt),lower(p_facts->>'venue')) = 0
    or (p_facts->>'start')::timestamptz <= candidate.observed_at then
    raise exception 'Discord candidate does not match retained evidence';
  end if;
  perform public.submit_coordination_item(
    'automation','codex','research_finding','Verify Discord event details',
    p_summary, jsonb_build_object('inboxKind','discord_interpretation','kind',p_kind,
      'candidateFacts',p_facts,'verification','source_required'),
    jsonb_build_array(jsonb_build_object('url',candidate.source_url,'source_modality','discord',
      'supported_claim','Compare the date, time and location with the original Discord announcement.')),
    65::smallint,'ready_for_review',candidate.entity_type,candidate.entity_id,
    p_deduplication_key := 'discord-interpretation:'||p_key
  );
  update podhop_internal.discord_interpretation_queue
    set completed_at=now(),kind=p_kind,excerpt=null,failure=null,retry_after=null where key=p_key;
  return true;
end $$;

revoke all on function podhop_internal.finish_discord_interpretation(text,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function podhop_internal.finish_discord_interpretation(text,text,text,jsonb)
  to podhop_discord_interpreter;
