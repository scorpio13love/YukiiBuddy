import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { streamCompletion } from '../packages/models/src/deepseek.ts';

const { providers } = createRequire(import.meta.url)('../apps/desktop/providers.cjs');
const vault = { isEncryptionAvailable: () => true, encryptString: (s:string) => Buffer.from(s),
  decryptString: (b:Buffer) => b.toString() };
const events = (...values:unknown[]) => new Response(values.map(v =>
  'data: ' + (typeof v === 'string' ? v : JSON.stringify(v)) + '\n\n').join(''),
  {headers:{'content-type':'text/event-stream'}});

test('model list comes from each provider, without secrets, and failed edits preserve selection', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'provider-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'providers.enc');
  const load=()=>providers(file,vault,{},async(url:string, options:any)=>{
    assert.equal(options.redirect,'error');
    if(options.headers.authorization==='Bearer invalid')return new Response('',{status:401});
    if(url.startsWith('https://api.openai.com/'))return Response.json({data:[{id:'gpt-demo'},{id:'text-embedding-demo'}]});
    assert.equal(options.headers['x-api-key'],'private-demo');
    return Response.json(url.endsWith('after_id=a')?{data:[{id:'claude-second'}]}:
      {data:[{id:'claude-first'}],has_more:true,last_id:'a'});
  });
  const store=load();
  assert.equal(store.active(),null);
  assert.ok((await store.manage('refresh','__proto__','invalid')).error);
  const result=await store.manage('refresh','anthropic','private-demo');
  assert.deepEqual(result.models.anthropic,['claude-first','claude-second']);
  assert.ok(!JSON.stringify(result).includes('private-demo'));
  assert.deepEqual((await store.manage('refresh','openai','demo')).models.openai,['gpt-demo']);
  assert.equal(store.active().provider,'anthropic');
  assert.ok((await store.manage('select','openai','invented')).error);
  await store.manage('select','openai','gpt-demo');
  assert.ok((await store.manage('refresh','openai','invalid')).error);
  assert.equal(load().active().model,'gpt-demo');
  await store.manage('remove','openai');
  assert.equal(load().active(),null);
});

test('OpenAI chat streaming omits DeepSeek thinking and includes token usage',async()=>{
  const log:any[]=[];
  const answer=await streamCompletion({provider:'openai',baseUrl:'https://api.openai.com/v1',apiKey:'demo',model:'gpt-demo'},
    [{role:'user',content:'hi'}],[],p=>log.push(p),'a',async(url,init)=>{
      assert.equal(url,'https://api.openai.com/v1/chat/completions');
      const body=JSON.parse(String(init?.body));
      assert.equal(body.thinking,undefined);
      assert.ok(body.max_completion_tokens);
      return events({choices:[{index:0,delta:{content:'ok'},finish_reason:'stop'}]},
        {usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}},'[DONE]');
    });
  assert.equal(answer.content,'ok');
  assert.equal(log.at(-1).totalTokens,5);
});

test('Claude tool arguments, result handoff, streaming text and cached usage',async()=>{
  const config={provider:'anthropic' as const,baseUrl:'https://api.anthropic.com/v1',model:'claude-test',apiKey:'demo'};
  const log:any[]=[];
  const first=await streamCompletion(config,[{role:'system',content:'rules'},{role:'user',content:'hi'}],[],p=>log.push(p),'a',async(url,init)=>{
    assert.equal(url,'https://api.anthropic.com/v1/messages');
    assert.equal(JSON.parse(String(init?.body)).system,'rules');
    return events({type:'message_start',message:{usage:{input_tokens:2,cache_read_input_tokens:3}}},
      {type:'content_block_start',index:0,content_block:{type:'tool_use',name:'read',id:'c1'}},
      ...['{"a":','1}'].map(partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}})),
      {type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:1}},{type:'message_stop'});
  });
  assert.equal(first.tool_calls?.[0].function.arguments,'{"a":1}');
  assert.equal(log.at(-1).totalTokens,6);
  const next=await streamCompletion({...config,visionId:'test',windowImage:'jpeg'},[{role:'user',content:'hi'},first,{role:'tool',content:'done',tool_call_id:'c1'}],[],p=>log.push(p),'b',async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.equal(body.messages[2].content[0].tool_use_id,'c1');
    assert.equal(body.messages[2].content[1].source.data,'jpeg');
    return events({type:'message_start',message:{usage:{input_tokens:3}}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'yes'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:1}},{type:'message_stop'});
  });
  assert.equal(next.content,'yes');
  assert.equal(log.at(-2).text,'yes');
});

test('visual probe uses synthetic pixels and cannot persist or follow a model change', async t => {
  const dir=mkdtempSync(join(tmpdir(),'vision-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let cell = -1;
  const bitmap = {createFromBitmap(data:Buffer) {
    for(let i=0;i<16;i++) {
      const offset=((Math.floor(i/4)*64+32)*256+(i%4)*64+32)*4;
      if(data.readUInt32LE(offset)===0xffed2323)cell=i;
    }
    return {toPNG:()=>Buffer.from('synthetic')};
  }};
  const make=()=>providers(join(dir,'vault'),vault,{},async (url:string,init:any)=>{
    if(url.endsWith('/models'))return Response.json({data:[{id:'gpt-a'},{id:'gpt-b'}]});
    assert.ok(cell>=0);
    assert.match(init.body,/data:image\/png/);
    return Response.json({choices:[{message:{tool_calls:[{function:{name:'locate',arguments:JSON.stringify({cell})}}]}}]});
  },bitmap);
  const service=make();
  await service.manage('refresh','openai','demo');
  assert.equal((await service.manage('probe','openai','gpt-b')).vision,false);
  assert.equal((await service.manage('probe','openai','gpt-a')).vision,true);
  assert.ok(service.active().visionId);
  assert.equal(make().active().visionId,undefined);
  await service.manage('select','openai','gpt-b');
  assert.equal(service.active().visionId,undefined);
});

test('reject image requests to text-only or nonofficial endpoints before transport',async()=>{
  for(const [provider,baseUrl] of [['deepseek','https://api.deepseek.com'],['openai','https://example.org']] as const){
    await assert.rejects(streamCompletion({provider,baseUrl,model:'test',apiKey:'x',visionId:'test',windowImage:'sample'},
      [],[],()=>{},'a',async()=>assert.fail()),/MODEL_IMAGE_NOT_AUTHORIZED/);
  }
});

test('DeepSeek Flash requires a successful probe and a separate image grant on the official endpoint', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'flash-vision-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  let cell = -1;
  const image = {createFromBitmap(pixels:Buffer) {
    for(let i=0;i<16;i++) {
      const pos=((Math.floor(i/4)*64+32)*256+(i%4)*64+32)*4;
      if(pixels.readUInt32LE(pos)===0xffed2323) cell=i;
    }
    return {toPNG:()=>Buffer.from('fixture')};
  }};
  const baseUrl='https://api.deepseek.com', model='deepseek-flash';
  const service=providers(join(dir,'vault'),vault,{DEEPSEEK_API_KEY:'demo',DEEPSEEK_MODEL:model},
    async(url:string,init:RequestInit)=>{
      assert.equal(url,baseUrl+'/chat/completions');
      const body=JSON.parse(String(init.body));
      assert.equal(body.thinking.type,'disabled');
      assert.equal(body.max_tokens,512);
      assert.ok(cell>=0);
      return Response.json({choices:[{message:{tool_calls:[{function:{name:'locate',arguments:JSON.stringify({cell})}}]}}]});
    },image);
  for(const config of [service.active(),{...service.active(),visionId:'id',baseUrl:'https://example.org'}]){
    await assert.rejects(streamCompletion({...config,windowImage:'sample'},[],[],()=>{},'a',async()=>assert.fail()),/MODEL_IMAGE_NOT_AUTHORIZED/);
  }
  assert.equal((await service.manage('probe','deepseek',model)).vision,true);
  await streamCompletion({...service.active(),windowImage:'jpeg'},[],[],()=>{},'a',async(_,init)=>{
    assert.equal(JSON.parse(String(init?.body)).messages[0].content[1].image_url.url,'data:image/jpeg;base64,jpeg');
    return events({choices:[{index:0,delta:{content:'ok'},finish_reason:'stop'}]},'[DONE]');
  });
});

test('phone images are ordered provider blocks, never transcript text, and require an official probed model',async()=>{
  const images=[{name:'first',jpeg:'abc123'},{name:'second',jpeg:'def456'}];
  const history=[{role:'user' as const,content:'compare'}];
  const config={apiKey:'demo',model:'fixture',provider:'openai' as const,baseUrl:'https://api.openai.com/v1',visionId:'probe',images};
  for(const blocked of [
    {...config,visionId:undefined},
    {...config,baseUrl:'https://example.invalid'},
    {...config,provider:'deepseek' as const,baseUrl:'https://api.deepseek.com',model:'deepseek-flash'}
  ])await assert.rejects(streamCompletion(blocked,history,[],()=>{},'a',async()=>assert.fail()),/MODEL_IMAGE_NOT_AUTHORIZED/);
  await streamCompletion(config,history,[],()=>{},'a',async(_,init)=>{
    const parts=JSON.parse(String(init?.body)).messages.at(-1).content;
    assert.deepEqual(parts.filter(p=>p.type==='image_url').map(p=>p.image_url.url),images.map(i=>'data:image/jpeg;base64,'+i.jpeg));
    return events({choices:[{index:0,delta:{content:'ok'},finish_reason:'stop'}]},'[DONE]');
  });
  await streamCompletion({...config,provider:'anthropic',baseUrl:'https://api.anthropic.com/v1'},history,[],()=>{},'a',async(_,init)=>{
    const parts=JSON.parse(String(init?.body)).messages.at(-1).content;
    assert.deepEqual(parts.filter(p=>p.type==='image').map(p=>p.source),images.map(i=>({type:'base64',media_type:'image/jpeg',data:i.jpeg})));
    return events({type:'message_start',message:{usage:{input_tokens:3}}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'ok'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:1}},{type:'message_stop'});
  });
  assert.deepEqual(history,[{role:'user',content:'compare'}]);
});

test('desktop startup and temporary edits never touch saved credentials',async t=>{
  const {desktopProviders}=createRequire(import.meta.url)('../apps/desktop/providers.cjs');
  const dir=mkdtempSync(join(tmpdir(),'desktop-keys-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'providers.enc');
  let reads=0;
  const load=(env={})=>desktopProviders(file,{...vault,decryptString:(data:Buffer)=>{
    reads++;
    return data.toString();
  }},env,async()=>Response.json({data:[{id:'deepseek-flash'}]}));
  const first=load();
  await first.manage('unlock');
  await first.manage('refresh','deepseek','saved-key');
  const debug=load({DEEPSEEK_API_KEY:'env-key',DEEPSEEK_MODEL:'deepseek-test'});
  assert.equal(debug.active().apiKey,'env-key');
  assert.equal(debug.active().model,'deepseek-test');
  assert.ok(!JSON.stringify(await debug.manage('list')).includes('env-key'));
  const app=load();
  assert.equal((await app.manage('list')).saved,true);
  assert.equal(app.active(),null);
  await app.manage('refresh','deepseek','session-key');
  assert.equal(app.active().apiKey,'session-key');
  assert.equal(reads,0);
  await app.manage('unlock');
  assert.equal(reads,1);
  assert.equal(app.active().apiKey,'saved-key');
  await app.manage('temporary');
  assert.equal(app.active().apiKey,'session-key');
});
