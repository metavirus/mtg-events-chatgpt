"""Run calendar packet delivery against a disposable localhost PostgreSQL database."""
import json
import os
import subprocess
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

from promote_discord_calendar import build_writes, promote
from supabase_typed_rpc import psql_rows_or_raise, run_psql

URL = os.environ['DISCORD_CALENDAR_TEST_DATABASE']
parsed = urlsplit(URL)
assert parsed.hostname in {'127.0.0.1', 'localhost', '::1'} and parsed.path == '/podhop_discord_fixture'


def query(sql):
    return psql_rows_or_raise(run_psql(sql, URL))


setup = """
create role anon;
create role authenticated;
create role service_role;
create function set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end; $$;
create table communities(id text primary key);
create table sources(id text primary key);
create table venues(id text primary key, name text, address text);
create table event_series(id text primary key, community_id text, venue_id text, title text, format text, event_type text, bracket text, recurrence jsonb, default_start_time time, start_date date, details text, confidence text, last_verified date, event_status text default 'active');
create table event_occurrences(id text primary key, series_id text, occurrence_date date, start_time time, end_time time, details text, occurrence_status text, evidence_state text, unique(series_id,occurrence_date,start_time));
create table event_sources(source_id text, series_id text, occurrence_id text, relationship text, source_url text);
create unique index event_sources_series_unique on event_sources(source_id,series_id) where series_id is not null;
create unique index event_sources_occurrence_unique on event_sources(source_id,occurrence_id) where occurrence_id is not null;
insert into communities values ('legendary-creature-club'),('mtg-oc');
insert into sources values ('lcc'),('mtg-oc');
insert into communities values ('fixture-community');
insert into sources values ('fixture-source');
insert into venues values ('toad','Joyful Toad TCG','Anaheim'),('cut','Shuffle and Cut Games - Brea','Brea'),('chest','The Game Chest - Irvine','Irvine');
insert into event_series(id,community_id,title,format) values ('lcc-card','legendary-creature-club','Elder Dragon Hot Dog @ Joe Jost''s','Commander');
insert into event_occurrences(id,series_id,occurrence_date,start_time,details,occurrence_status) values ('lcc-monday','lcc-card','2026-12-07','18:00','Confirmed location: Joe Jost''s, Long Beach, CA','confirmed');
"""
query(setup)
query((Path(__file__).resolve().parents[1]/'supabase/migrations/20260721221500_add_coordination_queue.sql').read_text(encoding='utf-8'))

result = subprocess.run(['node','--test',str(Path(__file__).with_name('test_discord_calendar.mjs'))],
                        env=os.environ | {'DISCORD_CALENDAR_TEST_PACKETS':'1'}, check=True, capture_output=True, text=True)
line = next(line.strip().removeprefix('# ') for line in (result.stderr+'\n'+result.stdout).splitlines()
            if line.strip().removeprefix('# ').startswith('[{"community":'))
packets=json.loads(line)
unspecified_line = next(line.strip().removeprefix('# ') for line in (result.stderr+'\n'+result.stdout).splitlines()
                        if line.strip().removeprefix('# ').startswith('UNSPECIFIED_PACKET '))
unspecified=json.loads(unspecified_line.removeprefix('UNSPECIFIED_PACKET '))
[unknown_format_write]=build_writes(query,unspecified,date(2026,12,4))
assert 'p_format := null,' in unknown_format_write.lower(),unknown_format_write
assert "p_event_type := 'special'," in unknown_format_write,unknown_format_write
assert "p_proxy_policy := 'unspecified'," in unknown_format_write,unknown_format_write
assert "p_physical_location_text := 'Example Cafe'," in unknown_format_write,unknown_format_write
for attempt in range(2):
    assert [promote(query,packet,date(2026,12,4)) for packet in packets]==['saved']*3
rows=query("select (select count(*) from event_series where community_id='mtg-oc') as week_slots, (select count(*) from event_sources) as evidence_links, (select count(*) from event_occurrences) as dated;")
assert rows==[{'week_slots':'4','evidence_links':'7','dated':'3'}],rows
receipt={}
assert promote(query,packets[0],date(2026,12,4),receipt)=='saved'
assert receipt=={'occurrenceId':'lcc-monday','created':False},receipt
rows=query("select occurrence_date,start_time,end_time,split_part(details,chr(10),1) as location from event_occurrences where occurrence_date between '2026-12-04' and '2026-12-05' order by occurrence_date;")
assert [x['location'] for x in rows]==['Confirmed location: Shuffle and Cut Games - Brea, Brea','Confirmed location: Joyful Toad TCG, Anaheim'],rows
assert all(x['start_time']=='19:00:00' and x['end_time']=='00:00:00' for x in rows),rows
ambiguous=packets[2] | {'evidence_id':'777','url':'https://discord.com/channels/1/2/777',
    'plan':{'kind':'locations','dates':[{'date':'2026-12-05','venue':'Not a mapped venue'}]}}
assert promote(query,ambiguous,date(2026,12,4))=='review'
assert promote(query,ambiguous,date(2026,12,4))=='review'
assert promote(query,packets[2],date(2026,12,4))=='saved'
assert query("""select i.status,s.source_modality from coordination_items i join coordination_sources s on s.coordination_item_id=i.id;""")==[
    {'status':'ready_for_review','source_modality':'discord'}]
print('PASS: both MTG OC plans persisted; two date-specific locations; LCC replay attaches without duplicating; all three identical replays are idempotent')
print('PASS: unmatched venue is retained once for review and the next ordinary confirmation still succeeds')
print('PASS: a Magic card with no named format prepares a special-event write with SQL NULL format')
