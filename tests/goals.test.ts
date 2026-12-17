import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/host/src/store.ts';
import {changesAfter} from '../packages/host/src/changes.ts';
import {goalReport} from '../packages/harness/src/goal-tool.ts';
function fixture(){const dir=mkdtempSync(join(tmpdir(),'buddy-goal-')),path=join(dir,'host.sqlite'),s=new Store(path);s.acquireRuntime('one');const sid=s.createSession();return {s,sid,path,close:()=>{s.close();rmSync(dir,{recursive:true,force:true});}};}
const start=(s:Store,id:string,opts={})=>s.goalCommand(id,{action:'create',expectedRevision:s.goal(id)?.revision??0,text:'Synthetic goal',...opts})!;
const done=(s:Store,id:string,status:'continue'|'complete'|'blocked'='continue')=>s.complete(id,[],{status,summary:'verified synthetic result'});
test('goal advances only while idle, accounts usage, persists history and stops at completion',()=>{const {s,sid,close}=fixture();try{
 start(s,sid);const first=s.claim()!;assert.equal(first.goalId,s.goal(sid)!.id);assert.equal(s.claim(),undefined);assert.throws(()=>s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision}),/GOAL_BUSY/);
 s.emit(first.id,{type:'model.usage',model:'test',promptTokens:100,completionTokens:20,totalTokens:120});done(s,first.id);assert.equal(s.goal(sid)!.tokens,120);
 const second=s.claim()!;assert.notEqual(second.id,first.id);done(s,second.id,'complete');assert.equal(s.claim(),undefined);assert.equal(s.goal(sid)!.status,'complete');
 const before=s.goal(sid)!;s.goalCommand(sid,{action:'clear',expectedRevision:before.revision});assert.equal(s.goal(sid)!.status,'cleared');assert.ok(changesAfter(s.db,0).some(e=>e.type==='session.goal.changed'&&(e.goal as any).status==='complete'));
 }finally{close();}});
test('human messages cancel active goal turn and take priority; old completion cannot reactivate it',()=>{const {s,sid,close}=fixture();try{
 start(s,sid);const first=s.claim()!;const manual=s.create('human','please stop and answer me',sid);assert.equal(s.goal(sid)!.status,'paused');assert.equal(s.status(first.id),'cancelling');assert.equal(s.claim(),undefined);
 done(s,first.id,'complete');assert.equal(s.goal(sid)!.status,'paused');assert.equal(s.claim()!.id,manual);done(s,manual);assert.equal(s.claim(),undefined);
 }finally{close();}});
test('mode switching and pause fence late progress; resume needs fresh revision and never resets budget',()=>{const {s,sid,close}=fixture();try{
 const created=start(s,sid);const run=s.claim()!;assert.throws(()=>s.goalCommand(sid,{action:'pause',expectedRevision:created.revision}),/GOAL_CONFLICT/);
 s.setMode(sid,'plan',0);assert.equal(s.status(run.id),'cancelling');done(s,run.id);assert.equal(s.goal(sid)!.reason,'mode_changed');
 s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision});assert.equal(s.goal(sid)!.status,'paused');s.setMode(sid,'default',1);
 s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision});assert.equal(s.goal(sid)!.turns,1);assert.ok(s.claim()?.goalId);
 }finally{close();}});
test('turn and time limits block automatic continuation; missing reports and errors do not loop',()=>{const {s,sid,close}=fixture();try{
 start(s,sid,{maxTurns:1});done(s,s.claim()!.id);assert.equal(s.goal(sid)!.reason,'budget_exhausted');assert.equal(s.claim(),undefined);assert.throws(()=>s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision}),/BUDGET_EXHAUSTED/);
 s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision,maxTurns:2});done(s,s.claim()!.id,'complete');

 start(s,sid);const g=s.goals.get(sid)!;g.deadline=Date.now()-1;s.transaction(()=>s.goals.save(g));assert.equal(s.claim(),undefined);assert.equal(s.goal(sid)!.reason,'budget_exhausted');
 start(s,sid);s.complete(s.claim()!.id,[]);assert.equal(s.goal(sid)!.reason,'missing_progress_report');assert.equal(s.claim(),undefined);
 start(s,sid);s.fail(s.claim()!.id,'MODEL_FAILURE');assert.equal(s.goal(sid)!.status,'blocked');assert.equal(s.claim(),undefined);
 }finally{close();}});
test('runtime restart preserves goals but removes authorization and marks interrupted turns uncertain',()=>{const {s,sid,path,close}=fixture();let second:Store|undefined;try{
 start(s,sid);const r=s.claim()!;s.emit(r.id,{type:'model.usage',model:'test',promptTokens:12,completionTokens:2,totalTokens:14});s.releaseRuntime();second=new Store(path);second.acquireRuntime('two');assert.equal(second.goal(sid)!.status,'paused');assert.equal(second.goal(sid)!.reason,'runtime_restarted');assert.equal(second.goal(sid)!.tokens,14);assert.equal(second.status(r.id),'needs_reconciliation');assert.equal(second.claim(),undefined);assert.throws(()=>s.claim(),/LEASE_LOST/);
 second.goalCommand(sid,{action:'resume',expectedRevision:second.goal(sid)!.revision});assert.ok(second.claim()?.goalId);
 }finally{second?.close();close();}});
test('human queued tasks across sessions beat goals; invalid commands do not mutate goal or events',()=>{const {s,sid,close}=fixture();try{
 const g=start(s,sid);const other=s.createSession(),r=s.create('human','question',other);assert.equal(s.claim()!.id,r);done(s,r);assert.equal(s.claim()!.sessionId,sid);
 const before=s.goal(sid);assert.throws(()=>s.goalCommand(sid,{action:'edit',expectedRevision:before!.revision,text:'new'}),/GOAL_BUSY/);assert.deepEqual(s.goal(sid),before);
 assert.throws(()=>s.goalCommand(sid,{action:'resume',expectedRevision:before!.revision,maxTurns:999}),/GOAL_BUSY/);assert.deepEqual(s.goal(sid),before);
 s.goalCommand(sid,{action:'pause',expectedRevision:before!.revision});s.complete(s.db.prepare("SELECT id FROM runs WHERE session_id=? AND status='cancelling'").get(sid)!.id as string);assert.throws(()=>s.goalCommand(sid,{action:'resume',expectedRevision:s.goal(sid)!.revision,maxTurns:999}),/INVALID_GOAL_BUDGET/);
 }finally{close();}});
test('goal progress tool validates reports and refuses revoked goal runs',async()=>{let current=true,result;const t=goalReport(()=>{if(!current)throw Error('revoked');},d=>result=d);assert.equal(t.validate({status:'continue',summary:''}),false);assert.equal(t.validate({status:'complete',summary:'verified'}),true);await t.execute({status:'complete',summary:'verified'},new AbortController().signal);assert.equal(result.status,'complete');current=false;await assert.rejects(()=>t.execute({status:'continue',summary:'more'},new AbortController().signal),/GOAL_INACTIVE/);});

test('pausing goal jobs leaves unrelated background jobs untouched',async()=>{const {s,sid,path,close}=fixture();const {Jobs}=await import('../packages/builtin-tools/src/jobs.ts');const jobs=new Jobs(path);try{
 const goal=start(s,sid);const r=s.claim()!;const insert=jobs.store.db.prepare("INSERT INTO shell_jobs(id,session,request,root,command,status,created,heartbeat,deadline) VALUES(?,?,?,'/tmp','synthetic','running',0,0,0)");
 insert.run('owned',sid,r.id+':call');insert.run('unrelated',sid,'manual:call');done(s,r.id);s.goalCommand(sid,{action:'pause',expectedRevision:s.goal(sid)!.revision});assert.equal(jobs.store.get('owned')!.cancel,1);assert.equal(jobs.store.get('unrelated')!.cancel,0);
 }finally{jobs.close();close();}});

test('Goal API revisions and shared SSE replay synchronize two clients', {timeout:10000},async()=>{
 const {s,sid,path,close}=fixture();const {createHostServer}=await import('../apps/api/src/server.ts');const {once}=await import('node:events');const {readSessionEvents}=await import('../packages/client/src/session-stream.ts');const host=createHostServer(path,'g'.repeat(32)),abort=new AbortController();host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p:string,method='GET',body?:unknown)=>fetch(base+p,{method,headers:{authorization:'Bearer '+'g'.repeat(32),'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});
 try{const route=`/sessions/${sid}/goal`;assert.equal((await req(route,'PUT',{action:'create',text:'test'})).status,400);const r=await req(route,'PUT',{action:'create',text:'test',expectedRevision:0});assert.equal(r.status,200);const {goal}=await r.json();assert.equal(goal.owner,undefined);
 assert.equal((await req(route,'PUT',{action:'pause',expectedRevision:0})).status,409);
 async function collect(){const res=await req(`/sessions/${sid}/events?settings=1&changesAfter=0`);const items=[];for await(const e of readSessionEvents(res.body)){if(e.change?.type==='session.goal.changed'){items.push(e.change);if(e.change.goal.status==='paused')return items;}}}
 const both=Promise.all([collect(),collect()]);assert.equal((await req(route,'PUT',{action:'pause',expectedRevision:goal.revision})).status,200);const [a,b]=await both;assert.deepEqual(a,b);assert.deepEqual(a.map(e=>e.goal.status),['active','paused']);
 const reopened=new Store(path);assert.equal(reopened.goal(sid)!.status,'paused');reopened.close();
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));close();}
});

test('legacy token caps are ignored while cumulative usage remains available',()=>{const {s,sid,close}=fixture();try{
 start(s,sid);const g=s.goals.get(sid)!;s.db.prepare('UPDATE goals SET body=? WHERE session_id=?').run(JSON.stringify({...g,maxTokens:1}),sid);
 assert.equal('maxTokens' in s.goal(sid)!,false);assert.equal('maxTokens' in s.goals.all()[0],false);
 const first=s.claim()!;s.emit(first.id,{type:'model.usage',model:'test',promptTokens:90000,completionTokens:2,totalTokens:90002});done(s,first.id);
 assert.equal(s.goal(sid)!.tokens,90002);assert.equal(s.goal(sid)!.status,'active');const next=s.claim()!;assert.ok(next);done(s,next.id,'complete');
 assert.equal(s.goal(sid)!.status,'complete');assert.equal(s.goal(sid)!.tokens,90002);
 }finally{close();}});

test('mixed Goal snapshots survive source changes, drive every turn and synchronize controls',async()=>{
 const {s,sid,path,close}=fixture();const {createHostServer}=await import('../apps/api/src/server.ts');const {once}=await import('node:events');const host=createHostServer(path,'x'.repeat(32));host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=async(route,method='GET',body?)=>{const r=await fetch(base+route,{method,headers:{authorization:'Bearer '+'x'.repeat(32),'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,value:r.status===204?null:await r.json()};};
 try{
 await req(`/sessions/${sid}/knowledge`,'PUT',{source:'Synthetic',kind:'document',text:'ORIGINAL_GOAL_MATERIAL'});
 const ref=(await req(`/sessions/${sid}/knowledge`)).value[0];const materials=[{scope:'session',source:ref.source,revision:ref.revision}],references=[{id:'briefing',version:'1.0.0'}];
 const route=`/sessions/${sid}/goal`,body={action:'create',expectedRevision:0,text:'Summarize',materials,references,layout:[{type:'skill',index:0},{type:'text',text:'Summarize'},{type:'material',index:0}]};
 assert.equal((await req(route,'PUT',{...body,materials:[{...materials[0],revision:'0'.repeat(64)}]})).status,409);assert.equal(s.goal(sid),null);
 const created=await req(route,'PUT',body);assert.equal(created.status,200);assert.ok(!JSON.stringify(created.value).includes('ORIGINAL_GOAL_MATERIAL'));
 await req(`/sessions/${sid}/knowledge`,'PUT',{source:'Synthetic',kind:'document',text:'CHANGED'});
 for(let i=0;i<2;i++){const r=s.claim()!;assert.equal(JSON.parse(r.inputMaterials)[0].body,'ORIGINAL_GOAL_MATERIAL');assert.equal(JSON.parse(r.messageReferences)[0].id,'briefing');assert.ok(s.goals.get(sid)!.context!.manifests.some(m=>m.id==='briefing'));done(s,r.id,i?'complete':'continue');}
 assert.equal(s.goal(sid)!.status,'complete');const current=s.goal(sid)!;
 assert.equal((await req(route,'PUT',{...body,action:'edit',expectedRevision:current.revision,text:'Edited',layout:[{type:'skill',index:0},{type:'text',text:'Edited'},{type:'material',index:0}]})).status,200);
 assert.equal(s.goals.get(sid)!.context!.materials[0].body,'ORIGINAL_GOAL_MATERIAL');
 assert.equal((await req(route,'PUT',{action:'clear',expectedRevision:s.goal(sid)!.revision})).status,200);assert.equal(s.goal(sid)!.status,'cleared');assert.equal(s.claim(),undefined);
 assert.ok(!JSON.stringify(changesAfter(s.db,0)).includes('ORIGINAL_GOAL_MATERIAL'));
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));close();}
});


test('goal history paginates without overlap and stays session scoped after clearing',()=>{const {s,sid,close}=fixture();try{
 const other=s.createSession();start(s,other,{text:'OTHER PRIVATE GOAL'});
 for(let i=0;i<18;i++){start(s,sid,{text:'history '+i});s.goalCommand(sid,{action:'clear',expectedRevision:s.goal(sid)!.revision});}
 const first=s.goalHistory(sid),second=s.goalHistory(sid,first.next!);assert.equal(first.items.length,30);assert.equal(second.items.length,6);assert.equal(second.next,null);
 const items=[...first.items,...second.items];assert.equal(new Set(items.map(i=>i.seq)).size,36);assert.ok(items.every(i=>i.goal!.sessionId===sid));assert.equal(first.items[0].goal!.status,'cleared');assert.ok(!JSON.stringify(items).includes('owner'));
 assert.throws(()=>s.goalHistory(sid,NaN),/INVALID_CURSOR/);assert.throws(()=>s.goalHistory('missing'),/SESSION_NOT_FOUND/);
 }finally{close();}});

test('goal receipt acknowledges the submitted status and asks for the final reply', async () => {
  const tool = goalReport(() => {}, () => {});
  const receipt = await tool.execute(
    {status:'complete', summary:'交接文档已保存'},
    new AbortController().signal,
  );
  assert.equal(receipt.recorded, true);
  assert.equal(receipt.status, 'complete');
  assert.match(receipt.next, /Do not report again/);
});

test('only the next automatic turn inherits the last Goal summary', () => {
  const { s, sid, close } = fixture();
  try {
    start(s, sid);
    const first = s.claim()!;
    assert.doesNotMatch(first.input, /上轮模型进度/);
    s.complete(first.id, [], { status: 'continue', summary: 'cursor-A' });
    const second = s.claim()!;
    assert.match(second.input, /cursor-A/);
    assert.equal(s.goal(sid)?.text, 'Synthetic goal');
    s.complete(second.id, [], { status: 'continue', summary: 'cursor-B' });
    const third = s.claim()!;
    assert.match(third.input, /cursor-B/);
    assert.doesNotMatch(third.input, /cursor-A/);
    done(s, third.id, 'complete');
    start(s, sid);
    assert.doesNotMatch(s.claim()!.input, /cursor-/);
  } finally {
    close();
  }
});

import {updatePlan} from '../packages/harness/src/update-plan.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
import {createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';

test('progress is optional, cancellable, and separate from plan approval',async()=>{
  assert.equal(modeTools('default',[updatePlan]).length,1);
  for(const mode of ['ask','plan'] as const)assert.equal(modeTools(mode,[updatePlan]).length,0);
  const item={step:'verify',status:'in_progress'};
  for(const plan of [[],[item,item],[{...item,step:' '}],[{...item,status:'other'}],[null]])
    assert.equal(updatePlan.validate({plan}),false);
  const value={plan:[item,{step:'deliver',status:'pending'}]};
  assert.ok(updatePlan.validate(value));
  await assert.rejects(updatePlan.execute(value,AbortSignal.abort()));
});

test('latest valid checklist replays and carries across turns only within its goal',()=>{
  const {s,sid,close}=fixture();
  try {
    start(s,sid);
    const first=s.claim()!;
    for(const step of ['old-step','new-step','failed-step']){
      const plan=[{step,status:'completed'}];
      s.emit(first.id,{type:'tool.start',callId:step,name:'update_plan'});
      s.emit(first.id,{type:'tool.result',callId:step,name:'update_plan',isError:step==='failed-step',
        result:JSON.stringify({ok:true,value:{plan}})});
    }
    done(s,first.id);
    const view=createSessionProjection(sid);
    for(const event of s.sessionEvents(sid,0))applySessionEvent(view,event);
    assert.deepEqual(view.runs[0].progress,[{step:'new-step',status:'completed'}]);
    const next=s.claim()!;
    assert.match(next.input,/new-step/);
    assert.doesNotMatch(next.input,/old-step|failed-step/);
    done(s,next.id,'complete');
    start(s,sid);
    assert.doesNotMatch(s.claim()!.input,/new-step/);
  } finally {close();}
});
