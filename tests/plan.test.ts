import {phoneWork} from "../packages/host/src/phone-workspace.ts";
import {planningTools} from "../packages/harness/src/planning.ts";
import {runTurn} from "../packages/harness/src/index.ts";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/host/src/store.ts';
import {changeProject} from '../packages/host/src/project.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {parsePlan} from '../packages/harness/src/modes.ts';
import {applySessionEvent,createSessionProjection} from '../packages/client/src/session-stream.ts';

const plan='## 计划：整理资料\n1. 读取文件\n2. 写入 final.txt';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'buddy-plan-')),path=join(dir,'host.sqlite');
 const s=new Store(path),sid=s.createSession();
 t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});
 return {s,sid,path};
}
function ready(s:Store,sid:string){
 const id=s.create('first','/plan 整理',sid,[],undefined,[{scope:'session',source:'brief',revision:'x'}],
  refs=>refs.map(r=>({...r,kind:'document',body:'original'})));
 s.claim();s.emit(id,{type:'message.delta',messageId:'answer-0',text:plan});
 s.complete(id,[{role:'assistant',content:plan}]);
 return id;
}
test('only a complete numbered Plan answer produces a card',t=>{
 assert.deepEqual(parsePlan(plan),{title:'整理资料',steps:['读取文件','写入 final.txt']});
 for(const text of ['请提供资料','1. 示例',plan+'\n还有疑问',plan.replace('2.','3.'),plan+'x'.repeat(4096)])assert.equal(parsePlan(text),undefined);
 const {s,sid}=fixture(t);
 const run=s.create('plain','chat',sid);s.claim();s.complete(run,[{role:'assistant',content:plan}]);
 assert.ok(!s.events(run,0).some(e=>e.payload.type==='plan.ready'));
 assert.throws(()=>s.executePlan(sid,run,0,0),/PLAN_STALE/);
});
test('stale, cross-session and changed workspace plans cannot execute',t=>{
 const {s,sid,path}=fixture(t),id=ready(s,sid);
 assert.throws(()=>s.executePlan(s.createSession(),id,1,0),/PLAN_STALE/);
 assert.throws(()=>s.executePlan(sid,id,0,0),/MODE_CONFLICT/);
 s.setPermission(sid,'always',0);
 assert.throws(()=>s.executePlan(sid,id,1,0),/PERMISSION_CONFLICT/);
 changeProject(s,path,sid,null,1);
 const view=createSessionProjection(sid);
 for(const e of s.sessionEvents(sid,0))applySessionEvent(view,e);
 assert.equal(view.runs[0].planInvalidated,true);
 assert.throws(()=>s.executePlan(sid,id,1,2),/PLAN_STALE/);
 assert.equal(s.mode(sid).mode,'plan');
});
test('a follow-up immediately supersedes an older card',t=>{
 const {s,sid}=fixture(t),id=ready(s,sid);
 s.create('followup','改成其他文件',sid);
 assert.throws(()=>s.executePlan(sid,id,1,0),/PLAN_STALE/);
});
test('two simultaneous starts enqueue one default turn with current permission, exact plan and attached snapshot',async t=>{
 const {s,sid,path}=fixture(t),id=ready(s,sid),token='x'.repeat(32);
 s.setPermission(sid,'always',0);
 const host=createHostServer(path,token);host.listen(0,'127.0.0.1');await once(host,'listening');
 try{
  const start=async()=>{
   const r=await fetch('http://127.0.0.1:'+host.address().port+'/sessions/'+sid+'/plans/'+id+'/execute',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({expectedModeRevision:1,expectedPermissionRevision:1,text:'untrusted override'})});
   assert.equal(r.status,202);return (await r.json()).runId;
  };
  const ids=await Promise.all([start(),start()]);assert.equal(ids[0],ids[1]);
  const run=s.claim()!;
  assert.equal(run.id,ids[0]);assert.ok(run.input.endsWith(plan));assert.ok(!run.input.includes('override'));
  assert.equal(JSON.parse(run.inputMaterials)[0].body,'original');
  assert.equal(s.db.prepare('SELECT permission FROM runs WHERE id=?').get(run.id)?.permission,'always');
  assert.equal(run.mode,'default');assert.equal(s.mode(sid).mode,'default');
  const view=createSessionProjection(sid);
  for(const e of s.sessionEvents(sid,0))applySessionEvent(view,e);
  assert.equal(view.runs.length,2);assert.deepEqual(view.runs[0].plan,parsePlan(plan));assert.equal(view.runs[1].planId,id);
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});
test('cancelling a plan retires the card across replay and re-entry without starting a run',t=>{
 const {s,sid}=fixture(t),id=ready(s,sid);
 s.setMode(sid,'default',1);
 assert.equal(s.mode(sid).mode,'default');
 assert.equal(s.db.prepare('SELECT ready_plan FROM sessions WHERE id=?').get(sid)?.ready_plan,null);
 s.setMode(sid,'plan',2);
 assert.throws(()=>s.executePlan(sid,id,3,0),/PLAN_STALE/);
 assert.equal(s.claim(),undefined);
 const view=createSessionProjection(sid);
 for(const event of s.sessionEvents(sid,0))applySessionEvent(view,event);
 assert.equal(view.runs[0].planInvalidated,true);
});


test('agent clarification and full Markdown survive replay and phone edits before Goal approval',t=>{
 const {s,sid}=fixture(t);
 s.acquireRuntime('worker');
 const first=s.create('question','先讨论预算',sid);
 s.claim();
 s.enterPlanning(first,sid);
 const receipt=(name:string,value:object,content:string)=>[
  {role:'assistant',tool_calls:[{id:'call',type:'function',function:{name,arguments:'{}'}}]},
  {role:'tool',tool_call_id:'call',content:JSON.stringify({ok:true,value})},
  {role:'assistant',content}
 ];
 s.complete(first,receipt('request_user_input',{question:'场地？',options:['室内','户外']},'场地？'));
 assert.throws(()=>s.executePlan(sid,first,1,0),/PLAN_STALE/);
 const second=s.create('answer','室内',sid);
 s.claim();
 const doc='## 预算\n'+'详细要求'.repeat(1200);
 s.complete(second,receipt('submit_plan',{title:'预算'},doc));
 const edit=phoneWork(s,sid,0,'phone',{action:'revisePlan',modeRevision:'1',run:second,markdown:doc+'修订'});
 assert.throws(()=>s.executePlan(sid,second,1,0),/PLAN_STALE/);
 const view=createSessionProjection(sid);
 for(const e of s.sessionEvents(sid,0))applySessionEvent(view,e);
 assert.equal(view.runs[0].mode,'plan');
 assert.deepEqual(view.runs[0].question?.options,['室内','户外']);
 assert.equal(view.runs[1].plan?.markdown,doc);
 assert.equal(view.runs[2].plan?.version,2);
 assert.equal(s.claim(),undefined);
 const approve=()=>phoneWork(s,sid,0,'phone',{action:'goalPlan',modeRevision:'1',goalRevision:'0',run:edit.runId});
 approve();
 assert.throws(approve,/PLAN_STALE/);
 assert.throws(()=>s.executePlan(sid,edit.runId,1,0),/PLAN_STALE/);
 const execution=s.claim()!;
 assert.ok(execution.input.includes(doc+'修订'));
 assert.equal(s.canPlan(execution.id),false);
});

test('planning boundaries reject invalid choices and a late switch after writing',t=>{
 const {s,sid}=fixture(t);
 const id=s.create('initial','执行',sid);s.claim();
 s.emit(id,{type:'tool.start',name:'write',callId:'w'});
 assert.throws(()=>s.enterPlanning(id,sid),/PLAN_ALREADY_EXECUTING/);
 assert.equal(s.mode(sid).mode,'default');
 const tools=planningTools('plan',()=>assert.fail());
 assert.ok(tools.every(tool=>tool.exclusive));
 assert.equal(tools.find(tool=>tool.name==='request_user_input')!.validate({question:'?',options:['a','a']}),false);
 assert.equal(tools.find(tool=>tool.name==='submit_plan')!.validate({title:'预算',markdown:'  '}),false);
});

test('a mixed entry batch cannot write and refreshed planning tools finish without another model call',async()=>{
 let entered=false,writes=0,step=0;
 const enter=planningTools('default',()=>{entered=true});
 const planTools=planningTools('plan',()=>assert.fail());
 const call=(name:string,args:object)=>({id:name+step,type:'function' as const,function:{name,arguments:JSON.stringify(args)}});
 const transcript=await runTurn({
  input:'拟定方案',context:[],emit:()=>{},
  tools:[...enter,{name:'write',description:'write',parameters:{},validate:()=>true,execute:async()=>++writes}],
  refreshTools:async()=>entered?planTools:undefined,
  model:async(messages,tools)=>{
   const entry=call('enter_plan_mode',{reason:'需要审阅'});
   if(step++===0)return {role:'assistant',content:null,tool_calls:[entry,call('write',{})]};
   if(step===2){
    assert.equal(entered,false);
    assert.match(messages.at(-1)!.content!,/CALL_TOOL_ALONE/);
    return {role:'assistant',content:null,tool_calls:[entry]};
   }
   assert.equal(step,3);
   assert.deepEqual(tools.map(t=>t.name),['request_user_input','submit_plan']);
   return {role:'assistant',content:null,tool_calls:[call('submit_plan',{title:'方案',markdown:'## 测试'})]};
  }
 });
 assert.equal(writes,0);
 assert.equal(transcript.at(-1)?.content,'## 测试');
});
