import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { runTurn, type Tool } from '../packages/harness/src/index.ts';
import { streamCompletion } from '../packages/models/src/deepseek.ts';
import { WindowWatch } from '../packages/host/src/window-watch.ts';

const frame = {window:4, bounds:[0,0,90,90] as [number,number,number,number], thumbnail:'a', jpeg:'private'};

test('watch ignores unchanged samples, drops superseded frames and consumes once', async () => {
  const watch = new WindowWatch();
  const parent = new AbortController();
  let checks = 0, reads = 0;
  const stop = watch.start(frame,parent.signal,async () => ++checks <= 2,
    async () => ({...frame,thumbnail:String(++reads)}),1);
  while (reads<2 && checks<10) await wait(2);
  stop();
  const current = watch.consume();
  assert.equal(current.changed,true);
  assert.equal(current.frame?.thumbnail,String(reads));
  assert.equal(checks,reads+2);
  assert.equal(watch.consume().frame,undefined);
});

test('takeover discards a capture still in flight', async () => {
  const watch = new WindowWatch();
  const parent = new AbortController();
  let start!:()=>void;
  const started = new Promise<void>(resolve=>start=resolve);
  watch.start(frame,parent.signal,async()=>false,async()=>{
    start();
    await wait(8);
    return frame;
  },1);
  await Promise.race([started,wait(100)]);
  parent.abort();
  await wait(15);
  assert.equal(watch.consume().frame,undefined);
});

const config = {apiKey:'fixture',model:'fixture',baseUrl:'https://example.invalid'};
const delta = (args:string,first=false) => ({choices:[{index:0,delta:{tool_calls:[{
  index:0,...(first?{id:'c1'}:{}),function:{...(first?{name:'computer'}:{}),arguments:args}
}]}}]});
const finish = {choices:[{index:0,delta:{},finish_reason:'tool_calls'}]};

for (const broken of [false,true]) test('sealed command runs once before SSE tail, broken='+broken, async () => {
  const events:string[] = [];
  let send!:(value:unknown)=>void, end!:()=>void;
  const stream = new ReadableStream<Uint8Array>({start(controller){
    send=value=>controller.enqueue(new TextEncoder().encode('data: '+(value==='[DONE]'?value:JSON.stringify(value))+'\n\n'));
    end=()=>controller.close();
  }});
  const tool:Tool = {
    name:'computer',parameters:{},description:'test',dispatchOnFinish:true,
    validate:args=>(args as any).action==='inspect',
    authorize:async()=>{ events.push('authorized'); },
    execute:async()=>{events.push('executed');return {ok:true};},
  };
  const result=runTurn({input:'inspect',context:[],tools:[tool],emit:e=>events.push(e.type),
    model:async(messages,tools,emit,id,signal,onToolReady)=>{
      if(messages.at(-1)?.role==='tool') return {role:'assistant',content:'ok'};
      return streamCompletion({...config,signal,onToolReady},messages,tools,emit,id,
        async()=>new Response(stream,{headers:{'content-type':'text/event-stream'}}));
    }});
  send(delta('{"action":',true));
  send(delta('"inspect"}'));
  await wait(5);
  assert(!events.includes('executed'));
  send(finish);
  for(let i=0;i<50&&!events.includes('executed');i++)await wait(2);
  assert(events.includes('executed'));
  if(!broken){
    send({choices:[],usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}});
    send('[DONE]');
  }
  end();
  if(broken) await assert.rejects(result,/MODEL_STREAM_INCOMPLETE/);
  else {
    const transcript=await result;
    assert.equal(transcript.filter(m=>m.role==='tool').length,1);
    assert(events.includes('model.usage'));
  }
  assert.deepEqual(events.filter(e=>['tool.start','authorized','executed','tool.result'].includes(e)),
    ['tool.start','authorized','executed','tool.result']);
});

test('Claude seals one action at tool_use, multi-call streams stay on the serial path',async()=>{
  const ready:string[]=[];
  const stream = (chunks:unknown[]) => async()=>new Response(
    chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}});
  const options={...config,onToolReady:(call:{id:string})=>ready.push(call.id)};
  await streamCompletion({...options,provider:'anthropic'},[],[],()=>{},'answer',stream([
    {type:'message_start',message:{usage:{input_tokens:1}}},
    {type:'content_block_start',index:0,content_block:{type:'tool_use',name:'computer',id:'claude'}},
    {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"action":"inspect"}'}},
    {type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:1}},
    {type:'message_stop'},
  ]));
  const response = await streamCompletion(options,[],[],()=>{},'answer',async()=>new Response(
    'data: '+JSON.stringify({choices:[{index:0,finish_reason:'tool_calls',delta:{tool_calls:
      [0,1].map(index=>({index,id:String(index),function:{name:'computer',arguments:'{}'}}))}}]})+
    '\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}));
  assert.equal(response.tool_calls?.length,2);
  assert.deepEqual(ready,['claude']);
});
