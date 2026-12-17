import {test} from 'node:test';import assert from 'node:assert/strict';
import {fitRequest,requestEstimate,budgetFromEnv,measurePrefix} from '../packages/context/src/request-budget.ts';
import {prepareContext} from '../packages/context/src/index.ts';
import {runTurn,type Tool} from '../packages/harness/src/index.ts';
import {createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import type {ChatMessage} from '../packages/contracts/src/index.ts';
const budget={windowTokens:12000,outputTokens:1000,safetyTokens:1000};
const tool:Tool={name:'lookup',description:'lookup',parameters:{type:'object'},validate:()=>true,execute:async()=>null};
const call={id:'call1',type:'function' as const,function:{name:'lookup',arguments:'{}'}};
test('budget counts UTF-8 messages and tool schemas, reserves output, and protects current prompt',()=>{
 assert.ok(requestEstimate([{role:'user',content:'你好'}],[]).inputTokens>requestEstimate([{role:'user',content:'hi'}],[]).inputTokens);
 assert.ok(requestEstimate([], [tool]).toolTokens>0);
 assert.throws(()=>fitRequest([],[{role:'user',content:'x'.repeat(12000)}],[tool],budget),/TURN_CONTEXT_LIMIT/);
 assert.throws(()=>fitRequest([],[{role:'user',content:'hello'}],[{...tool,description:'x'.repeat(12000)}],budget),/TURN_CONTEXT_LIMIT/);
 assert.throws(()=>budgetFromEnv({YUKII_CONTEXT_WINDOW_TOKENS:'NaN'}),/INVALID_CONTEXT_BUDGET/);
 assert.throws(()=>budgetFromEnv({YUKII_MAX_OUTPUT_TOKENS:'65536'}),/INVALID_CONTEXT_BUDGET/);
});
test('recent oversized turns survive as honest references without orphan tool messages or transcript mutation',()=>{
 const turns:ChatMessage[][]=[0,1].map(i=>[{role:'user',content:'任务'+i},{role:'assistant',content:null,tool_calls:[call]},{role:'tool',tool_call_id:call.id,content:'data'.repeat(15000)},{role:'assistant',content:'尚未发送，等待确认 '+i}]);
 const before=JSON.stringify(turns),prepared=prepareContext(turns,[],'',16000);
 assert.equal(prepared.excerptedTurns,2);assert.equal(prepared.omittedTurns,0);assert.ok(prepared.messages.some(m=>m.content?.includes('等待确认 1')));
 assert.equal(prepared.messages.some(m=>m.role==='tool'),false);
 const result=fitRequest([{role:'system',content:'policy'},...turns.flat()],[{role:'user',content:'继续核对'}],[],{...budget,windowTokens:24000});
 assert.equal(result.diagnostic.excerptedGroups,2);assert.equal(result.messages.at(-1)?.content,'继续核对');assert.equal(JSON.stringify(turns),before);
 assert.ok(result.diagnostic.inputTokens+result.diagnostic.outputTokens+result.diagnostic.safetyTokens<=24000);
});
test('active tool outputs shrink only in model request while tool ids and raw results remain intact',async()=>{
 let n=0;const requests:ChatMessage[][]=[],events:any[]=[];
 const result=await runTurn({input:'keep exact input',context:[{role:'system',content:'policy'}],budget,tools:[{...tool,execute:async()=>({text:'x'.repeat(20000)+'END_MARKER'})}],emit:e=>events.push(e),model:async(messages)=>{requests.push(structuredClone(messages));return n++===0?{role:'assistant',content:null,tool_calls:[call]}:{role:'assistant',content:'done'};}});
 const outgoing=requests[1].find(m=>m.role==='tool')!;assert.equal(outgoing.tool_call_id,call.id);assert.ok(outgoing.content?.includes('outputTruncated'));assert.ok(outgoing.content?.includes('END_MARKER'));
 assert.ok(result.find(m=>m.role==='tool')!.content!.length>20000);assert.equal(events.filter(e=>e.type==='context.budget')[1].shortenedToolResults,1);
 assert.equal(requests[1][1].content,'keep exact input');
});
test('budget diagnostics replay on two client projections without leaking source text',()=>{
 const a=createSessionProjection('s'),b=createSessionProjection('s'),diagnostic=fitRequest([],[{role:'user',content:'private text'}],[],budget).diagnostic;
 const e={sessionId:'s',seq:1,event:{schemaVersion:1,runId:'r',seq:1,payload:{type:'context.budget',...diagnostic}}};
 applySessionEvent(a,e);applySessionEvent(b,e);assert.deepEqual(a,b);assert.equal(JSON.stringify(a).includes('private text'),false);
});

test('usage applies only to an exact prefix and matching tools; diagnostics contain no prompt data',()=>{
 const history:ChatMessage[]=[{role:'user',content:'private'.repeat(1000)}];
 const input:ChatMessage[]=[{role:'user',content:'new question'}];
 const prefix=measurePrefix([...history,...input],[tool],1200);
 const next:ChatMessage[]=[...input,{role:'assistant',content:null,tool_calls:[call]},
  {role:'tool',tool_call_id:call.id,content:'result'.repeat(800)}];
 assert.equal(fitRequest(history,next,[tool],budget).diagnostic.excerptedGroups,1);
 const fitted=fitRequest(history,next,[tool],budget,prefix);
 assert.deepEqual(fitted.messages,[...history,...next]);
 assert.equal(fitted.diagnostic.method,'usage-prefix');
 assert.equal(fitted.diagnostic.inputTokens,1200+requestEstimate(next.slice(1),[]).inputTokens);
 assert.ok(!JSON.stringify(fitted.diagnostic).includes('private'));
 assert.equal(fitRequest(history,next,[{...tool,description:'changed'}],budget,prefix).diagnostic.method,'utf8-conservative');
 assert.equal(fitRequest([{role:'user',content:'changed'}],next,[tool],budget,prefix).diagnostic.method,'utf8-conservative');
 for(const n of [0,-1,NaN,1.5])assert.equal(measurePrefix(input,[tool],n),undefined);
});

test('continuation and retrieval usage never calibrate an unrelated tool step',async()=>{
 for(const kind of ['retrieval','continuation','answer']){
  const events:any[]=[];let step=0;
  await runTurn({context:[],input:'test',tools:[tool],budget,emit:e=>events.push(e),model:async(_,__,emit)=>{
   if(step++)return {role:'assistant',content:'done'};
   if(kind==='continuation')emit({type:'context.budget',...fitRequest([],[],[],budget).diagnostic});
   emit({type:'model.usage',purpose:kind==='retrieval'?'retrieval':'answer',model:'fixture',promptTokens:90,completionTokens:10,totalTokens:100});
   return {role:'assistant',content:null,tool_calls:[call]};
  }});
  assert.equal(events.filter(e=>e.type==='context.budget').at(-1).method,kind==='answer'?'usage-prefix':'utf8-conservative');
 }
});
