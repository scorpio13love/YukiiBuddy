import {fitRequest} from '../packages/context/src/request-budget.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {summaryTurn} from '../packages/context/src/summary-input.ts';
import {buildContext} from '../packages/context/src/compact.ts';
import {Store} from '../packages/host/src/store.ts';
import type {ChatMessage} from '../packages/contracts/src/index.ts';
test('oversized summary data is bounded, explicit, and preserves final requests and failure observations',()=>{
 const messages:ChatMessage[]=[{role:'user',content:'请核对后再发送，不要假装完成。'},...Array.from({length:100},(_,i)=>({role:'tool' as const,tool_call_id:'call'+i,content:'synthetic output '.repeat(1000)})),{role:'tool',tool_call_id:'failure',content:'ERROR: SEND_DENIED'}, {role:'assistant',content:'尚未发送，需要用户确认。'}];
 const before=JSON.stringify(messages),result=summaryTurn(messages,1);
 assert.ok(JSON.stringify(result).length<=20000);assert.equal(result.truncated,true);assert.ok(JSON.stringify(result).includes('SEND_DENIED'));assert.ok(JSON.stringify(result).includes('尚未发送'));assert.ok(JSON.stringify(result).includes('请核对'));assert.equal(JSON.stringify(messages),before);
});
test('a huge turn no longer blocks the summary cursor and originals stay intact',async()=>{
 const store=new Store(':memory:'),sid=store.createSession();try{
  for(let i=0;i<4;i++){const id=store.create('summary-large-'+i,'test',sid);store.claim();store.complete(id,[{role:'user',content:'请求'+i},{role:'assistant',content:'synthetic '.repeat(i===0?5000:2)+' 尚未发送'}]);}
  const original=JSON.stringify(store.history(sid)),events:any[]=[],inputs:any[]=[];
  await buildContext({store,sessionId:sid,sources:[],instructions:'',threshold:2000,emit:e=>events.push(e),summarize:async messages=>{const input=JSON.parse(messages[1].content!);inputs.push(input);return '历史部分内容已截断；尚未发送。';}});
  assert.equal(store.summary(sid)?.throughTurn,2);assert.ok(inputs[0].turns[0].truncated);assert.equal(events.some(e=>e.type==='context.compaction_failed'),false);assert.equal(JSON.stringify(store.history(sid)),original);
 }finally{store.close();}
});

test('Chinese batches fit the actual summary budget including the previous summary',async()=>{
 const store=new Store(':memory:'),sessionId=store.createSession();
 const summaryBudget={windowTokens:12000,outputTokens:1500,safetyTokens:1000};
 try{
  for(let i=0;i<6;i++){
   const id=store.create('batch-'+i,'test',sessionId);store.claim();
   store.complete(id,[{role:'user',content:'第'+i+'次修订'},{role:'assistant',content:'中'.repeat(i===0?15000:2100)}]);
  }
  const batches:number[][]=[];
  await buildContext({store,sessionId,sources:[],instructions:'',threshold:2000,summaryBudget,emit:()=>{},summarize:async messages=>{
   fitRequest(messages.slice(0,1),messages.slice(1),[],summaryBudget);
   const data=JSON.parse(messages[1].content!);
   if(!batches.length)assert.ok(data.turns[0].truncated);
   else assert.equal(data.previousSummary,'旧摘要'.repeat(80));
   batches.push(data.turns.map(t=>t.turnIndex));
   return '旧摘要'.repeat(80);
  }});
  assert.equal(store.summary(sessionId)?.throughTurn,4);
  assert.deepEqual(batches.flat(),[1,2,3,4]);
  assert.ok(batches.length>1);
 }finally{store.close();}
});
