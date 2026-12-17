import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHostServer } from '../apps/api/src/server.ts';
import { Store } from '../packages/host/src/store.ts';
import { createRunView, reduceRunEvent, reduceSessionEvent } from '../packages/client/src/index.ts';
const token='test-only-token-not-a-real-secret';
async function collect(url:string,after=0,limit=Infinity,completedCount=1) {
  const controller=new AbortController();
  const response=await fetch(url,{headers:{authorization:`Bearer ${token}`,'last-event-id':String(after)},signal:controller.signal});
  assert.equal(response.status,200);
  const reader=response.body!.getReader(); const decoder=new TextDecoder(); let buffer=''; const events=[];
  try {
    while(true) {
      const {value,done}=await reader.read(); if(done) break;
      buffer+=decoder.decode(value,{stream:true}); let end;
      while((end=buffer.indexOf('\n\n'))>=0) {
        const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);
        const line=frame.split('\n').find(l=>l.startsWith('data: ')); if(!line) continue;
        const event=JSON.parse(line.slice(6));events.push(event);
        if(events.length>=limit || events.filter(e=>(e.payload??e.event?.payload)?.status==='completed').length>=completedCount) return events;
      }
    }
    return events;
  } finally {controller.abort();await reader.cancel().catch(()=>{});}
}
test('independent runtime, dual SSE, reconnect, idempotency and durable replay', {timeout:15000}, async()=>{
  const dir=await mkdtemp(join(tmpdir(),'yukiibuddy-')); const db=join(dir,'host.sqlite');
  let server=createHostServer(db,token); let worker:ReturnType<typeof spawn>|undefined;
  try {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    let base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const post=(text:string)=>fetch(base+'/runs',{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify({commandId:'once',text})});
    assert.equal((await fetch(base+'/runs')).status,401);
    const first=await post('A persistent streamed answer');const {runId}=await first.json();
    assert.equal((await (await post('A persistent streamed answer')).json()).runId,runId);
    assert.equal((await post('different')).status,409);
    const url=base+`/runs/${runId}/events`;
    const desktop=collect(url);const mobileFirst=collect(url,0,4);
    worker=spawn(process.execPath,['apps/agent-runtime/src/main.ts'],{cwd:process.cwd(),env:{...process.env,YUKII_DB:db,YUKII_MODEL_PROVIDER:'simulator'},stdio:'ignore'});
    const partial=await mobileFirst;
    const rest=await collect(url,partial.at(-1).seq);
    const all=await desktop;
    assert.deepEqual([...partial,...rest],all);
    const view=all.reduce(reduceRunEvent,createRunView('local',runId));assert.equal(view.messages.answer,'A persistent streamed answer');
    assert.equal(all.filter(e=>e.payload.status==='running').length,1);
    assert.deepEqual(all.map(e=>e.seq),all.map((_,i)=>i+1));
    worker.kill('SIGTERM');await once(worker,'exit');worker=undefined;
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    server=createHostServer(db,token);server.listen(0,'127.0.0.1');await once(server,'listening');
    base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    assert.deepEqual(await collect(base+`/runs/${runId}/events`),all);
    const store=new Store(db); assert.equal(store.claim(),undefined);store.close();
  } finally {
    if(worker){worker.kill('SIGTERM');await once(worker,'exit');}
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(dir,{recursive:true,force:true});
  }
});

test('session SSE spans turns, two subscribers converge and resume across a turn boundary',{timeout:15000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-session-'));const db=join(dir,'db.sqlite');const server=createHostServer(db,token);let worker:ReturnType<typeof spawn>|undefined;
 try {
 server.listen(0,'127.0.0.1');await once(server,'listening');const base=`http://127.0.0.1:${(server.address() as any).port}`;
 const post=(path:string,body:any)=>fetch(base+path,{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify(body)});
 const {sessionId}=await (await post('/sessions',{})).json();
 const knowledge=(method:string,body:any)=>fetch(base+`/sessions/${sessionId}/knowledge`,{method,headers:{authorization:`Bearer ${token}`},body:JSON.stringify(body)});
 assert.equal((await knowledge('PUT',{source:'manual',kind:'memory',text:'Remember project Aurora'})).status,204);
 assert.equal((await knowledge('PUT',{source:'manual',kind:'invalid',text:'x'})).status,400);
 assert.equal((await knowledge('DELETE',{source:'manual'})).status,204);

 await post(`/sessions/${sessionId}/turns`,{commandId:'one',text:'first answer'});
 await post(`/sessions/${sessionId}/turns`,{commandId:'two',text:'follow up'});
 const url=base+`/sessions/${sessionId}/events`;
 const desktop=collect(url,0,Infinity,2),mobile=collect(url);
 worker=spawn(process.execPath,['apps/agent-runtime/src/main.ts'],{cwd:process.cwd(),env:{...process.env,YUKII_DB:db,YUKII_MODEL_PROVIDER:'simulator'},stdio:'ignore'});
 const first=await mobile;const tail=await collect(url,first.at(-1).seq);const all=await desktop;
 assert.deepEqual([...first,...tail],all);
 const a=all.reduce(reduceSessionEvent,{sessionId,seq:0,runs:{}});const b=[...first,...first,...tail].reduce(reduceSessionEvent,{sessionId,seq:0,runs:{}});
 assert.deepEqual(a,b);assert.equal(Object.keys(a.runs).length,2);assert.ok(Object.values(a.runs).every((r:any)=>r.status==='completed'));
 const store=new Store(db);assert.equal(store.history(sessionId).length,2);assert.deepEqual(store.sessionEvents(sessionId,0),all);store.close();
 }finally {if(worker){worker.kill('SIGTERM');await once(worker,'exit');}server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
});
