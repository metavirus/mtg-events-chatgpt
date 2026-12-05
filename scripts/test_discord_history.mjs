import test from 'node:test';
import assert from 'node:assert/strict';
import {newHistoryProof} from './lib/discord_history.mjs';
import {collectDiscordCalendar,deliverDiscordCalendar} from './lib/discord_calendar.mjs';

const ids = values => values.map(n=>({messageId:String(1570000000000000000n+BigInt(n))}));
const anchor = ids([2])[0].messageId;

test('catch-up stops only after reaching the exact saved ID through overlapping windows', () => {
  const proof = newHistoryProof(anchor);
  for (const group of [[9,10,11],[7,8,9],[5,6,7],[3,4,5]]) {
    proof.observe(ids(group));
    assert.equal(proof.reached,false);
  }
  proof.observe(ids([1,2,3]));
  assert.deepEqual(proof.result(),{complete:true,anchorReached:true,reason:null});
});

test('a skipped segment or missing saved ID keeps the cursor held even on a sparse route', () => {
  const gap = newHistoryProof(anchor);
  gap.observe(ids([10,11])); gap.observe(ids([1,2]));
  assert.deepEqual(gap.result(),{complete:false,anchorReached:true,reason:'non_overlapping_windows'});
  const sparse = newHistoryProof(anchor);
  sparse.observe(ids([11]));
  assert.equal(sparse.result('history_did_not_scroll').reason,'history_did_not_scroll');
  assert.equal(newHistoryProof(null).result().complete,true);
});

test('verified forum replies keep their own thread permalink and publish/readback proof distinguishes new rows', () => {
  const id='1570000000000000070';
  const result={entityId:'mtg-oc',entityType:'community',serverName:'MTG OC',profileSourceId:'mtg-oc',
    rowId:'forum-parent',routeState:'ui_native_read_verified',channelUrl:'https://discord.com/channels/10/20',
    externalDiscordStateChanged:false,forum:{posts:[{href:'\/channels/10/30',findingCandidates:[{
      text:'Open for tonight at Joyful Toad.',timestamp:'2026-12-05T01:23:56Z',messageId:id
    }]}]}};
  const packets=collectDiscordCalendar([result]);
  assert.equal(packets[0].url,'https://discord.com/channels/10/30/'+id);
  const report=deliverDiscordCalendar(packets,()=>({outcome:'saved',occurrenceId:'discord-occurrence',created:true}));
  assert.deepEqual(report.occurrences,[{occurrenceId:'discord-occurrence',created:true}]);
});
