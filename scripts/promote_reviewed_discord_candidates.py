"""Drain independently verified Discord candidates during the existing survey."""

import argparse
import json
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

from promote_discord_calendar import promote, source_link
from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql, sql_literal as lit


def packet_for(row, routes):
    url = source_link(row["url"], "dated")
    route = routes.get((url.rsplit("/", 1)[0], row["entity_type"], row["entity_id"]))
    if not route:
        return None
    facts = json.loads(row["facts"])
    stamp = datetime.fromisoformat(facts["start"])
    if stamp.utcoffset() is None:
        raise ValueError("A verified date requires a timezone")
    start = stamp.astimezone(ZoneInfo("America/Los_Angeles"))
    return dict(community=row["entity_id"], entity_type=row["entity_type"],
                name=route["name"], source_id=route["sourceId"], url=url,
                evidence_id=url.rsplit("/", 1)[1], plan=dict(
                    kind="dated", date=start.date().isoformat(), start=start.strftime("%H:%M"),
                    title=facts["title"], venue=facts["venue"], format=None))


def run(query, routes, today):
    result = dict(saved=0, existing=0, review=0, expired=0, failed=0, unmatched=0, occurrences=[])
    rows = query("""
        select i.id,i.related_entity_id as entity_id,i.related_entity_type as entity_type,
               (i.details->'candidateFacts')::text as facts,s.url
        from public.coordination_items i
        left join lateral (
          select min(url) as url from public.coordination_sources
          where coordination_item_id=i.id and source_modality='discord' having count(*)=1
        ) s on true
        where i.origin='automation' and i.target='codex' and i.status='accepted'
          and i.details->>'inboxKind'='discord_interpretation'
          and i.details->>'kind'='dated_event'
          and i.details->>'verification'='original_post_verified'
        order by i.created_at,i.id;
    """)
    for row in rows:
        try:
            packet = packet_for(row, routes)
            if packet is None:
                result['unmatched'] += 1
                continue  # Preserve the item until its monitored route is verified again.
            receipt = {}
            outcome = promote(query, packet, today, receipt)
            if outcome == 'saved' and (not receipt.get('occurrenceId') or type(receipt.get('created')) is not bool):
                raise RuntimeError("Missing occurrence readback")
            status = 'completed' if outcome in ('saved','expired') else 'needs_clarification'
            record = dict(outcome=outcome, **receipt)
            updated = query(f"""update public.coordination_items
              set status={lit(status)}, completed_at=case when {lit(status)}='completed' then now() else null end,
                  details=details || jsonb_build_object('calendarReceipt',{lit(json.dumps(record))}::jsonb)
              where id={lit(row['id'])}::uuid and status='accepted' returning id;""")
            if len(updated) != 1:
                raise RuntimeError("Calendar outcome was not recorded")
            if outcome == 'saved':
                result['saved' if receipt['created'] else 'existing'] += 1
                result['occurrences'].append(receipt)
            else:
                result[outcome] += 1
        except Exception:
            # Keep unknown outcomes retryable; public summary carries no payload.
            result['failed'] += 1
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify-item', help='Accept one item after reading the original Discord post; stdin supplies observed url, title, venue and offset-aware start.')
    args = parser.parse_args()
    db = resolve_database_url(None)
    if not db:
        raise SystemExit("Discord calendar: database connection is unavailable")
    value = json.load(sys.stdin)
    query = lambda sql: psql_rows_or_raise(run_psql(sql, db))
    if args.verify_item:
        if set(value) != {'url','title','venue','start'} or not all(isinstance(x,str) and x for x in value.values()):
            raise ValueError('Supply the four facts read directly from the original post')
        url = source_link(value.pop('url'), 'dated')
        rows = query(f"""update public.coordination_items i
          set status='accepted',details=details || '{{"verification":"original_post_verified"}}'::jsonb
          where i.id={lit(args.verify_item)}::uuid and i.origin='automation' and i.target='codex'
            and i.status='ready_for_review' and i.details->>'inboxKind'='discord_interpretation'
            and i.details->>'kind'='dated_event' and i.details->>'verification'='source_required'
            and i.details->'candidateFacts'={lit(json.dumps(value))}::jsonb
            and exists (select 1 from public.coordination_sources s where s.coordination_item_id=i.id
              and s.source_modality='discord' and s.url={lit(url)}) returning id;""")
        if len(rows) != 1:
            raise RuntimeError("Reviewed facts or link did not match an open candidate")
        print(json.dumps({"accepted": rows[0]["id"]}))
        return
    routes = {(x['channelUrl'], x['entityType'], x['entityId']): x for x in value}
    today = datetime.now(ZoneInfo("America/Los_Angeles")).date()
    print(json.dumps(run(query, routes, today)))


if __name__ == '__main__':
    main()
