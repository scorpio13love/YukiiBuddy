import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../packages/host/src/store.ts';

const live=process.env.YUKII_PARALLEL_LIVE==='1';
test('two sessions stream independently while a follow-up stays queued',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-parallel-')),db=join(dir,'host.sqlite'),s=new Store(db);
 const a=s.createSession(),b=s.createSession();
 const slow=s.create('slow',live?'请逐行列出从1到60的整数，每行写出对应的中文大写数字，不使用工具。':'A'.repeat(800),a);
 const next=s.create('next','只回复 NEXT_OK',a);
 const fast=s.create('fast','只回复 FAST_OK',b);
 const child=spawn(process.execPath,['apps/agent-runtime/src/main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MODEL_PROVIDER:live?'deepseek':'simulator'},stdio:'ignore'});
 const exit=once(child,'exit');
 const wait=async(predicate:()=>boolean)=>{
  const deadline=Date.now()+(live?90000:8000);
  while(!predicate()){
   assert.ok(child.exitCode===null&&Date.now()<deadline,JSON.stringify([slow,next,fast].map(id=>s.status(id))));
   await delay(10);
  }
 };
 try{
  const has=(id:string,type:string)=>s.events(id,0).some(e=>e.payload.type===type);
  await wait(()=>has(slow,'context.budget')||has(slow,'message.delta'));
  await wait(()=>s.status(fast)==='completed'||s.status(fast)==='failed');
  assert.equal(s.status(fast),'completed');assert.equal(s.status(slow),'running');assert.equal(s.status(next),'queued');
  assert.match(s.history(b).at(-1)!.at(-1)!.content!,/FAST_OK/);
  if(!live)s.cancel(a,slow);
  await wait(()=>s.status(next)==='completed');
  assert.equal(s.status(slow),live?'completed':'cancelled');
  if(live){
   const rows=s.db.prepare('SELECT run_id,body FROM events ORDER BY rowid').all().map(r=>({id:r.run_id,p:JSON.parse(String(r.body)).payload}));
   const start=rows.findIndex(r=>r.id===slow&&r.p.type==='message.delta');
   const end=rows.findLastIndex(r=>r.id===slow&&r.p.type==='message.delta');
   const fastStart=rows.findIndex(r=>r.id===fast&&r.p.type==='context.budget');
   assert.ok(start>=0&&fastStart>=0&&fastStart<end);
   console.log('usage',rows.filter(r=>r.p.type==='model.usage').reduce((n,r)=>n+r.p.totalTokens,0));
  }
 }finally{if(child.exitCode===null)child.kill('SIGTERM');await exit;s.close();await rm(dir,{recursive:true,force:true});}
});
