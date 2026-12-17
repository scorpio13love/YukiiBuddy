import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent,applyHostChange} from '../packages/client/src/session-stream.ts';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const dir=resolve('.local/goals-live-'+Date.now());mkdirSync(dir,{recursive:true});const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex'),host=createHostServer(db,token),store=new Store(db),abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),360000);let worker;const reports=[],peers=[],streams=[];
async function until(fn:()=>boolean){while(!fn()){abort.signal.throwIfAborted();await delay(100,undefined,{signal:abort.signal});}}
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok,'HTTP '+r.status);return r.status===204?null:r.json();};
 const {sessionId}=await api('/sessions','POST');await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 for(let i=0;i<2;i++){const peer={view:createSessionProjection(sessionId),settings:{seq:0},changes:[]};peers.push(peer);streams.push((async()=>{const r=await fetch(base+`/sessions/${sessionId}/events?settings=1`,{headers:{authorization:'Bearer '+token},signal:abort.signal});for await(const e of readSessionEvents(r.body)){if(e.change){if(applyHostChange(peer.settings,e.change))peer.changes.push(e.change);}else applySessionEvent(peer.view,e);}})().catch(e=>{if(!abort.signal.aborted)throw e;}));}
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db},stdio:'ignore'});await until(()=>!!store.db.prepare('SELECT 1 FROM runtime_lease WHERE expires>?').get(Date.now()));
 for(const mode of ['ask','plan']){const current=await api(`/sessions/${sessionId}/mode`);await api(`/sessions/${sessionId}/mode`,'PUT',{mode,expectedRevision:current.revision});}
 const command=async(action:string,extra={})=>{const {goal}=await api(`/sessions/${sessionId}/goal`);return (await api(`/sessions/${sessionId}/goal`,'PUT',{action,expectedRevision:goal?.revision??0,...extra})).goal;};
 await api(`/sessions/${sessionId}/knowledge`,'PUT',{source:'Goal synthetic brief',kind:'document',text:'The verification code is MIXED_GOAL_73. This is synthetic test material.'});
 const [material]=await api(`/sessions/${sessionId}/knowledge`);
 const attachments={materials:[{scope:'session',source:material.source,revision:material.revision}],references:[{id:'briefing',version:'1.0.0'}]};
 let goal=await command('create',{text:'这是隔离目录的虚构续轮验证，必须分两个自动轮次完成。第一轮 write 创建 phase.txt 内容严格为 GOAL_PHASE_ONE，然后调用 update_plan 将创建标为 completed、回读核验标为 pending，再单独调用 goal_report continue 并结束回复；不要同轮完成第二步。第二轮 read phase.txt 验证内容正确后，使用 update_plan 更新同一份两项清单为全部 completed，再单独调用 goal_report complete，简短汇报。不要执行 Bash。',maxTurns:3,...attachments});assert.equal(goal.status,'paused');
 const current=await api(`/sessions/${sessionId}/mode`);await api(`/sessions/${sessionId}/mode`,'PUT',{mode:'default',expectedRevision:current.revision});await delay(250);assert.equal(store.goal(sessionId)!.turns,0);
 goal=await command('resume');
 async function terminal(id:string){await until(()=>{const g=store.goal(sessionId);return g?.id===id&&['complete','blocked'].includes(g.status);});const g=store.goal(sessionId)!;await until(()=>peers.every(p=>p.changes.some(e=>e.type==='session.goal.changed'&&e.revision===g.revision)&&p.view.runs.filter(r=>r.goalId===id).every(r=>['completed','failed'].includes(r.status))));assert.deepEqual(peers[0].view,peers[1].view);const runs=peers[0].view.runs.filter(r=>r.goalId===id);const report={goalId:id,status:g.status,reason:g.reason,turns:g.turns,tokens:g.tokens,dualSSE:true,runs:runs.map(r=>({id:r.id,status:r.status,tokens:r.usage,tools:r.blocks.filter(b=>b.kind==='tool').map(b=>({name:b.name,status:b.status})),answer:r.blocks.filter(b=>b.kind==='text').map(b=>b.text).join('')}))};reports.push(report);console.log(JSON.stringify({status:g.status,turns:g.turns,tokens:g.tokens}));return report;}
 await api(`/sessions/${sessionId}/knowledge`,'PUT',{source:'Goal synthetic brief',kind:'document',text:'Changed after goal creation; must not replace frozen material.'});
 const first=await terminal(goal.id);assert.equal(first.status,'complete');assert.equal(first.turns,2);
 const progress=peers[0].view.runs.filter(r=>r.goalId===goal.id).map(r=>r.progress?.map(item=>item.status));
 assert.deepEqual(progress,[['completed','pending'],['completed','completed']]);
 assert.ok(first.runs.every(r=>r.answer.trim().length>0),'Every real reply must be visible on SSE');assert.equal(readFileSync(join(workspace(db,sessionId),'phase.txt'),'utf8').trimEnd(),'GOAL_PHASE_ONE');
 for(const run of first.runs){const row=store.db.prepare('SELECT body FROM transcripts WHERE run_id=?').get(run.id);assert.ok(row);const messages=JSON.parse(String(row.body));assert.ok(messages.some(m=>m.role==='user'&&m.content?.includes('MIXED_GOAL_73')&&m.content?.includes('briefing')));}
 goal=await command('edit',{text:'虚构受阻验证：目标需要用户提供尚未提供的会议主题，不能猜测或访问外部服务。请调用 goal_report blocked，说明需要会议主题，然后结束。',maxTurns:2});const blocked=await terminal(goal.id);assert.equal(blocked.status,'blocked');assert.equal(blocked.turns,1);
 goal=await command('create',{text:'虚构预算验证：本轮不要读写文件，只调用 goal_report continue，summary 写下一轮需要继续整理，然后简短结束。本轮不要报告完成。',maxTurns:1});const budget=await terminal(goal.id);assert.equal(budget.reason,'budget_exhausted');assert.equal(budget.turns,1);
 assert.deepEqual(peers[0].changes.filter(e=>e.type==='session.mode.changed').map(e=>e.mode),['ask','plan','default']);assert.deepEqual(peers[0].changes,peers[1].changes);
 await command('clear');await until(()=>peers.every(p=>p.changes.some(e=>e.type==='session.goal.changed'&&e.goal.status==='cleared')));assert.deepEqual(peers[0].changes,peers[1].changes);
 const count=peers[0].view.runs.length;await delay(300);assert.equal(store.db.prepare('SELECT count(*) AS n FROM runs').get()!.n,count);
 const result={passed:true,verifiedAt:new Date().toISOString(),totalTokens:reports.reduce((n,r)=>n+r.tokens,0),reports};writeFileSync(join(dir,'result.json'),reportJSON(result),{mode:0o600});console.log(JSON.stringify({passed:true,totalTokens:result.totalTokens}));
}finally{clearTimeout(timeout);abort.abort();await Promise.allSettled(streams);if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();}
