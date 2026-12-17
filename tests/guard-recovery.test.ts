import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {builtinPolicy} from '../packages/host/src/builtin-policy.ts';
import {rankMemories} from '../packages/context/src/semantic.ts';
import {defaultBudget} from '../packages/context/src/request-budget.ts';
import {runTurn} from '../packages/harness/src/index.ts';

test('dangerous builtins require individual decisions, including patch deletes',async()=>{
 const s=new Store(':memory:');
 try{
  const sid=s.createSession(),id=s.create('one','one',sid);s.claim();
  const auth=(name:string,args={})=>builtinPolicy(s,id,[{name,description:'',parameters:{},validate:()=>true,execute:async()=>{}}])[0].authorize!(args,new AbortController().signal,{callId:name});
  await auth('read');
  for(const name of ['delete','bash','job_kill','apply_patch'])
   await assert.rejects(auth(name,{patch:'*** Begin Patch\n*** Delete File: test.txt\n*** End Patch'}),/APPROVAL_PENDING/);
  await assert.rejects(auth('unknown'),/BUILTIN_DENIED/);
 }finally{s.close();}
});

test('pre-model restart retains tool results without repeating side effects',async()=>{
 const s=new Store(':memory:');let effects=0,requests=0;
 try{
  s.acquireRuntime('one');const sid=s.createSession(),id=s.create('one','one',sid);s.claim();
  const options={input:'one',context:[],tools:[{name:'write',description:'',parameters:{},validate:()=>true,execute:async()=>++effects}],
   emit:p=>s.emit(id,p),beforeModel:t=>s.saveModel(id,t,[]),
   model:async messages=>{
    if(++requests===1)return {role:'assistant' as const,content:null,tool_calls:[{id:'write',type:'function' as const,function:{name:'write',arguments:'{}'}}]};
    assert.equal(messages.at(-1).role,'tool');
    if(requests===2)throw Error('simulate crash');
    return {role:'assistant' as const,content:'ok'};
   }};
  await assert.rejects(runTurn(options),/simulate crash/);
  s.releaseRuntime();s.acquireRuntime('two');assert.equal(s.claim()?.id,id);
  const transcript=await runTurn({...options,resume:s.checkpoint(id)!.turn});
  assert.equal(effects,1);assert.equal(transcript.at(-1)?.content,'ok');
  assert.equal(s.events(id,0).filter(e=>e.payload.type==='turn/start').length,1);
  s.emit(id,{type:'message.delta',messageId:'answer',text:'o'});
  s.releaseRuntime();s.acquireRuntime('three');assert.equal(s.status(id),'needs_reconciliation');
 }finally{s.close();}
});

test('semantic ranking accepts only candidate indices and falls back on malformed output',async()=>{
 const rows=Array.from({length:8},(_,i)=>({source:String(i),kind:'memory',body:'example'}));
 for(const response of ['[7,7]','[999]','invalid']){
  const result=await rankMemories('query',[rows],defaultBudget,async()=>response);
  assert.equal(result[0].source,response==='[7,7]'?'7':'0');
  assert.equal(new Set(result).size,result.length);
 }
});

test('missing remote receipts stay unknown through restarts, successful returns stay recorded',()=>{
 const s=new Store(':memory:');
 try{
  s.acquireRuntime('a');const sid=s.createSession(),run=s.create('remote','check',sid);s.claim();
  for(const call of ['first','second']){
   const id=s.approvals.request(run,'office',call,'test',{});
   s.approvals.resolve(sid,id,'approved');s.approvals.consume(id);
   if(call==='first')s.emit(run,{type:'tool.result',callId:call,name:'test',isError:false,result:'{}'});
  }
  for(const owner of ['b','c']){s.releaseRuntime();s.acquireRuntime(owner);assert.equal(s.claim(),undefined);}
  assert.equal(s.status(run),'needs_reconciliation');
  assert.deepEqual(s.events(run,0).map(e=>e.payload).filter(p=>p.type==='operation.status').map(p=>p.state),['returned','unknown']);
 }finally{s.close();}
});
