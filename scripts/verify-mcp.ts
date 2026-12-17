import { reportJSON } from './private-report.ts';
import {oauthFixture} from '../tests/fixtures/oauth-server.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {mcpFixture} from '../tests/fixtures/mcp-server.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const media=process.argv.includes("--media");
const content=process.argv.includes('--content'),stdio=process.argv.includes('--stdio');
if(stdio&&(content||process.argv.includes('--oauth')))throw Error('Use --stdio alone');
const issuer=process.argv.includes('--oauth')?await oauthFixture():undefined;
const peer=stdio?undefined:await mcpFixture(media?'dynamic':content?'content':'tools',issuer?.accepts),dir=resolve('.local/mcp-live-'+Date.now());mkdirSync(dir,{recursive:true});
const configPath=join(dir,'connectors.json'),db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const endpoint=stdio?{stdio:{entry:resolve('tests/fixtures/stdio-office.mjs')}}:{url:peer!.url,oauth:issuer?.config};
writeFileSync(configPath,JSON.stringify([{id:'synthetic-office',title:'合成办公资料测试',description:'仅返回虚构验证编号',...endpoint}]));
const host=createHostServer(db,token,{mcpConfig:configPath}),store=new Store(db),abort=new AbortController();let worker,web;
const timer=setTimeout(()=>abort.abort(),180000);const report:any[]=[];
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(p,method='GET',body?)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 const {sessionId}=await api('/sessions','POST',{});await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 const browser=async action=>{
  const proc=spawn('python3',['scripts/oauth-browser.py','http://127.0.0.1:'+web.address().port+'/?session='+sessionId,action],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(proc,'exit'))[0],0);
 };
 if(issuer){
  web=createWebServer({hostURL:base,token});web.listen(0,'127.0.0.1');await once(web,'listening');
  await browser('login');
 }else await api(`/sessions/${sessionId}/connectors`,'PUT',{id:'synthetic-office',enabled:true,expectedRevision:0});
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_HOST_TOKEN:token,PORT:String(host.address().port),YUKII_MCP_CONFIG:configPath},stdio:'ignore'});
 for(const decision of media||content?['approved']:['approved','rejected']){
  const {runId}=await api(`/sessions/${sessionId}/turns`,'POST',{commandId:randomUUID(),text:content?'请通过已连接的服务分别列出资源和提示词目录，从目录中读取 weekly-report，并获取 weekly_summary 模板，team 参数填 Orion。再用 templates 工具列出资源模板并读取 monthly-report，team 为 Orion，month 为 2026-11。最终仅返回三项各自的验证编号。不要调用其他工具。':decision==='approved'?'请实际调用合成办公资料测试服务的 office_lookup，query=report，告诉我返回的验证编号。':'请再次实际调用 office_lookup，query=report。如果这次被拒绝，不要重试或换工具，简短说明本次未查询即可。'});
  const collect=async(control:boolean)=>{const r=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const view=createSessionProjection(sessionId),events=[];
   for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);if(e.event.runId!==runId)continue;events.push(e.event);
    // Only this isolated synthetic test auto-decides; production has no auto-approval path.
    if(control&&e.event.payload.type==='tool.approval.requested')await api(`/sessions/${sessionId}/approvals/${e.event.payload.approvalId}`,'POST',{decision});
    if(e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return events;
   }throw Error('STREAM_ENDED');};
  const [a,b]=await Promise.all([collect(true),collect(false)]);assert.deepEqual(a,b);assert.equal(store.status(runId),'completed');
  const payloads=a.map(e=>e.payload);assert.ok(payloads.some(p=>p.type==='tool.approval.resolved'&&p.state===decision));
  if(media){
   assert.ok(payloads.some(p=>p.type==='connector.changed'&&p.ready))
   const file=payloads.find(p=>p.type==='connector.attachments').files[0]
   assert.equal(file.mime,'image/png')
   assert.ok(!JSON.stringify(a).includes('iVBORw0KGgo'))
   assert.equal((await fetch(base+'/sessions/'+store.createSession()+'/media/'+file.id,{headers:{authorization:'Bearer '+token}})).status,404)
   web=createWebServer({hostURL:base,token});web.listen(0,'127.0.0.1');await once(web,'listening')
   const proc=spawn('python3',['scripts/media-browser.py','http://127.0.0.1:'+web.address().port+'/?session='+sessionId],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}})
   assert.equal((await once(proc,'exit'))[0],0)
  }
  if(stdio){
   assert.ok(payloads.some(p=>p.type==='connector.status'&&p.ready));
   const answer=payloads.filter(p=>p.type==='message.delta').map(p=>p.text).join('');
   assert.ok(answer.length>0);
   if(decision==='approved'){
    assert.match(answer,/MCP_STDIO_5297/);
    assert.equal(payloads.filter(p=>p.type==='tool.result'&&!p.isError&&p.result.includes('MCP_STDIO_5297')).length,1);
   }else{
    assert.ok(payloads.some(p=>p.type==='tool.result'&&p.isError&&p.result.includes('MCP_APPROVAL_REJECTED')));
    assert.ok(!payloads.some(p=>p.type==='tool.result'&&!p.isError&&p.name.startsWith('mcp_')));
   }
  }else if(content){
   const answer=payloads.filter(p=>p.type==='message.delta').map(p=>p.text).join('');
   for(const code of ['RES_7924','PRM_3518','TMPL_4602']){
    assert.ok(payloads.some(p=>p.type==='tool.result'&&!p.isError&&p.result.includes(code)));
    assert.ok(answer.includes(code));
   }
   assert.ok(peer!.calls.some(c=>c.arguments?.team==='Orion'));
   assert.ok(peer!.calls.some(c=>c.uri==='office://reports/Orion?month=2026-11'));
   for(const method of ['resources/templates/list','resources/list','resources/read','prompts/list','prompts/get'])assert.ok(peer!.methods.includes(method));
   assert.ok(!peer!.methods.includes('tools/list'));
  }else if(decision==='approved')assert.ok(payloads.some(p=>p.type==='tool.result'&&p.result.includes('MCP_OFFICE_8246')));
  else assert.ok(payloads.some(p=>p.type==='tool.result'&&p.isError&&p.result.includes('MCP_APPROVAL_REJECTED')));
  report.push({decision,dualSSE:true,runId,tokens:payloads.filter(p=>p.type==='model.usage').reduce((n,p)=>n+p.totalTokens,0)});
 }
 if(issuer){
  assert.equal(issuer.refreshes,1);assert.ok(issuer.requests>0);
  await browser('revoke');assert.ok(issuer.disconnected);
  const [binding]=await api('/sessions/'+sessionId+'/connectors');
  assert.ok(!binding.enabled&&!binding.credentialReady);
  console.log('OAuth browser login, rotation, authenticated requests, revocation and dual UI updates passed');
 }
 if(peer)assert.equal(peer.calls.length,content?3:1);const result={passed:true,reports:report,totalTokens:report.reduce((n,r)=>n+r.tokens,0),externalCalls:peer?.calls.length,stdio};
 writeFileSync(join(dir,'result.json'),reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{clearTimeout(timer);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();await peer?.close();if(web){web.closeAllConnections();web.close();}await issuer?.close();}
