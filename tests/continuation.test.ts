import {test} from 'node:test';
import assert from 'node:assert/strict';
import {streamAnswer} from '../packages/models/src/deepseek.ts';
import {defaultBudget} from '../packages/context/src/request-budget.ts';
const config={apiKey:'fixture',model:'test',baseUrl:'https://api.deepseek.com'};
function response(content:string,finish_reason='length',tool_calls?:unknown[]){
 const data=JSON.stringify({choices:[{index:0,delta:{content,tool_calls},finish_reason}]});
 return new Response('data: '+data+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
}
test('prefix continuation preserves one streamed answer and keeps prefix out of history',async()=>{
 const messages=[{role:'user' as const,content:'test'}],events:string[]=[];
 const answer=await streamAnswer(config,messages,[],p=>{
  if(p.type==='message.delta'){assert.equal(p.messageId,'one');events.push(p.text);}
 },'one',defaultBudget,async(url,init)=>{
  if(!events.length)return response('一');
  assert.equal(url,'https://api.deepseek.com/beta/chat/completions');
  const body=JSON.parse(String(init?.body));
  assert.deepEqual(body.messages.at(-1),{role:'assistant',content:'一',prefix:true});
  assert.equal(body.tools,undefined);
  return response('二','stop');
 });
 assert.equal(messages.length,1);assert.equal(answer.content,'一二');assert.equal(events.join(''),answer.content);
});
for(const mode of ['abort','limit','tool','custom','budget'])test('continuation boundary '+mode,async()=>{
 const controller=new AbortController();let calls=0;
 const baseUrl=mode==='custom'?'https://example.invalid':config.baseUrl;
 await assert.rejects(streamAnswer({...config,baseUrl,signal:controller.signal},[],[],()=>{},'one',defaultBudget,async()=>{
  calls++;
  if(mode==='abort')controller.abort();
  return response(mode==='budget'?'x'.repeat(66000):'text','length',mode==='tool'?[{index:0,function:{name:'write',arguments:'{'}}]:undefined);
 }),mode==='abort'?/abort/i:mode==='tool'?/MODEL_TOOL_TRUNCATED/:mode==='budget'?/TURN_CONTEXT_LIMIT/:/MODEL_OUTPUT_LIMIT/);
 assert.equal(calls,mode==='limit'?4:1);
});

test('interrupted text resumes once without offering tools or repeating deltas',async()=>{
 let text='',calls=0;
 const answer=await streamAnswer(config,[],[],p=>{if(p.type==='message.delta')text+=p.text;},'answer-0',defaultBudget,async(_,init)=>{
  if(++calls===1)return new Response('data: {"choices":[{"index":0,"delta":{"content":"甲"}}]}\n\n',{headers:{'Content-Type':'text/event-stream'}});
  const body=JSON.parse(String(init?.body));
  assert.deepEqual(body.messages.at(-1),{role:'assistant',prefix:true,content:'甲'});
  assert.equal(body.tools,undefined);return response('乙','stop');
 });
 assert.equal(answer.content,'甲乙');assert.equal(text,answer.content);assert.equal(calls,2);
});

test('empty stop retries once without duplicating text and never completes a blank turn',async()=>{
 const events:string[]=[];
 let calls=0;
 const run=()=>streamAnswer(config,[{role:'user',content:'test'}],[],p=>{
  if(p.type==='message.delta')events.push(p.text);
 },'one',defaultBudget,async()=>response(++calls===2?'731':'','stop'));
 assert.equal((await run()).content,'731');
 assert.deepEqual(events,['731']);
 await assert.rejects(run(),/MODEL_EMPTY_RESPONSE/);
 assert.equal(calls,4);
});

test('only explicit pre-stream overflow retries once and preserves the active tool exchange',async()=>{
 const messages:any[]=[{role:'system',content:'rules'},{role:'user',content:'old'.repeat(4000)},{role:'assistant',content:'past'},
 {role:'user',content:'current'},{role:'assistant',content:null,tool_calls:[{id:'c',type:'function',function:{name:'write',arguments:'{}'}}]},
 {role:'tool',tool_call_id:'c',content:'already written'}];
 for(const mode of ['success','persistent','generic']){
  const attempts:any[]=[];
  const result=streamAnswer(config,messages,[],()=>{},'answer',defaultBudget,async(_,init)=>{
   attempts.push(JSON.parse(String(init.body)).messages);
   if(mode==='success'&&attempts.length===2)return response('ok','stop');
   return Response.json({error:{code:mode==='generic'?'invalid_request':'context_length_exceeded'}},{status:400});
  });
  if(mode==='success')assert.equal((await result).content,'ok');
  else await assert.rejects(result,mode==='generic'?/MODEL_HTTP_400/:/TURN_CONTEXT_LIMIT/);
  assert.equal(attempts.length,mode==='generic'?1:2);
  if(attempts.length===2){
   assert.deepEqual(attempts[1].slice(-3),attempts[0].slice(-3));
   assert.deepEqual(attempts[1][0],attempts[0][0]);
   assert.ok(JSON.stringify(attempts[1]).length<JSON.stringify(attempts[0]).length);
  }
 }
});

test('truncated batch is discarded before one bounded replan', async () => {
  const tool = {name:'write', description:'write', parameters:{type:'object'}, validate:()=>true, execute:async()=>null};
  for (const success of [true,false]) {
    const ready:string[]=[];
    let attempts=0;
    const result=streamAnswer({...config,onToolReady:c=>ready.push(c.id)},[{role:'user',content:'work'}],
      [tool],()=>{},'test',defaultBudget,async(_,init)=>{
        if(++attempts===2){
          const input=JSON.parse(String(init?.body)).messages;
          assert.match(input.at(-1).content,/均未执行/);
          assert.ok(!JSON.stringify(input).includes('partial-secret'));
          if(success)return response('', 'tool_calls', [{index:0,id:'new',function:{name:'write',arguments:'{}'}}]);
        }
        return response('', 'length', [
          {index:0,id:'first',function:{name:'write',arguments:'{}'}},
          {index:1,id:'second',function:{name:'write',arguments:'{"partial-secret'}},
        ]);
      });
    if(success)assert.equal((await result).tool_calls?.[0].id,'new');
    else await assert.rejects(result,/MODEL_TOOL_TRUNCATED/);
    assert.deepEqual(ready,success?['new']:[]);
    assert.equal(attempts,2);
  }
});
