import assert from 'node:assert/strict';
import test from 'node:test';
import {runSyntheticChatGPTProof} from './discord_chatgpt_smoke.mjs';

const config={accessToken:'test-double',model:'test-model',creditsOff:true};
const results=[
  {id:'fixture-event',kind:'dated_event',facts:{title:'Lantern Night',venue:'Example Cafe',start:'2027-01-09T18:00:00-08:00',summary:null}},
  {id:'fixture-promo',kind:'noteworthy_non_calendar',facts:{title:null,venue:null,start:null,summary:'Foil token with qualifying purchase.'}}
];
const frame=event=>'data: '+JSON.stringify(event)+'\r\n\r\n';
const delta=text=>({type:'response.output_text.delta',delta:text});
const completed={type:'response.completed',response:{status:'completed'}};

test('the real adapter sends fixed synthetic input and requires a completed stream', async () => {
  const reply=await runSyntheticChatGPTProof({...config,request:async (url,options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(options.headers.Authorization,'Bearer test-double');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    assert.equal(body.store,false);
    assert.equal(body.stream,true);
    assert.equal(body.tools,undefined);
    assert.deepEqual(JSON.parse(body.input[0].content).map(item=>item.id),['fixture-event','fixture-promo']);
    const answer=JSON.stringify(results);
    return new Response(frame(delta(answer.slice(0,21)))+frame(delta(answer.slice(21)))+frame(completed));
  }});
  assert.deepEqual(reply.map(item=>item.kind),['dated_event','noteworthy_non_calendar']);
});

test('a failed or interrupted stream never returns a partial classification or retries', async () => {
  for (const end of ['',frame({type:'response.failed'})]) {
    let calls=0;
    await assert.rejects(runSyntheticChatGPTProof({...config,request:async ()=>{
      calls++;
      return new Response(frame(delta(JSON.stringify(results)))+end);
    }}));
    assert.equal(calls,1);
  }
});

test('missing billing preflight or grant fails before any request', async () => {
  for (const override of [{creditsOff:false},{accessToken:''}]) {
    let calls=0;
    await assert.rejects(runSyntheticChatGPTProof({...config,...override,request:async ()=>{calls++;}}));
    assert.equal(calls,0);
  }
});
