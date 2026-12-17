import { reportJSON } from './private-report.ts';
import { createHostServer } from '../apps/api/src/server.ts';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { sseData } from '../packages/models/src/deepseek.ts';
import { createRunView,reduceRunEvent } from '../packages/client/src/index.ts';
import type { RunEvent } from '../packages/contracts/src/index.ts';
const token=randomBytes(32).toString('hex');
const dir=resolve('.local/deepseek-'+Date.now());await mkdir(dir,{recursive:true,mode:0o700});
const db=dir+'/host.sqlite';const server=createHostServer(db,token);
let worker:ReturnType<typeof spawn>|undefined;
const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),150000);
const started=Date.now();
try {
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const response=await fetch(base+'/runs',{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify({commandId:'deepseek-smoke',text:'请仅回复一句中文：真实电脑多端流式同步测试成功。不要调用工具。'}),signal:controller.signal});
 assert.equal(response.status,202);const {runId}=await response.json();
 async function collect(after=0,limit=Infinity) {
  const response=await fetch(base+`/runs/${runId}/events`,{headers:{authorization:`Bearer ${token}`,'last-event-id':String(after)},signal:controller.signal});assert.equal(response.status,200);
  const events:RunEvent[]=[];
  for await(const data of sseData(response.body!)) {
   const event=JSON.parse(data) as RunEvent;events.push(event);
   if(events.length>=limit || (event.payload.type==='run.status' && ['completed','failed'].includes(event.payload.status)))break;
  }
  return events;
 }
 const desktop=collect(); const mobileFirst=collect(0,3);
 worker=spawn(process.execPath,['--env-file=.env','apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db},stdio:'ignore'});
 const partial=await mobileFirst;
 const terminal=partial.at(-1)?.payload;
 const remaining=terminal?.type==='run.status' && ['completed','failed'].includes(terminal.status)?[]:await collect(partial.at(-1)!.seq);
 const events=await desktop;assert.deepEqual([...partial,...remaining],events);
 const view=events.reduce(reduceRunEvent,createRunView('local',runId));
 const report={date:new Date().toISOString(),status:view.status,error:view.error,answer:view.messages.answer,usage:view.usage,eventCount:events.length,dualSubscriberEqual:true,reconnectedAfter:partial.at(-1)!.seq,elapsedMs:Date.now()-started};
 await writeFile(dir+'/result.json',reportJSON(report),{mode:0o600});
 console.log(reportJSON(report));
 if(view.status!=='completed' || !view.usage)process.exitCode=1;
} catch {console.error('LIVE_VERIFICATION_FAILED (details suppressed)');process.exitCode=1;}
finally {
 clearTimeout(timeout);controller.abort();
 if(worker && worker.exitCode===null){worker.kill('SIGTERM');const force=setTimeout(()=>worker?.kill('SIGKILL'),2000);await once(worker,'exit');clearTimeout(force);}
 server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
}
