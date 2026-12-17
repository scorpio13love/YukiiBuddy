import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {createSessionProjection,applySessionEvent,readSessionEvents} from '../packages/client/src/session-stream.ts';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

test('cancel is scoped, idempotent, durable and fences late results until runtime acknowledgement',()=>{
 const s=new Store(':memory:');try{
 const sid=s.createSession(),other=s.createSession(),a=s.create('a','a',sid),b=s.create('b','b',sid);
 assert.equal(s.claim()?.id,a);assert.throws(()=>s.cancel(other,a),/NOT_FOUND/);
 assert.equal(s.cancel(sid,a),'cancelling');const count=s.events(a,0).length;
 assert.equal(s.cancel(sid,a),'cancelling');assert.equal(s.events(a,0).length,count);
 assert.equal(s.claim(),undefined);s.emit(a,{type:'message.delta',messageId:'answer',text:'late'});
 assert.equal(s.events(a,0).length,count);
 s.complete(a,[{role:'assistant',content:'late completion'}]);assert.equal(s.status(a),'cancelled');assert.deepEqual(s.history(sid),[]);
 s.complete(a);s.fail(a,'late');assert.equal(s.events(a,0).filter(e=>e.payload.type==='turn/end').length,1);
 assert.equal(s.claim()?.id,b);s.complete(b);assert.equal(s.cancel(sid,b),'completed');
 const c=s.create('c','c',sid);assert.equal(s.cancel(sid,c),'cancelled');assert.equal(s.claim(),undefined);
 assert.equal(s.events(c,0).filter(e=>e.payload.type==='turn/start'||e.payload.type==='turn/end').length,0);
 }finally{s.close();}
});
test('abort reaches an active tool, prevents the next tool/model call, and suppresses late model output',async()=>{
 const controller=new AbortController();let invoked=0,observed=false;const events:any[]=[];
 const tool={name:'slow',description:'test',parameters:{},validate:()=>true,execute:async(_v,signal)=>{invoked++;signal.addEventListener('abort',()=>{observed=true;});controller.abort();return new Promise(()=>{});}};
 await assert.rejects(runTurn({input:'test',context:[],signal:controller.signal,tools:[tool],emit:e=>events.push(e),model:async()=>({role:'assistant',content:null,tool_calls:[1,2].map(i=>({id:String(i),type:'function',function:{name:'slow',arguments:'{}'}}))})}));
 assert.equal(invoked,1);assert.equal(observed,true);assert.equal(events.filter(e=>e.type==='tool.result').length,0);
 const c=new AbortController();let late;const output:any[]=[];
 const run=runTurn({input:'test',context:[],signal:c.signal,tools:[],emit:e=>output.push(e),model:async(_m,_t,emit)=>{late=emit;c.abort();return new Promise(()=>{});}});
 await assert.rejects(run);assert.deepEqual(output.map(e=>e.type),['context.budget']);const beforeLate=structuredClone(output);late({type:'message.delta',messageId:'a',text:'late'});assert.deepEqual(output,beforeLate);
});
test('DeepSeek request signal aborts the provider connection',async()=>{
 const c=new AbortController();let received=false;
 const fetcher=(async(_url,init)=>new Promise((_resolve,reject)=>{init.signal.addEventListener('abort',()=>{received=true;reject(new Error('aborted'));});c.abort();})) as typeof fetch;
 await assert.rejects(streamCompletion({apiKey:'test-only',baseUrl:'https://example.invalid',model:'test',signal:c.signal},[],[],()=>{},'answer',fetcher));
 assert.equal(received,true);
});
test('independent runtime acknowledges cancellation and two SSE consumers replay the same terminal state',{timeout:15000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-cancel-')),path=join(dir,'db');const token='cancellation-test-only-host-token';
 const host=createHostServer(path,token),s=new Store(path);let worker;
 const abort=new AbortController();
 try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const sid=s.createSession(),id=s.create('long','x'.repeat(4000),sid);
 async function collect(){const r=await fetch(base+`/sessions/${sid}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const view=createSessionProjection(sid),events=[];
 for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);events.push(e);if(e.event.payload.status==='cancelled')return {view,events};}}
 const left=collect(),right=collect();
 worker=spawn(process.execPath,['apps/agent-runtime/src/main.ts'],{env:{...process.env,YUKII_DB:path,YUKII_MODEL_PROVIDER:'simulator'},stdio:'ignore'});
 while(!s.events(id,0).some(e=>e.payload.type==='message.delta'))await new Promise(r=>setTimeout(r,10));
 const cancel=await fetch(base+`/sessions/${sid}/runs/${id}/cancel`,{method:'POST',headers:{authorization:'Bearer '+token}});
 assert.equal(cancel.status,200);assert.ok(['cancelling','cancelled'].includes((await cancel.json()).status));
 const [a,b]=await Promise.all([left,right]);assert.deepEqual(a,b);assert.equal(a.view.runs[0].status,'cancelled');
 assert.equal(s.history(sid).length,0);assert.ok(a.view.runs[0].blocks[0].text.length<4000);
 assert.equal(s.events(id,0).filter(e=>e.payload.type==='turn/end').length,1);
 const second=s.create('next','next',sid);while(s.status(second)!=='completed')await new Promise(r=>setTimeout(r,10));
 assert.equal(s.history(sid).length,1);
 }finally{abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));s.close();await rm(dir,{recursive:true,force:true});}
});
