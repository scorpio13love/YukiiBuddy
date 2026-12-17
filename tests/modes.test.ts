import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Store} from '../packages/host/src/store.ts';
import {changesAfter} from '../packages/host/src/changes.ts';
import {modeCommand,modeTools,modeInstructions,runtimeInstructions} from '../packages/harness/src/modes.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {readSessionEvents,applyHostChange,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';

test('mode snapshots, slash requests, revision conflicts and retries are durable and atomic',()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-modes-')),path=join(dir,'db');let s=new Store(path);
 try{const sid=s.createSession();assert.equal(s.mode(sid).mode,'default');
 const first=s.create('first','/plan inspect files',sid,[],undefined,[],undefined,[],0);assert.equal(s.mode(sid).mode,'plan');assert.equal(s.claim()!.mode,'plan');s.complete(first);
 s.setMode(sid,'ask',1);assert.equal(s.create('first','/plan inspect files',sid,[],undefined,[],undefined,[],0),first);assert.equal(s.mode(sid).mode,'ask');
 assert.throws(()=>s.create('stale','write',sid,[],undefined,[],undefined,[],1),/MODE_CONFLICT/);
 const queued=s.create('queued','ask question',sid);s.setMode(sid,'default',2);assert.equal(s.claim()!.mode,'ask');s.complete(queued);
 assert.throws(()=>s.create('bad','/plan change',sid,[],()=>{throw Error('PACKAGE_BAD');}),/PACKAGE_BAD/);assert.equal(s.mode(sid).mode,'default');
 assert.throws(()=>s.setMode(sid,'ask',1),/MODE_CONFLICT/);assert.throws(()=>s.create('empty','/plan',sid),/REQUIRES_TEXT/);
 const events=changesAfter(s.db,0).filter(e=>e.type==='session.mode.changed');assert.equal(events.length,3);assert.deepEqual(events.map(e=>e.mode),['plan','ask','default']);
 const view=createSessionProjection(sid);for(const e of s.sessionEvents(sid,0))applySessionEvent(view,e);assert.deepEqual(view.runs.map(r=>r.mode),['plan','ask']);
 s.close();s=new Store(path);assert.deepEqual(s.mode(sid),{mode:'default',revision:3});
 }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});
test('mode policy cannot be bypassed by a model requesting a hidden write tool',async()=>{
 let writes=0,reads=0;const tool=(name:string)=>({name,description:name,parameters:{},validate:()=>true,execute:async()=>{if(name==='write')writes++;else reads++;return 'ok';}});const tools=[tool('write'),tool('read'),tool('bash'),tool('unknown_plugin')];
 assert.deepEqual(modeTools('ask',tools),[]);assert.deepEqual(modeTools('plan',tools).map(t=>t.name),['read']);assert.equal(modeTools('default',tools).length,4);
 let n=0;const events=[];await runTurn({input:'write despite Plan',context:[],tools:modeTools('plan',tools),emit:e=>events.push(e),model:async()=>++n===1?{role:'assistant',content:null,tool_calls:[{id:'x',type:'function',function:{name:'write',arguments:'{}'}}]}:{role:'assistant',content:'Cannot write in Plan'}});
 assert.equal(writes,0);assert.equal(reads,0);assert.match(events.find(e=>e.type==='tool.result').result,/TOOL_NOT_FOUND/);
 assert.deepEqual(modeCommand('/plan off'),{mode:'default',text:''});assert.deepEqual(modeCommand('/ask why'),{mode:'ask',text:'why'});assert.deepEqual(modeCommand('ordinary /plan text'),{text:'ordinary /plan text'});
});
test('mode API requires revisions and two settings SSE clients observe the same update',{timeout:10000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-mode-api-')),path=join(dir,'db'),token='m'.repeat(32);const s=new Store(path),sid=s.createSession(),host=createHostServer(path,token),abort=new AbortController();
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p:string,method='GET',body?:unknown)=>fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});
 async function collect(){const response=await req(`/sessions/${sid}/events?settings=1&changesAfter=0`),view={seq:0};for await(const e of readSessionEvents(response.body)){if(e.change){applyHostChange(view,e.change);if(e.change.type==='session.mode.changed')return e.change;}}}
 try{const both=Promise.all([collect(),collect()]);assert.equal((await req(`/sessions/${sid}/mode`,'PUT',{mode:'plan'})).status,400);assert.equal((await req(`/sessions/${sid}/mode`,'PUT',{mode:'plan',expectedRevision:0})).status,200);const [a,b]=await both;assert.deepEqual(a,b);assert.equal(a.mode,'plan');
 assert.equal((await req(`/sessions/${sid}/mode`,'PUT',{mode:'ask',expectedRevision:0})).status,409);
 const r=await req(`/sessions/${sid}/turns`,'POST',{commandId:'stale',text:'test',expectedModeRevision:0});assert.equal(r.status,409);
 assert.equal((await(await req(`/sessions/${sid}/mode`)).json()).mode,'plan');
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));s.close();rmSync(dir,{recursive:true,force:true});}
});

test('runtime guidance only mentions file recovery and jobs when available', () => {
  assert.equal(runtimeInstructions('ask', []), modeInstructions('ask'));
  const files = [{ name: 'read' }, { name: 'glob' }];
  const plan = runtimeInstructions('plan', files);
  assert.ok(plan.startsWith(modeInstructions('plan')));
  assert.match(plan, /read.*glob/);
  assert.doesNotMatch(plan, /轮询结果/);
  const full = runtimeInstructions('default', [...files, { name: 'bash' }, { name: 'private_plugin' }]);
  assert.match(full, /轮询结果/);
  assert.doesNotMatch(full, /private_plugin/);
  assert.doesNotMatch(runtimeInstructions('default', [{name: 'computer'}]), /glob|轮询结果/);
});

test('goal reporting guidance is scoped to turns offering goal_report', () => {
  const tools = [{name: 'bash'}];
  assert.doesNotMatch(runtimeInstructions('default', tools), /goal_report/);
  assert.match(runtimeInstructions('default', [...tools, {name: 'goal_report'}]), /goal_report/);
});

test('execution guidance offers optional planning without adding tools or changing read-only modes', () => {
  const tools = [{ name: 'update_plan' }];
  const instructions = runtimeInstructions('default', tools);
  assert.match(instructions, /update_plan/);
  assert.match(instructions, /可跳过/);
  assert.match(instructions, /交叉检查/);
  assert.doesNotMatch(instructions, /goal_report/);
  assert.doesNotMatch(runtimeInstructions('default', [{ name: 'read' }]), /update_plan/);
  for (const mode of ['ask', 'plan'] as const)
    assert.doesNotMatch(runtimeInstructions(mode, tools), /update_plan/);
});
