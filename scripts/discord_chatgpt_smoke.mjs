// One-shot synthetic proof. Do not import this into the survey or give it
// access to Discord, the calendar writer, or the Tandem publisher.
import {pathToFileURL} from 'node:url';
import {interpretDiscordTrial} from './lib/discord_interpretation_trial.mjs';

const evidence = [
  {id:'fixture-event',text:'Organizer: Lantern Night, a Magic meetup and gift swap, at Example Cafe on January 9, 2027 at 6 PM Pacific.'},
  {id:'fixture-promo',text:'Store announcement: while supplies last, get one foil token with a $40 sealed MTG purchase.'}
];

export async function runSyntheticChatGPTProof({accessToken,model,creditsOff,request=fetch}) {
  if (!creditsOff || !accessToken || !model) {
    throw Error('The smoke needs a PodHop ChatGPT grant, an eligible model, and verified purchased credits off.');
  }
  return interpretDiscordTrial(evidence, async ({instruction,evidence}) => {
    const reply=await request('https://api.openai.com/v1/responses',{
      method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(60_000),
      body:JSON.stringify({model,instructions:instruction,input:[{role:'user',content:JSON.stringify(evidence)}],
        store:false,stream:true})
    });
    if (!reply.ok) throw Error('ChatGPT inference rejected the synthetic request (HTTP '+reply.status+').');
    if (!reply.body) throw Error('ChatGPT returned no inference stream.');
    let pending='', answer='';
    const decoder=new TextDecoder();
    for await (const chunk of reply.body) {
      pending+=decoder.decode(chunk,{stream:true});
      while (true) {
        const match=/\r?\n\r?\n/.exec(pending);
        if (!match) break;
        const frame=pending.slice(0,match.index);
        pending=pending.slice(match.index+match[0].length);
        const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
        if (!data || data==='[DONE]') continue;
        const event=JSON.parse(data);
        if (event.type==='response.output_text.delta' && typeof event.delta==='string') answer+=event.delta;
        if (event.type==='response.completed') {
          if (event.response?.status==='completed') return JSON.parse(answer);
          throw Error('ChatGPT did not confirm completion.');
        }
        if (['response.failed','response.incomplete','error'].includes(event.type)) {
          throw Error('ChatGPT did not complete the synthetic request ('+event.type+'). No fallback attempted.');
        }
      }
    }
    throw Error('ChatGPT stream ended without confirming completion.');
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=await runSyntheticChatGPTProof({
      accessToken:process.env.PODHOP_SIWC_ACCESS_TOKEN,model:process.env.PODHOP_SIWC_MODEL,
      creditsOff:process.argv.includes('--credits-off-verified')
    });
    const outcomes=Object.fromEntries(result.map(({id,kind})=>[id,kind]));
    const dated=result.find(item=>item.id==='fixture-event')?.facts;
    if (outcomes['fixture-event']!=='dated_event' || outcomes['fixture-promo']!=='noteworthy_non_calendar') {
      throw Error('The model did not distinguish the organizer event from the store offer.');
    }
    if (dated.title!=='Lantern Night' || dated.venue!=='Example Cafe' ||
        Date.parse(dated.start)!==Date.parse('2027-01-09T18:00:00-08:00')) {
      throw Error('The model did not preserve the synthetic organizer facts.');
    }
    console.log(JSON.stringify({synthetic:true,outcomes,publicationAttempted:false}));
  } catch {
    console.error('Synthetic model proof did not pass. Check grant, model, purchased-credit setting, and response completion. No fallback was used.');
    process.exitCode=1;
  }
}
