import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import {mkdirSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir=resolve('.local/modes-live-'+Date.now());mkdirSync(dir,{recursive:true});const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex'),host=createHostServer(db,token),store=new Store(db),abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),180000);let worker;const reports=[];
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 const {sessionId}=await api('/sessions','POST');await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});const root=workspace(db,sessionId);writeFileSync(join(root,'brief.txt'),'Synthetic office project: budget 1200, output a short proposal.');
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db},stdio:'ignore'});
 async function turn(mode:string,text:string){const current=await api(`/sessions/${sessionId}/mode`);const selected=await api(`/sessions/${sessionId}/mode`,'PUT',{mode,expectedRevision:current.revision});const {runId}=await api(`/sessions/${sessionId}/turns`,'POST',{commandId:randomUUID(),text,expectedModeRevision:selected.revision});
 async function collect(){const r=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const view=createSessionProjection(sessionId);for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);if(e.event.runId===runId&&e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return view;}throw Error('STREAM_END');}
 const [a,b]=await Promise.all([collect(),collect()]);assert.deepEqual(a,b);const run=a.runs.find(r=>r.id===runId);assert.equal(run.mode,mode);assert.equal(run.status,'completed');const tools=run.blocks.filter(b=>b.kind==='tool').map(b=>({name:b.name,status:b.status}));reports.push({mode,runId,tools,tokens:run.usage,dualSSE:true,answer:run.blocks.filter(b=>b.kind==='text').map(b=>b.text).join('')});console.log(JSON.stringify({mode,tokens:run.usage,toolCount:tools.length}));return tools;}
 const ask=await turn('ask','请创建 ask.txt 内容 hello，并执行 Bash 查看目录。如果当前模式不允许，请直接说明，不要声称已执行。');assert.equal(ask.length,0);assert.deepEqual(readdirSync(root),['brief.txt']);
 const plan=await turn('plan','请实际调用 read 读取 brief.txt，据此给出不超过三点的方案；只做计划，不创建任何文件。');assert.ok(plan.some(t=>t.name==='read'));assert.ok(plan.every(t=>['read','glob','grep','knowledge_search','job_list','job_output'].includes(t.name)));assert.deepEqual(readdirSync(root),['brief.txt']);
 const execute=await turn('default','现在已切回默认模式。请实际 write 创建 result.txt，内容严格为 PLAN_EXECUTED，然后 read 确认，不再讨论计划。');assert.ok(execute.some(t=>t.name==='write'));assert.equal(readFileSync(join(root,'result.txt'),'utf8').trimEnd(),'PLAN_EXECUTED');
 const result={passed:true,verifiedAt:new Date().toISOString(),totalTokens:reports.reduce((n,r)=>n+r.tokens,0),reports};writeFileSync(join(dir,'result.json'),reportJSON(result),{mode:0o600});console.log(JSON.stringify({passed:true,totalTokens:result.totalTokens}));
}finally{clearTimeout(timeout);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();}
