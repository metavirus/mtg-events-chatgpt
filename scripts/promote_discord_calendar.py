"""Land verified Discord planning facts without publishing raw messages."""
import hashlib
import json
import re
import sys
from datetime import date, datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from record_official_event import build_community_event_sql, build_official_event_sql
from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql, sql_literal as lit


class ReviewNeeded(Exception):
    pass


def identity(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()[:24]


def normalize(value):
    return re.sub(r"[^a-z0-9]", "", re.sub(r"\b(?:the|and)\b", "", value.lower()))


def venue_for(query, label):
    name = normalize(label)
    if not name:
        raise ReviewNeeded("Venue label is empty.")
    norm = "regexp_replace(regexp_replace(lower(name),'\\m(the|and)\\M','','g'),'[^a-z0-9]','','g')"
    rows = query(f"select id,name,address from public.venues where {norm} like {lit(name+'%')} limit 2;")
    if len(rows) != 1:
        raise ReviewNeeded("Venue name does not identify one known place.")
    return rows[0]


def resolve_store_packet(query, packet):
    """A shared server's default branch need not be the advertised venue."""
    if packet.get('entity_type') != 'venue' or packet['plan']['kind'] != 'dated':
        return packet
    label = packet['plan']['venue']
    try:
        store = venue_for(query, label)
    except ReviewNeeded:
        return packet  # Normal writer records the ambiguous label for review.
    if store['id'] == packet['community'] or normalize(label) != normalize(store['name']):
        return packet
    owners = query(f"""select entity_id from public.entity_sources
      where entity_type='venue' and source_id={lit(packet['source_id'])}
        and entity_id in ({lit(packet['community'])},{lit(store['id'])});""")
    if {row['entity_id'] for row in owners} != {store['id'],packet['community']}:
        return packet
    return dict(packet, community=store['id'], name=store['name'])


def source_link(source, kind):
    rule = r'(?:channels/\d+(?:/\d+/\d+)?|events/\d+/\d+)' if kind == 'dated' else r'channels/\d+/\d+/\d+'
    if not re.fullmatch(r'https://discord\.com/' + rule, source):
        raise ValueError("Invalid Discord source URL")
    return source


def publish_review(query, packet, reason):
    cid, url = packet['community'], packet['url']
    plan = packet['plan']
    owner_type = packet.get('entity_type', 'community')
    key = 'discord-calendar-review:'+identity(cid,packet['evidence_id'])
    # Keep only the normalized facts and evidence pointer; no private excerpt.
    query(f"""select public.submit_coordination_item(
      'automation','codex','research_finding','Review Discord play update',
      {lit(reason)}, {lit(json.dumps(plan))}::jsonb,
      {lit(json.dumps([{'url':url,'source_modality':'discord','supported_claim':'Discord planning evidence for the proposed schedule or venue.'}]))}::jsonb,
      70::smallint,'ready_for_review',{lit(owner_type)},{lit(cid)},
      p_deduplication_key := {lit(key)}
    ) as item_id, 'review' as outcome
    where not exists (select 1 from public.coordination_items where deduplication_key={lit(key)});""")


def add_source_sql(source_id, series_id, occurrence_id, url):
    return f"""insert into public.event_sources(source_id,series_id,occurrence_id,relationship,source_url)
      values ({lit(source_id)},{lit(series_id)},{lit(occurrence_id)},'evidence',{lit(url)})
      on conflict do nothing;"""


def weekly_slots(query, cid, day):
    return query(f"""select id, venue_id, title, details, format, bracket, default_start_time, recurrence->>'endTime' as end_time
      from public.event_series where community_id={lit(cid)} and event_status='active'
      and coalesce(lower(format),'')='commander' and recurrence->>'frequency'='weekly'
      and recurrence->>'dayOfWeek'={lit(str(day))} order by id limit 2;""")


def dated_matches(query, cid, plan, entity_type='community'):
    owner = 'venue_id' if entity_type == 'venue' else 'community_id'
    return query(f"""select e.id,o.id as occurrence_id from public.event_series e join public.event_occurrences o on o.series_id=e.id
      where e.{owner}={lit(cid)} and lower(btrim(e.title))=lower(btrim({lit(plan['title'])}))
      and o.occurrence_date={lit(plan['date'])}::date and o.start_time={lit(plan['start'])}::time and o.occurrence_status='confirmed' limit 2;""")


def build_writes(query, packet, today):
    cid, sid, name, url = (packet[k] for k in ('community','source_id','name','url'))
    plan = packet['plan']
    kind = plan['kind']
    source_link(url, kind)
    entity_type = packet.get('entity_type', 'community')
    if entity_type not in ('community', 'venue') or (entity_type == 'venue' and kind != 'dated'):
        raise ValueError("Unsupported Discord calendar owner")
    table = 'venues' if entity_type == 'venue' else 'communities'
    check = query(f"select c.id,s.id as source_id from public.{table} c cross join public.sources s where c.id={lit(cid)} and s.id={lit(sid)};")
    if not check:
        raise ReviewNeeded("Community or Discord source is not mapped.")
    sql = []
    if kind == 'dated':
        day = date.fromisoformat(plan['date'])
        if day < today:
            return []
        if entity_type == 'venue' and venue_for(query, plan['venue'])['id'] != cid:
            raise ReviewNeeded("The announced location differs from the mapped store.")
        prior = dated_matches(query,cid,plan,entity_type)
        if prior:
            if len(prior) != 1:
                raise ReviewNeeded("More than one existing event matches this card.")
            return [add_source_sql(sid, None, prior[0]['occurrence_id'], url)]
        event_key = identity(cid, plan['title'], plan['date'], plan['start'])
        args = dict(dry_run=False, occurrence_status='confirmed', idempotency_key=f'discord-card-{event_key}',
                    occurrence_id=f'discord-card-{event_key}',community_id=cid, physical_location=plan['venue'],
                    title=plan['title'],format=plan['format'],event_type='casual' if plan['format']=='Commander' else 'special',
                    occurrence_date=plan['date'],start_time=plan['start'],source_id='discord-calendar-'+identity(cid),
                    source_label=f'{name} Discord Events',source_url=url,source_type='eventPlatform',end_time=None,
                    entry_fee=None,details=f"Confirmed location: {plan['venue']}\nHosted by {name}.",summary=None,bracket=None,proxy_policy='unspecified',
                    attention_category=None,attention_priority=None,attention_summary=None,suggested_action=None,source_artifact_id=None)
        if entity_type == 'venue':
            args['venue_id'] = cid
            return [build_official_event_sql(SimpleNamespace(**args))]
        return [build_community_event_sql(SimpleNamespace(**args))]
    if kind == 'weekly':
        for slot in plan['slots']:
            venues = [venue_for(query,v) for v in slot['venues']]
            fixed = venues[0]['id'] if len(venues)==1 else None
            prior = weekly_slots(query,cid,slot['day'])
            if prior:
                if len(prior)!=1 or prior[0]['default_start_time'][:5]!=slot['start'] or prior[0]['end_time']!=slot['end'] or (prior[0]['venue_id'] or None)!=fixed:
                    raise ReviewNeeded("Existing weekly session differs from this post.")
                if plan.get('bracket') and prior[0]['bracket'] and prior[0]['bracket'].replace('-','/')!=plan['bracket']:
                    raise ReviewNeeded("Existing weekly bracket differs from this post.")
                if not fixed and any(normalize(v) not in normalize(prior[0]['details'] or '') for v in slot['venues']):
                    raise ReviewNeeded("Existing weekly venue options differ from this post.")
                sid_series=prior[0]['id']
            else:
                sid_series='discord-weekly-'+identity(cid,slot['day'],slot['start'])
                recurrence=json.dumps({'frequency':'weekly','dayOfWeek':slot['day'],'startTime':slot['start'],'endTime':slot['end']})
                detail='Weekly community Commander.'
                if not fixed:
                    detail='Venue varies between '+ ' and '.join(v['name'] for v in venues)+'. Check Discord for this date.'
                sql.append(f"""insert into public.event_series
                  (id,community_id,venue_id,title,format,event_type,bracket,recurrence,default_start_time,start_date,details,confidence,last_verified)
                  values ({lit(sid_series)},{lit(cid)},{lit(fixed)},{lit(name+' Casual Commander')},'Commander','casual',
                  {lit(plan.get('bracket'))},{lit(recurrence)}::jsonb,{lit(slot['start'])}::time,{lit(str(today))}::date,{lit(detail)},'high',{lit(str(today))}::date)
                  on conflict (id) do nothing;""")
            sql.append(add_source_sql(sid,sid_series,None,url))
        return sql
    if kind == 'locations':
        for item in plan['dates']:
            day = date.fromisoformat(item['date'])
            if day < today:
                continue
            venue=venue_for(query,item['venue'])
            slots=weekly_slots(query,cid,(day.weekday()+1)%7)
            if len(slots)!=1 or slots[0]['venue_id'] or normalize(item['venue']) not in normalize(slots[0]['details'] or ''):
                raise ReviewNeeded("Can't safely match the venue update to one flexible calendar session.")
            row=slots[0]
            location=', '.join(v for v in (venue['name'],venue['address']) if v)
            start=row['default_start_time']
            detail='Confirmed location: '+location+'\nVenue confirmed for this date in Discord.'
            prior=query(f"""select id,details,occurrence_status from public.event_occurrences
              where series_id={lit(row['id'])} and occurrence_date={lit(str(day))}::date and start_time={lit(start)}::time limit 2;""")
            if prior and (len(prior)!=1 or (prior[0]['details'] or '').split('\n',1)[0]!=detail.split('\n',1)[0] or prior[0]['occurrence_status']!='confirmed'):
                raise ReviewNeeded("A different dated occurrence is already recorded.")
            occurrence_id=prior[0]['id'] if prior else 'discord-location-'+identity(row['id'],str(day),start)
            sql.append(f"""insert into public.event_occurrences
              (id,series_id,occurrence_date,start_time,end_time,occurrence_status,evidence_state,details)
              values ({lit(occurrence_id)},{lit(row['id'])},{lit(str(day))}::date,{lit(start)}::time,{lit(row['end_time'])}::time,
              'confirmed','single_source',{lit(detail)})
              on conflict (id) do nothing;""")
            sql.append(add_source_sql(sid,None,occurrence_id,url))
        return sql
    raise ValueError("Unsupported Discord plan kind")


def promote(query, packet, today, receipt=None):
    packet = resolve_store_packet(query, packet)
    plan = packet['plan']
    entity_type = packet.get('entity_type', 'community')
    preexisting = dated_matches(query,packet['community'],plan,entity_type) if plan['kind']=='dated' else []
    try:
        sql = build_writes(query, packet, today)
    except ReviewNeeded as error:
        publish_review(query, packet, str(error))
        return 'review'
    if not sql:
        return 'expired'
    query('begin; set local statement_timeout = \'15s\';\n'+';\n'.join(sql)+';\ncommit;')
    if plan['kind'] == 'dated':
        dated = dated_matches(query,packet['community'],plan,entity_type)
        if len(dated) != 1:
            raise RuntimeError("No unique canonical occurrence verified after publishing")
        linked = query(f"""select 1 from public.event_sources
          where occurrence_id={lit(dated[0]['occurrence_id'])} and source_url={lit(packet['url'])} limit 1;""")
        if not linked:
            # The normalized source adapter may preserve a different source
            # row for a match; never claim receipt until this permalink exists.
            query(add_source_sql(packet['source_id'],None,dated[0]['occurrence_id'],packet['url']))
            linked = query(f"""select 1 from public.event_sources
              where occurrence_id={lit(dated[0]['occurrence_id'])} and source_url={lit(packet['url'])} limit 1;""")
        if not linked:
            raise RuntimeError("Canonical occurrence did not retain the exact Discord source")
        if receipt is not None:
            receipt.update(occurrenceId=dated[0]['occurrence_id'], created=not bool(preexisting))
    return 'saved'


def main():
    db = resolve_database_url(None)
    if not db:
        raise SystemExit('Discord calendar: database connection is unavailable')
    packet = json.load(sys.stdin)
    today = datetime.now(ZoneInfo('America/Los_Angeles')).date()
    query = lambda sql: psql_rows_or_raise(run_psql(sql, db))
    result = {}
    result['outcome'] = promote(query, packet, today, result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
