import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MAX_MODEL_CALLS, runTurn, type Tool } from '../packages/harness/src/index.ts';
import { CapabilityRegistry } from '../packages/capabilities/src/index.ts';
import { KnowledgeStore, prepareContext } from '../packages/context/src/index.ts';
import { Store } from '../packages/host/src/store.ts';
import { streamCompletion } from '../packages/models/src/deepseek.ts';
const tool:Tool={name:'lookup',description:'lookup',parameters:{type:'object'},validate:v=>!!v&&typeof v==='object',execute:async()=>{throw new Error('private credential');}};
test('errors are model-visible tool results and a later step still answers',async()=>{
 let steps=0;const events:any[]=[];
 const transcript=await runTurn({input:'help',context:[],tools:[tool],emit:p=>events.push(p),model:async messages=>{
  if(steps++===0)return {role:'assistant',content:null,tool_calls:[['unknown','{}'],['lookup','bad json'],['lookup','null'],['lookup','{}']].map(([name,args],i)=>({id:String(i),type:'function',function:{name,arguments:args}}))};
  assert.equal(messages.filter(m=>m.role==='tool').length,4);
  assert.ok(!JSON.stringify(messages).includes('private credential'));
  return {role:'assistant',content:'I can explain the unavailable data.'};
 }});
 assert.equal(steps,2);assert.equal(transcript.at(-1)?.role,'assistant');assert.equal(events.filter(e=>e.type==='tool.result'&&e.isError).length,4);
});
test('tool timeout returns bounded result; infinite loops hit a turn budget',async()=>{
 const slow={...tool,execute:async(_v:any,signal:AbortSignal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted'))))};
 const events:any[]=[];
 await assert.rejects(runTurn({input:'x',context:[],tools:[slow],maxSteps:1,toolTimeoutMs:5,emit:p=>events.push(p),model:async()=>({role:'assistant',content:null,tool_calls:[{id:'t',type:'function',function:{name:'lookup',arguments:'{}'}}]})}),/TURN_STEP_LIMIT/);
 assert.match(events.at(-1).result,/TOOL_TIMEOUT/);
});
test('package dependency composition, unloading, cycles and version conflicts',()=>{
 const r=new CapabilityRegistry();const remove=r.register({id:'knowledge',version:'1.0.0',kind:'skill',tools:[tool]});
 r.register({id:'office',version:'1.0.0',kind:'workbench',dependencies:[{id:'knowledge',version:'1.0.0'}]});
 assert.equal(r.resolve([{id:'office',version:'1.0.0'}]).tools[0].name,'lookup');remove();assert.throws(()=>r.resolve([{id:'office',version:'1.0.0'}]),/MISSING/);
 r.register({id:'cycle',version:'1.0.0',kind:'bundle',dependencies:[{id:'cycle',version:'1.0.0'}]});assert.throws(()=>r.resolve([{id:'cycle',version:'1.0.0'}]),/CYCLE/);
 r.register({id:'v',version:'1.0.0',kind:'skill'});r.register({id:'v',version:'2.0.0',kind:'skill'});assert.throws(()=>r.resolve([{id:'v',version:'1.0.0'},{id:'v',version:'2.0.0'}]),/CONFLICT/);
});
test('retrieval is scoped, replaceable and forgettable; context preserves full tool turns',()=>{
 const k=new KnowledgeStore(':memory:');try {
 k.put('one','manual','document','Quarterly revenue rose in November.');k.put('two','secret','memory','Quarterly private details.');
 assert.deepEqual(k.search('one','Quarterly').map(s=>s.source),['manual']);
 k.put('one','manual','document','Changed facts only');assert.equal(k.search('one','Quarterly').length,0);
 k.forget('one','manual');assert.equal(k.search('one','Changed').length,0);
 const recent:any[]=[{role:'user',content:'q'},{role:'assistant',content:null,tool_calls:[{id:'t',type:'function',function:{name:'lookup',arguments:'{}'}}]},{role:'tool',content:'ok',tool_call_id:'t'},{role:'assistant',content:'answer'}];
 const result=prepareContext([[{role:'user',content:'x'.repeat(5000)}],recent],[],'',1500);
 assert.equal(result.omittedTurns,1);assert.deepEqual(result.messages.slice(-4),recent);
 }finally{k.close();}
});
test('same-session turns are serialized, transcripts durable and cross-session commands conflict',()=>{
 const s=new Store(':memory:');try {
 const a=s.createSession(),b=s.createSession();const first=s.create('a','hi',a);s.create('b','again',a);s.create('c','other',b);
 assert.equal(s.claim()?.id,first);assert.equal(s.claim()?.sessionId,b);assert.equal(s.claim(),undefined);
 s.complete(first,[{role:'user',content:'hi'},{role:'assistant',content:'hello'}]);assert.equal(s.claim()?.sessionId,a);
 assert.equal(s.history(a)[0][1].content,'hello');assert.throws(()=>s.create('a','hi',b),/CONFLICT/);
 const events=s.sessionEvents(a,0);assert.deepEqual(events.map(e=>e.seq),events.map((_,i)=>i+1));
 }finally{s.close();}
});
test('model assembles fragmented tool calls and forwards tool history',async()=>{
 const messages:any[]=[{role:'user',content:'search'}];let request:any;
 const frames=[{choices:[{index:0,delta:{tool_calls:[{index:0,id:'call',function:{name:'lookup',arguments:'{"q'}}]}}]},{choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:'":"x"}'}}]},finish_reason:'tool_calls'}]}];
 const fetcher=(async(_u:any,init:any)=>{request=JSON.parse(init.body);return new Response(frames.map(f=>`data: ${JSON.stringify(f)}\n\n`).join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});}) as typeof fetch;
 const result=await streamCompletion({apiKey:'fixture',baseUrl:'https://example.invalid',model:'test'},messages,[tool],()=>{},'answer',fetcher);
 assert.equal(result.tool_calls?.[0].function.arguments,'{"q":"x"}');assert.deepEqual(request.messages,messages);assert.equal(request.tools[0].function.name,'lookup');
});

test('CJK trigram retrieval respects session scope',async()=>{
 const k=new KnowledgeStore(':memory:');try {
 k.put('a','policy','memory','项目代号为北极星计划，下次回复可参考。');
 assert.equal(k.search('a','北极星').length,1);assert.equal(k.search('b','北极星').length,0);
 }finally{k.close();}
});

test('Goal budget hints stay local to the next request and preserve tool errors', async () => {
  const report = { ...tool, name: 'goal_report', execute: async () => ({ recorded: true }) };
  const events: any[] = [];
  let calls = 0;
  const transcript = await runTurn({
    input: 'goal', context: [], tools: [tool, report], maxSteps: 5,
    emit: event => events.push(event),
    model: async messages => {
      const receipts = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content!));
      const latest = receipts.at(-1);
      assert.ok(receipts.slice(0, -1).every(r => !r.turnBudget));
      if (calls === 2 || calls === 3) {
        assert.equal(latest.ok, false);
        assert.match(latest.turnBudget, calls === 2 ? /三次/ : /两次/);
      } else assert.equal(latest?.turnBudget, undefined);
      if (calls === 4) return {role:'assistant',content:'done'};
      const name = calls === 3 ? 'goal_report' : 'lookup';
      return {role:'assistant',content:null,tool_calls:[
        {id:String(++calls),type:'function',function:{name,arguments:'{}'}},
      ]};
    },
  });
  assert.equal(calls, 4);
  assert.doesNotMatch(JSON.stringify([events, transcript]), /turnBudget/);
});

test('early Goal report and ordinary tools receive no further budget hints', async () => {
  for (const name of ['goal_report', 'lookup']) {
    let calls = 0;
    await runTurn({
      input:'goal', context:[], maxSteps:3, emit:()=>{},
      tools:[{...tool,name,execute:async()=>({recorded:true})}],
      model:async messages=>{
        assert.doesNotMatch(JSON.stringify(messages), /turnBudget/);
        if(calls++) return {role:'assistant',content:'done'};
        return {role:'assistant',content:null,tool_calls:[{id:'1',type:'function',function:{name,arguments:'{}'}}]};
      },
    });
  }
});

test('a turn can finish autonomously beyond 24 calls without a budget reminder', async () => {
  let calls = 0;
  const result = await runTurn({
    input: 'test', context: [], emit() {},
    tools: [{ ...tool, name: 'goal_report', execute: async () => 'ok' }, tool],
    model: async messages => {
      assert.doesNotMatch(messages.at(-1)?.content ?? '', /turnBudget/);
      if (++calls === 27) return { role: 'assistant', content: 'done' };
      return { role: 'assistant', tool_calls: [{
        id: String(calls), type: 'function', function: { name: 'lookup', arguments: '{}' }
      }] };
    }
  });
  assert.equal(result.at(-1)?.content, 'done');
  assert.equal(calls, 27);
});

test('a looping model stops at the default per-turn limit despite tool errors', async () => {
  let calls = 0;
  await assert.rejects(runTurn({
    input: 'loop', context: [], tools: [tool], emit() {},
    model: async () => {
      assert.ok(++calls <= DEFAULT_MAX_MODEL_CALLS);
      return { role: 'assistant', tool_calls: [{
        id: String(calls), type: 'function', function: { name: 'lookup', arguments: '{}' }
      }] };
    }
  }), /TURN_STEP_LIMIT/);
  assert.equal(calls, 128);
});
