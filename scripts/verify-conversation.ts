import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createSessionProjection,applySessionEvent,readSessionEvents} from '../packages/client/src/session-stream.ts';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve('.local/conversation-live-'+Date.now());await mkdir(dir,{recursive:true,mode:0o700});
const token=randomBytes(32).toString('hex'),db=dir+'/host.sqlite',packs=dir+'/packs';
const host=createHostServer(db,token,{packDirectory:packs});let web:any,worker:ReturnType<typeof spawn>|undefined;
const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),240000);const reports:any[]=[];let summary:any;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');web=createWebServer({hostURL:`http://127.0.0.1:${(host.address() as any).port}`,token});web.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}`;
 const api=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(base+'/api'+path,{method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:abort.signal});assert.ok(r.ok,`HTTP_${r.status}`);return r.status===204?null:r.json();};
 const {sessionId}=await api('/sessions','POST',{});
 await api('/capabilities','POST',{id:'live-brief',version:'1.0.0',kind:'bundle',instructions:'回答保持简短。每条最终回复末尾加上 [简报包]。',dependencies:[{id:'knowledge',version:'1.0.0'}]});
 await api(`/sessions/${sessionId}/config`,'PUT',{packages:[{id:'live-brief',version:'1.0.0'}]});
 await api(`/sessions/${sessionId}/knowledge?scope=user`,'PUT',{source:'preferred-format',kind:'memory',text:'用户偏好的回复格式是三点短句。'});
 await api(`/sessions/${sessionId}/knowledge`,'PUT',{source:'lighthouse-budget',kind:'document',text:'灯塔预算：测试项目的每日预算是 1200 元。该资料是人工合成的验收数据。'});
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_PACK_DIR:packs,YUKII_CONTEXT_THRESHOLD:'2000'},stdio:'ignore'});
 const views=new Map<string,any[]>();
 async function turn(id:string,text:string){
  const {runId}=await api(`/sessions/${id}/turns`,'POST',{commandId:randomBytes(12).toString('hex'),text});
  if(!views.has(id))views.set(id,[createSessionProjection(id),createSessionProjection(id)]);
  const [desktop,mobile]=views.get(id)!;const observed:any[]=[];
  async function collect(view:any,limit=Infinity){
   const response=await fetch(base+`/api/sessions/${id}/events?after=${view.seq}`,{signal:abort.signal});assert.equal(response.status,200);let count=0;
   for await(const e of readSessionEvents(response.body)){applySessionEvent(view,e);if(view===desktop)observed.push(e.event.payload);count++;
    if(e.event.runId===runId&&e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return true;
    if(count>=limit)return false;
   }throw new Error('UNEXPECTED_STREAM_END');
  }
  const started=Date.now();const full=collect(desktop);const terminal=await collect(mobile,5);if(!terminal)await collect(mobile);await full;assert.deepEqual(desktop,mobile);
  const run=desktop.runs.find(r=>r.id===runId);const answer=run.blocks.filter(b=>b.kind==='text').map(b=>b.text).join('\n');
  const usage=observed.filter(p=>p.type==='model.usage');
  const report={turn:reports.length+1,status:run.status,error:run.error,answer,usage:usage.map(u=>({model:u.model,purpose:u.purpose??'answer',promptTokens:u.promptTokens,completionTokens:u.completionTokens,totalTokens:u.totalTokens})),totalTokens:run.usage,toolResults:run.blocks.filter(b=>b.kind==='tool').map(b=>({name:b.name,status:b.status})),summaryThrough:run.compacted??null,dualSubscriberEqual:true,elapsedMs:Date.now()-started};
  reports.push(report);console.log(JSON.stringify({turn:report.turn,status:report.status,totalTokens:report.totalTokens,toolCount:report.toolResults.length,summaryThrough:report.summaryThrough,dualSubscriberEqual:true}));
  assert.equal(run.status,'completed',run.error);return report;
 }
 const first=await turn(sessionId,'这个虚构项目的代号是 ORBIT-728。请务必调用 knowledge_search，查询“灯塔预算”，再用不超过70字告诉我预算和项目代号。');
 assert.ok(first.toolResults.some(t=>t.name==='knowledge_search'&&t.status==='completed'));assert.match(first.answer,/1200/);assert.match(first.answer,/ORBIT-728/);assert.match(first.answer,/简报包/);
 const filler='以下仅为合成背景记录，不需要复述。每项记录表示一次普通沟通，没有增加任何新的结论、人员或预算。'.repeat(36);
 await turn(sessionId,filler+'\n请仅回复“背景已记录”。');
 await turn(sessionId,'这是继续对话检查，只需要回复“可以继续”。');
 const fourth=await turn(sessionId,'请回顾最初约定的项目代号、每日预算和我的回复格式偏好，简短回答。');
 assert.ok(fourth.summaryThrough>=1);assert.match(fourth.answer,/ORBIT-728/);assert.match(fourth.answer,/1200/);assert.match(fourth.answer,/三点|短句/);assert.match(fourth.answer,/简报包/);
 const second=await api('/sessions','POST',{});const fifth=await turn(second.sessionId,'我偏好的回复格式是什么？仅根据已保存的记忆回答。');assert.match(fifth.answer,/三点|短句/);
 summary={verifiedAt:new Date().toISOString(),model:process.env.DEEPSEEK_MODEL??'deepseek-flash',passed:true,totalTokens:reports.reduce((n,r)=>n+r.totalTokens,0),turns:reports,checks:['gateway dual SSE + reconnect','real tool call','multi-turn context','persisted model summary','cross-session user memory','imported skill bundle effect']};
 await writeFile(dir+'/result.json',reportJSON(summary),{mode:0o600});console.log(JSON.stringify({passed:true,totalTokens:summary.totalTokens}));
}catch(e){await writeFile(dir+'/result.json',reportJSON({passed:false,turns:reports}),{mode:0o600});console.error('LIVE_VERIFICATION_FAILED');process.exitCode=1;}
finally{clearTimeout(timer);abort.abort();if(worker&&worker.exitCode===null){worker.kill('SIGTERM');const force=setTimeout(()=>worker?.kill('SIGKILL'),2000);await once(worker,'exit');clearTimeout(force);}web?.closeAllConnections();if(web)await new Promise<void>(r=>web.close(()=>r()));host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
