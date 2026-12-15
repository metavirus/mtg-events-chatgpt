import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDiscordPlayMessage, parseDiscordEventDialog, parseDiscordDatedAnnouncement, collectDiscordCalendar, deliverDiscordCalendar} from './lib/discord_calendar.mjs';

const now = '2026-12-05T17:55:13Z';
const card = `1 Event
|
Create Event
Mon Dec 7th · 6:00 PM
Created by LCC
9
Elder Dragon Hot Dog @ Joe Jost's
Games of EDH with hot dogs.
Joe Jost's
Copy Link
Interested`;
const schedule = {messageId:'1578262518101442611',timestamp:'2026-12-04T04:11:47.015Z',
  text:'@alex We have 2-3 people. Bracket 2-3. We play every week on most days: Joyful Toad/Shuffle & Cut = Friday/Saturdays 7pm-12am Game Chest (irvine) = Thursday 6pm-9pm Game Chest (irvine) = Sunday 3pm-9pm'};
const venue = {messageId:'1578570978680774727',timestamp:'2026-12-05T00:37:29.748Z',
  text:'@everyone Open for tonight at Shuffle & Cut, tomorrow at Joyful Toad. Let the disc know if you feel like stopping by'};

test('verified message posts carry their exact permalink, not a model summary',()=>{
  const text='Join us for Holiday Magic Meetup on December 30 at 6 PM at Example Cafe.';
  const observation={entityType:'community',entityId:'fixture-community',profileSourceId:'fixture-source',
    serverName:'Fixture Guild',rowId:'fixture-route',channelUrl:'https://discord.com/channels/123/456',
    routeState:'ui_native_read_verified',externalDiscordStateChanged:false,priorMessageId:'700',
    interpretationEvidence:[{messageId:'701',timestamp:now,modelExcerpt:text}]};
  const [packet]=collectDiscordCalendar([observation],now);
  assert.equal(packet.url,'https://discord.com/channels/123/456/701');
  assert.equal(packet.plan.date,'2026-12-30');
  assert.equal(packet.plan.venue,'Example Cafe');
  const [store]=collectDiscordCalendar([{...observation,entityType:'venue',findingCandidates:[schedule]}],now);
  assert.equal(store.entity_type,'venue');
  assert.equal(store.url,packet.url);
  assert.equal(deliverDiscordCalendar([store],()=>({outcome:'saved'})).failed,1);
  assert.deepEqual(deliverDiscordCalendar([store],()=>({outcome:'saved',occurrenceId:'event-1',created:false})).occurrences,
    [{occurrenceId:'event-1',created:false}]);
  assert.deepEqual(collectDiscordCalendar([{...observation,priorMessageId:'701'}],now),[]);
  for (const bad of [text+' Maybe.',text.replace('December 30','February 30'),text.replace('Join us for','Anyone up for')]) {
    assert.equal(parseDiscordDatedAnnouncement({text:bad,timestamp:now}),null);
  }
});

test('live proof fixtures retain all four recurring slots and keep weekend locations flexible', () => {
  const plan = parseDiscordPlayMessage(schedule);
  assert.equal(plan.bracket,'2/3');
  assert.deepEqual(plan.slots.map(s => [s.day,s.start,s.end,s.venues.length]),
    [[5,'19:00','00:00',2],[6,'19:00','00:00',2],[4,'18:00','21:00',1],[0,'15:00','21:00',1]]);
  assert.equal(parseDiscordPlayMessage({text:'Question: is there any bracket 3 Commander nearby?'}),null);
});

test('venue confirmation is dated from the original Pacific post, not the worker date', () => {
  assert.deepEqual(parseDiscordPlayMessage(venue).dates,[
    {date:'2026-12-04',venue:'Shuffle & Cut'}, {date:'2026-12-05',venue:'Joyful Toad'}
  ]);
});

test('organizer card for a Magic one-off reaches the calendar with an unspecified format', () => {
  const oneOff = `1 Event
|
Create Event
Wed Dec 30th · 6:00 PM
Created by Fixture Organizer
5
Holiday Magic Meetup
Join us for games and a gift exchange.
Example Cafe
Copy Link
Interested`;
  const observation = {
    entityType:'community',entityId:'fixture-community',profileSourceId:'fixture-source',rowId:'fixture-route',
    serverName:'Fixture Guild',channelUrl:'https://discord.com/channels/123/456',
    routeState:'ui_native_events_detail_read_verified',externalDiscordStateChanged:false,calendarDialog:oneOff
  };
  const [packet] = collectDiscordCalendar([observation],now);
  assert.deepEqual(packet.plan,{kind:'dated',date:'2026-12-30',start:'18:00',title:'Holiday Magic Meetup',
    venue:'Example Cafe',format:null});
  assert.equal(collectDiscordCalendar([{...observation,calendarDialog:oneOff.replace('Magic Meetup','Cookie Exchange')
    .replace('Example Cafe','Magic Cafe')}],now).length,0);
  assert.equal(parseDiscordEventDialog(oneOff.replace('Created by Fixture Organizer\n',''),now).length,0);
  assert.equal(parseDiscordEventDialog(oneOff.replace('Example Cafe\n',''),now).length,0);
  if (process.env.DISCORD_CALENDAR_TEST_PACKETS === '1') process.stderr.write('UNSPECIFIED_PACKET '+JSON.stringify(packet)+'\n');
});

test('recurring Discord controls cannot become a title or venue', () => {
  const header = 'Thu Dec 17th · 7:00 PM';
  const chrome = 'Repeats every Thursday\nEvents in series';
  assert.deepEqual(parseDiscordEventDialog(
    `${header}\nRepeats every Thursday\nCommander Night\nBring a deck\nMagic and Monsters\nEvents in series`,
    now, {store:true}),
    [{kind:'dated',date:'2026-12-17',start:'19:00',title:'Commander Night',venue:'Magic and Monsters',format:'Commander'}]);
  assert.deepEqual(parseDiscordEventDialog(`${header}\n${chrome}\nCommander at the shop\nInterested`,
    now, {store:true}), []);
});

test('verified LCC card and both discovered messages reach the individual write path', () => {
  const [event] = parseDiscordEventDialog(card,now);
  assert.deepEqual(event, {kind:'dated',date:'2026-12-07',start:'18:00',title:"Elder Dragon Hot Dog @ Joe Jost's",venue:"Joe Jost's",format:'Commander'});
  const safe = {entityType:'community',rowId:'route',externalDiscordStateChanged:false,prohibitedSuccessfulResponses:[]};
  const path='/channels/1448529847918919774/1572708228876341378';
  const entries = [
    {...safe, entityId:'legendary-creature-club',profileSourceId:'lcc',serverName:'Legendary Creature Club',
      channelUrl:'https://discord.com/channels/1113847610525093991/11',calendarDialog:card,routeState:'ui_native_events_detail_read_verified'},
    {...safe, entityId:'mtg-oc',profileSourceId:'mtg-oc',serverName:'MTG OC',channelUrl:'https://discord.com'+path,
      routeState:'ui_native_read_verified',discovery:{reads:[{href:path,findingCandidates:[venue,schedule,schedule]}]}},
    {...safe, externalDiscordStateChanged:true,calendarDialog:card,routeState:'ui_native_events_detail_read_verified'}
  ];
  const items=collectDiscordCalendar(entries,now);
  assert.deepEqual(items.map(item => item.plan.kind),['dated','weekly','locations']);
  assert.equal(items[1].url,'https://discord.com'+path+'/'+schedule.messageId);
  assert.equal(JSON.stringify(items).includes('@everyone'),false);
  const attempted=[];
  const outcome=deliverDiscordCalendar(items,item => {
    attempted.push(item.plan.kind);
    if(item.plan.kind==='weekly') throw Error('private error');
    if(item.plan.kind==='dated') return {outcome:'saved',occurrenceId:'lcc-fixture',created:true};
    return 'saved';
  });
  assert.deepEqual(attempted,['dated','weekly','locations']);
  assert.equal(outcome.saved,2);
  assert.equal(outcome.failed,1);
  assert.equal(JSON.stringify(outcome).includes('private error'),false);
  if (process.env.DISCORD_CALENDAR_TEST_PACKETS === '1') process.stderr.write(JSON.stringify(items)+'\n');
});
