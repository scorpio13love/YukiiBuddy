import { createRunView, reduceRunEvent } from "../packages/client/src/index.ts";
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { sseData } from '../packages/models/src/deepseek.ts';

if(!process.env.DEEPSEEK_API_KEY) throw Error('Missing DeepSeek configuration');
const dir=mkdtempSync(join(tmpdir(),'gateway-live-'));
const child=spawn(process.execPath,['apps/gateway/main.ts'],{env:{
  ...process.env,PORT:'0',WEB_PORT:'0',CATALOG_PORT:'0',
  YUKII_DB:join(dir,'host.sqlite'),YUKII_CATALOG_DB:join(dir,'catalog.sqlite'),
},stdio:['ignore','pipe','inherit']});
const signal=AbortSignal.timeout(90000);
try {
  const [line]=await once(createInterface({input:child.stdout}),'line',{signal});
  assert.match(line,/^YukiiBuddy: http:\/\/127\.0\.0\.1:\d+$/);
  const url=line.split(' ')[1]+'/api/sessions';
  async function post(path:string,body:object) {
    const res=await fetch(url+path,{signal,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(res.ok,String(res.status));
    return res.json();
  }
  const {sessionId}=await post('',{});
  const {runId}=await post('/'+sessionId+'/turns',{commandId:crypto.randomUUID(),text:'只回答 17 乘以 23 的数字结果，不要使用工具。'});
  async function collect(){
    const res=await fetch(url+'/'+sessionId+'/events',{signal});
    assert.ok(res.ok && res.body);
    const events=[];
    for await(const data of sseData(res.body)){
      const {event}=JSON.parse(data);
      events.push(event);
      if(event.payload.type==='run.status' && ['completed','failed','cancelled'].includes(event.payload.status)){
        assert.equal(event.payload.status,'completed');
        return events;
      }
    }
    throw Error('SSE interrupted');
  }
  const [first,second]=await Promise.all([collect(),collect()]);
  assert.deepEqual(first,second);
  assert.equal(Object.values(first.reduce(reduceRunEvent,createRunView('local',runId)).messages).join('').trim(),'391');
  assert.ok(first.some(e=>e.payload.type==='model.usage'));
  console.log('Standalone Gateway DeepSeek SSE matched:',first.length);
} finally {
  if(child.exitCode===null && child.signalCode===null){
    const exit=once(child,'exit');
    child.kill('SIGTERM');
    await exit;
  }
  rmSync(dir,{recursive:true,force:true});
}
