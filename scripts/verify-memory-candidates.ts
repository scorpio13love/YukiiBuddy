import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {KnowledgeStore} from '../packages/context/src/index.ts';
import {Store} from '../packages/host/src/store.ts';
import {readSessionEvents} from '../packages/client/src/session-stream.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir=resolve('.local/memory-live-'+Date.now());mkdirSync(dir,{recursive:true});const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex'),host=createHostServer(db,token),store=new Store(db),abort=new AbortController();const timer=setTimeout(()=>abort.abort(),180000);let worker;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(p,method='GET',body?)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:''},stdio:'ignore'});
 const reports=[];
 const turn=async(sid,text)=>{const {runId}=await api(`/sessions/${sid}/turns`,'POST',{text,commandId:randomUUID()});const collect=async()=>{const r=await fetch(base+`/sessions/${sid}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal}),events=[];for await(const e of readSessionEvents(r.body)){if(e.event.runId!==runId)continue;events.push(e.event.payload);if(e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return events;}throw Error('ENDED');};const [a,b]=await Promise.all([collect(),collect()]);assert.deepEqual(a,b);assert.equal(store.status(runId),'completed');reports.push({runId,dualSSE:true,tokens:a.filter(p=>p.type==='model.usage').reduce((n,p)=>n+p.totalTokens,0)});return a;};
 const {sessionId}=await api('/sessions','POST',{});await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 await turn(sessionId,'这是虚构办公测试。我的长期写作偏好：周报统一按“结论→风险→下一步”排序。请把这一偏好提出为待确认记忆建议，尚不要声称已经记住。');
 const candidates=await api(`/sessions/${sessionId}/memory-candidates`);assert.equal(candidates.length,1);const c=candidates[0];assert.notEqual(c.source,'当前用户消息');assert.ok(c.body.includes('结论')&&c.body.includes('风险'));
 assert.equal((await api(`/sessions/${sessionId}/knowledge?scope=user`)).length,0);
 const knowledge=new KnowledgeStore(db);
 try{knowledge.put(sessionId,c.source+'旧版','memory',c.body+'（旧版）');}finally{knowledge.close();}
 const endpoint=`/sessions/${sessionId}/memory-candidates/${c.id}`;
 const decision={decision:'accept',scope:'user',expectedRevision:null};
 const stale=await fetch(base+endpoint,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(decision),signal:abort.signal});
 assert.equal(stale.status,409);
 const [review]=await api(`/sessions/${sessionId}/memory-candidates`);
 assert.equal(review.related[0].scope,'session');
 await api(endpoint,'POST',{...decision,reviewRevision:review.reviewRevision});
 const {sessionId:next}=await api('/sessions','POST',{});await api(`/sessions/${next}/config`,'PUT',{packages:[]});
 const events=await turn(next,'请根据我已保存的周报格式偏好写一份非常简短的虚构周报：项目正常推进，无阻塞，下周继续联调。');
 assert.ok(events.some(p=>p.type==='context.prepared'&&p.sources.includes('user:'+c.source)));
 const answer=events.filter(p=>p.type==='message.delta').map(p=>p.text).join('');assert.ok(answer.indexOf('结论')>=0&&answer.indexOf('风险')>answer.indexOf('结论')&&answer.indexOf('下一步')>answer.indexOf('风险'));
 const result={passed:true,source:c.source,reports,totalTokens:reports.reduce((n,r)=>n+r.tokens,0)};writeFileSync(join(dir,'result.json'),reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{clearTimeout(timer);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();}
