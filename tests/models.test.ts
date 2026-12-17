import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamDeepSeek } from '../packages/models/src/deepseek.ts';
const config={apiKey:'test-secret',baseUrl:'https://example.invalid',model:'test-model'};
const chunk=(content:string,finish:any=null)=>JSON.stringify({choices:[{index:0,delta:{content,reasoning_content:'private-not-forwarded'},finish_reason:finish}]});
const mock=(frames:string[]):typeof fetch=>(async()=>new Response(new ReadableStream({start(c){
  const bytes=new TextEncoder().encode(frames.map(s=>`data: ${s}\r\n\r\n`).join(''));
  for(const byte of bytes)c.enqueue(new Uint8Array([byte]));c.close();
}}),{headers:{'content-type':'text/event-stream'}})) as typeof fetch;
test('DeepSeek decoder handles split UTF-8 and usage without exposing reasoning',async()=>{
 const events:any[]=[];
 await streamDeepSeek(config,'test',p=>events.push(p),mock([chunk('你好'),JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:2,total_tokens:7}}),'[DONE]']));
 assert.equal(events[0].text,'你好');assert.equal(events[1].totalTokens,7);
 assert.ok(!JSON.stringify(events).includes('private-not-forwarded'));
});
test('truncation, invalid frames and output limit never become successful completion',async()=>{
 for(const frames of [[chunk('partial')],[chunk('partial','length'),'[DONE]'],['not-json','[DONE]']]) {
  await assert.rejects(streamDeepSeek(config,'test',()=>{},mock(frames)),/MODEL_/);
 }
});
test('upstream errors do not expose response body or credentials',async()=>{
 const fetcher=(async()=>new Response('test-secret sensitive provider body',{status:401})) as typeof fetch;
 await assert.rejects(streamDeepSeek(config,'test',()=>{},fetcher),{message:'MODEL_HTTP_401'});
});
