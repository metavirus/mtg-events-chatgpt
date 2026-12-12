import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {interpretMonitoredBatch} from './lib/discord_interpretation.mjs';

const quote=value=>"'"+value.replaceAll("'","''")+"'";
const root=join(homedir(),'.local/state/podhop-chatgpt');

function sql(text) {
  const db=new URL(process.env.PODHOP_INTERPRETER_DB_URL || '');
  const p=spawnSync('psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{
    input:text,encoding:'utf8',timeout:15000,
    env:{PATH:process.env.PATH,PGHOST:db.hostname,PGPORT:db.port || '5432',
      PGUSER:decodeURIComponent(db.username),PGPASSWORD:decodeURIComponent(db.password),
      PGDATABASE:db.pathname.slice(1),PGSSLMODE:'require'}
  });
  if (p.status!==0) throw Error('private queue operation failed');
  return p.stdout.trim();
}

async function privateFile(path,directory=false) {
  const info=await lstat(path);
  if (info.uid!==process.getuid() || (info.mode & 0o077) || !(directory?info.isDirectory():info.isFile())) {
    throw Error('unsafe PodHop profile storage');
  }
}

async function connect() {
  if (process.env.PODHOP_CREDITS_OFF_VERIFIED!=='1') throw Error('plan-only preflight missing');
  await privateFile(root,true);
  const storageDir=join(root,'oauth'), keyPath=join(root,'profile.key');
  await privateFile(storageDir,true);
  await privateFile(keyPath);
  const key=await readFile(keyPath);
  try {
    const sdk=pathToFileURL(process.env.PODHOP_SIWC_SDK_PATH).href;
    const {createChatGPT}=await import(sdk);
    const client=createChatGPT({appName:'PodHop',appId:'podhop',storageDir,redirectPort:18788,sendHostId:true,
      credentialEncryption:{
        id:'private-host-aes-gcm-v1',isAvailable:()=>true,
        encrypt(text) {
          const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
          const data=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
          return Buffer.concat([iv,cipher.getAuthTag(),data]);
        },
        decrypt(bytes) {
          const data=Buffer.from(bytes), cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
          cipher.setAuthTag(data.subarray(12,28));
          return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString();
        }
      },
      openBrowser(){throw Error('Unattended sign-in is disabled');}
    });
    const session=await client.getSession(), profiles=await client.listProfiles();
    if (session.status!=='connected' || !session.sharing || profiles.length!==1 ||
        profiles[0].requiresNewRegistration) throw Error('PodHop plan grant is not available');
    return {client,key};
  } catch (error) { key.fill(0); throw error; }
}

const load=()=>JSON.parse(sql("select coalesce(json_agg(q),'[]'::json) from podhop_internal.next_discord_interpretation() q;"));
const save=({key,kind,summary,facts})=>sql(
  `select podhop_internal.finish_discord_interpretation(${quote(key)},${quote(kind)},${quote(summary)},${quote(JSON.stringify(facts ?? null))}::jsonb);`);

async function main() {
  let rows=load();
  const counts={classified:0,forReview:0,retry:0};
  if (!rows.length) { console.log(JSON.stringify(counts)); return; }
  const {client,key}=await connect();
  try {
    while (rows.length) {
      let results;
      try {
        results=await interpretMonitoredBatch(rows,async ({instruction,evidence})=>{
          const result=await client.streamResponse({model:'gpt-6.1-terra',instructions:instruction,
            input:JSON.stringify(evidence),signal:AbortSignal.timeout(60000)});
          return JSON.parse(result.text);
        });
      } catch {
        for (const row of rows) save({...row,kind:'retry',summary:''});
        counts.retry+=rows.length;
        console.log(JSON.stringify(counts));
        process.exitCode=1;
        return;
      }
      for (const result of results) if (save(result)==='t') {
        counts.classified++;
        if (result.kind!=='routine') counts.forReview++;
      }
      rows=load();
    }
    console.log(JSON.stringify(counts));
  } finally { key.fill(0); }
}

main().catch(()=>{
  console.error('Discord interpretation could not complete. Private evidence remains queued; no fallback was attempted.');
  process.exitCode=1;
});
