import assert from 'node:assert/strict';
import test from 'node:test';
import {collectInterpretationJobs,interpretMonitoredBatch,modelExcerpt} from './lib/discord_interpretation.mjs';

const result={routeState:'ui_native_read_verified',externalDiscordStateChanged:false,
  channelUrl:'https://discord.com/channels/12345/67890',entityType:'community',entityId:'fixture',
  priorMessageId:'100000000000000000',interpretationEvidence:[
    {messageId:'100000000000000000',timestamp:'2026-12-10T12:30:00Z',modelExcerpt:'Already covered'},
    {messageId:'100000000000000001',timestamp:'2026-12-11T12:30:00Z',
      modelExcerpt:'@player <@700000000000000007> Saturday meetup 6 PM. https://discord.com/channels/9/8/7'},
  ],discovery:{reads:[{href:'/channels/12345/77777'}]}};

test('new monitored message is deduped with the source retained only locally',async ()=>{
  const jobs=collectInterpretationJobs([result,result]);
  assert.equal(jobs.length,1);
  assert.match(jobs[0].source_url,/100000000000000001$/);
  assert.equal(jobs[0].excerpt,'Saturday meetup 6 PM.');
  assert.equal(modelExcerpt('RSVP at www.example.org or test@example.com, not 714-555-1212.'),'RSVP at or , not .');
  assert.deepEqual(collectInterpretationJobs([{...result,channelUrl:'https://discord.com/channels/@me/2'},
    {...result,priorMessageId:null},{...result,externalDiscordStateChanged:true}]),[]);
  const out=await interpretMonitoredBatch(jobs,async ({evidence})=>{
    assert.deepEqual(evidence,[{id:'item-1',text:'Saturday meetup 6 PM.',posted_at:'2026-12-11T12:30:00Z'}]);
    return [{id:'item-1',kind:'ambiguous_lead',summary:'Possible Saturday meetup, 6 PM; venue unknown.'}];
  });
  assert.deepEqual(out,[{key:jobs[0].key,kind:'ambiguous_lead',summary:'Possible Saturday meetup, 6 PM; venue unknown.'}]);
});

test('rejects hallucinated evidence IDs and requests to publish',async ()=>{
  const jobs=collectInterpretationJobs([result]);
  for (const reply of [
    [{id:'item-2',kind:'routine',summary:''}],
    [{id:'item-1',kind:'dated_event',summary:'Example',publish:true}],
    []
  ]) await assert.rejects(interpretMonitoredBatch(jobs,async ()=>reply));
});
