import { reportJSON } from './private-report.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
const dir=mkdtempSync(join(tmpdir(),'buddy-script-')),db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const host=createHostServer(db,token),store=new Store(db),abort=new AbortController();let worker;
const timer=setTimeout(()=>abort.abort(),180000);const report:any[]=[];
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(p,method='GET',body?)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 const {sessionId}=await api('/sessions','POST',{});await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_HOST_TOKEN:token,YUKII_PACK_DIR:join(dir,'packs'),YUKII_MCP_CONFIG:''},stdio:'ignore'});
 const plugin=(await api('/catalog')).items.find(p=>p.id==='list-cleanup');
 assert.ok(plugin.panel&&plugin.commands[0].name==='dedupe');
 for(const decision of ['approved','rejected']){
  const {runId}=await api(`/sessions/${sessionId}/turns`,'POST',{commandId:randomUUID(),references:[{id:'list-cleanup',version:'1.0.0'}],
   text:plugin.commands[0].prompt+'请实际调用清单去重脚本一次，返回去重结果和重复数量。若拒绝则停止，不要重试或使用其他工具。清单如下\n青梅\n乌龙\n青梅'});
  const collect=async(control:boolean)=>{const r=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const view=createSessionProjection(sessionId),events=[];
   for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);if(e.event.runId!==runId)continue;events.push(e.event);
    // Only this isolated synthetic test auto-decides; production has no auto-approval path.
    if(control&&e.event.payload.type==='tool.approval.requested')await api(`/sessions/${sessionId}/approvals/${e.event.payload.approvalId}`,'POST',{decision});
    if(e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status)){
     const cards=view.runs.find(r=>r.id===runId).blocks.filter(b=>b.card).map(b=>b.card);
     assert.deepEqual(cards,decision==='approved'?[{title:'去重后的清单',lines:['青梅','乌龙']}]:[]);
     return events;
    }
   }throw Error('STREAM_ENDED');};
  const [a,b]=await Promise.all([collect(true),collect(false)]);assert.deepEqual(a,b);assert.equal(store.status(runId),'completed');
  const payloads=a.map(e=>e.payload);assert.ok(payloads.some(p=>p.type==='tool.approval.resolved'&&p.state===decision));
  assert.match(store.history(sessionId).at(-1)[0].content,/去重规则：忽略空行/);
  const results=payloads.filter(p=>p.type==='tool.result'&&p.name.startsWith('script_'));
  assert.equal(results.length,1);
  const answer=payloads.filter(p=>p.type==='message.delta').map(p=>p.text).join('');
  assert.ok(answer.trim());
  if(decision==='approved'){
   assert.ok(!results[0].isError && results[0].result.includes('"duplicates":1'));
   assert.match(answer,/青梅/);assert.match(answer,/乌龙/);
  }else assert.ok(results[0].isError&&results[0].result.includes('SCRIPT_APPROVAL_REJECTED'));
  report.push({decision,dualSSE:true,runId,tokens:payloads.filter(p=>p.type==='model.usage').reduce((n,p)=>n+p.totalTokens,0)});
 }
 console.log(reportJSON({reports:report}));
 if(process.argv.includes('--browser')){
  const web=createWebServer({hostURL:base,token});
  web.listen(0,'127.0.0.1');await once(web,'listening');
  try{
   const proc=spawn('python3',['scripts/plugin-browser.py','http://127.0.0.1:'+web.address().port+'/?session='+sessionId],
    {stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
   assert.equal((await once(proc,'exit'))[0],0);
  }finally{web.closeAllConnections();web.close();}
 }
}finally{
 clearTimeout(timer);abort.abort();
 if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
 host.closeAllConnections();host.close();store.close();rmSync(dir,{recursive:true,force:true});
}
