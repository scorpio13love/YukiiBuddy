import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir=resolve('.local/builtin-live-'+Date.now());mkdirSync(dir,{recursive:true});const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex'),host=createHostServer(db,token),store=new Store(db);
const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),240000);let worker;const reports=[];
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(p:string,method='GET',body?:unknown)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 const {sessionId}=await api('/sessions','POST');await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db},stdio:'ignore'});
 for(const prompt of [
 '这是虚构文件测试，请实际调用工具，不要只给代码：创建 notes 目录；write notes/report.txt 内容 revenue=100；read 后 edit 把 100 改成 120；glob 搜索 txt，grep 搜索 revenue；read 后 move 为 notes/final.txt；创建 notes/trash.txt 内容 temporary，然后 read 并 delete 它。最终简短报告。',
 '继续在当前目录测试 Bash 和后台任务：bash 执行 printf shell-ok > shell.txt；再 bash background=true 执行 sleep 1; printf background-ok > background.txt，必须 job_list 和 job_output 查到完成（可用 bash sleep 1 等待）；另外启动 sleep 30 后台任务并用 job_kill 停止。最后 read notes/final.txt、shell.txt、background.txt，简短回答实际结果。'
 ]){
 const {runId}=await api(`/sessions/${sessionId}/turns`,'POST',{commandId:randomUUID(),text:prompt});
 async function collect(control=false){const r=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const events=[];const view=createSessionProjection(sessionId);for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);if(e.event.runId!==runId)continue;events.push(e.event);
 const p=e.event.payload;
 if(control&&p.type==='tool.approval.requested'){
  const args=JSON.parse(p.arguments);
  const allowed=p.connector==='builtin'&&(
   p.name==='delete'&&args.path==='notes/trash.txt'||
   p.name==='job_kill'||
   p.name==='bash'&&['printf shell-ok > shell.txt','sleep 1; printf background-ok > background.txt','sleep 1','sleep 30'].includes(args.command));
  await api(`/sessions/${sessionId}/approvals/${p.approvalId}`,'POST',{decision:allowed?'approved':'rejected'});
 }
 if(e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return events;}throw Error('STREAM_ENDED');}
 const [left,right]=await Promise.all([collect(true),collect()]);assert.deepEqual(left,right);assert.equal(store.status(runId),'completed');
 const payloads=left.map(e=>e.payload),usage=payloads.filter(p=>p.type==='model.usage');reports.push({runId,status:'completed',dualSSE:true,tools:payloads.filter(p=>p.type==='tool.result'),usage,totalTokens:usage.reduce((n,p)=>n+p.totalTokens,0)});console.log(JSON.stringify({turn:reports.length,totalTokens:reports.at(-1).totalTokens,toolCount:reports.at(-1).tools.length}));
 }
 writeFileSync(join(dir,'events.json'),reportJSON({reports}),{mode:0o600});
 const root=workspace(db,sessionId);assert.equal(readFileSync(join(root,'notes/final.txt'),'utf8').trimEnd(),'revenue=120');assert.ok(!existsSync(join(root,'notes/trash.txt')));assert.equal(readFileSync(join(root,'shell.txt'),'utf8'),'shell-ok');assert.equal(readFileSync(join(root,'background.txt'),'utf8'),'background-ok');
 const used=new Set(reports.flatMap(r=>r.tools.map(t=>t.name)));for(const name of ['read','write','edit','move','delete','mkdir','glob','grep','bash','job_list','job_output','job_kill'])assert.ok(used.has(name),name);
 const files=await api(`/sessions/${sessionId}/files`);assert.equal(files.entries.length,3);assert.equal((await api(`/sessions/${sessionId}/files?path=notes/final.txt`)).body.trimEnd(),'revenue=120');
 const result={passed:true,verifiedAt:new Date().toISOString(),sessionId,root,packages:[],totalTokens:reports.reduce((n,r)=>n+r.totalTokens,0),reports};writeFileSync(join(dir,'result.json'),reportJSON(result),{mode:0o600});console.log(JSON.stringify({passed:true,totalTokens:result.totalTokens}));
}finally{clearTimeout(timer);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();}
