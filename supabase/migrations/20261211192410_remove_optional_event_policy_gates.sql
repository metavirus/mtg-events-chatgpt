-- Optional play details are evidence, not publication or identity requirements.
-- Rewrite the effective definitions, not historical copies; fail rather than
-- replace a function that has drifted. CREATE OR REPLACE preserves grants.
do $migration$
declare
  v record;
  procedure_id regprocedure;
  current_body text;
  ddl text;
  original_ddl text;
begin
  for v in select * from (values
    ('annotate_wpn_event_observation_attention(uuid)', '9828929a8952dee10f4ab4352f940847', 'attention'),
    ('promote_event_ingest_run(uuid,text,boolean)', '50d19976d18bfdae8fa930e4420d944c', 'promote'),
    ('reconcile_event_ingest_run(uuid,uuid[],boolean)', '1d3616c010adc28cb2662926d339e545', 'hidden'),
    ('reconcile_new_event_series(uuid,boolean)', 'e2a9cbce23072e55bc33e132eef5c8c5', 'families'),
    ('reconcile_targeted_recurring_observations(uuid,boolean)', 'efb3b6d1bc49e7cae4487e06dccb5a1c', 'hidden'),
    ('stage_community_event_observation(text,text,text,text,text,text,text,date,time without time zone,text,text,text,text,time without time zone,numeric,text,text,text,text,text,text,text,boolean,uuid)', '515cbbd448ce2bce6940201f6682513a', 'stage'),
    ('stage_official_event_observation(text,text,text,text,text,text,date,time without time zone,text,text,text,text,time without time zone,numeric,text,text,text,text,text,text,text,boolean,uuid)', 'a02cfbb41e6d6a5036a9f34b99b92f95', 'stage')
  ) as f(signature, expected_body_hash, operation)
  loop
    procedure_id := to_regprocedure('public.' || v.signature);
    select prosrc, pg_get_functiondef(oid) into current_body, original_ddl
    from pg_proc where oid = procedure_id;
    if md5(current_body) is distinct from v.expected_body_hash then
      raise exception 'Unexpected definition for % (body hash %)', v.signature, md5(current_body);
    end if;
    ddl := original_ddl;

    case v.operation
      when 'stage' then
        ddl := regexp_replace(ddl, E'\nbegin\n', E'\nbegin\n  p_proxy_policy := coalesce(p_proxy_policy, ''unspecified'');\n');
      when 'attention' then
        ddl := replace(ddl, E'\n      and coalesce(o.proxy_policy, ''unspecified'') <> ''prohibited''', '');
      when 'promote' then
        ddl := regexp_replace(ddl, $pattern$o\.proxy_policy = 'prohibited'\s+or exists$pattern$, 'exists', 'g');
      when 'hidden' then
        ddl := replace(ddl, ' or o.proxy_policy = ''prohibited'' as ', ' as ');
      when 'families' then
        ddl := replace(ddl, ' or o.proxy_policy = ''prohibited'' as ', ' as ');
        ddl := regexp_replace(ddl, E'\n      count\\(distinct coalesce\\(e\\.(proxy_policy|bracket), ''''\\)\\) as (proxy|bracket)_count,', '', 'g');
        ddl := regexp_replace(ddl, E'\n      and f\\.(proxy|bracket)_count = 1', '', 'g');
        ddl := replace(ddl, 'min(e.bracket) as bracket', $replacement$case
        when count(distinct nullif(nullif(btrim(e.bracket), ''), 'unspecified')) = 1
        then min(nullif(nullif(btrim(e.bracket), ''), 'unspecified'))
      end as bracket$replacement$);
        ddl := regexp_replace(ddl, $pattern$count\(distinct coalesce\(e\.(format|event_type|product_or_set_id), ''\)\)$pattern$, $replacement$count(distinct nullif(nullif(nullif(lower(btrim(e.\1)), ''), 'unknown'), 'unspecified'))$replacement$, 'g');
        ddl := replace(ddl, 'count(distinct coalesce(e.team_size, 1))', 'count(distinct e.team_size)');
        ddl := regexp_replace(ddl, $pattern$and f\.(format|event_type|product|team_size)_count = 1$pattern$, $replacement$and f.\1_count <= 1$replacement$, 'g');
        ddl := regexp_replace(ddl, $pattern$min\(e\.(format|event_type)\) as source_$pattern$, $replacement$min(e.\1) filter (where lower(btrim(e.\1)) not in ('', 'unknown', 'unspecified')) as source_$replacement$, 'g');
    end case;

    if ddl = original_ddl
       or (v.operation in ('attention', 'promote', 'hidden', 'families') and ddl ~ $pattern$o\.proxy_policy\s*=\s*'prohibited'|coalesce\(o\.proxy_policy, 'unspecified'\)\s*<>$pattern$)
       or (v.operation = 'families' and (ddl ~ 'proxy_count|bracket_count' or regexp_count(ddl, '_count <= 1') < 5))
       or (v.operation = 'stage' and strpos(ddl, 'p_proxy_policy := coalesce') = 0) then
      raise exception 'Optional metadata rewrite did not fully match %', v.signature;
    end if;
    execute ddl;
  end loop;
end
$migration$;
