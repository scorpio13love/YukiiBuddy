import {createWebServer} from '../apps/web/server.mjs';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {mcpFixture} from '../tests/fixtures/mcp-server.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';

import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const peer=await mcpFixture(),dir=resolve('.local/permission-live-'+Date.now());mkdirSync(dir,{recursive:true});
const configPath=join(dir,'connectors.json'),db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
writeFileSync(configPath,JSON.stringify([{id:'synthetic-office',title:'合成办公资料测试',description:'仅返回虚构验证编号',url:peer.url}]));
const host=createHostServer(db,token,{mcpConfig:configPath}),store=new Store(db),abort=new AbortController();let worker;
const timer=setTimeout(()=>abort.abort(),180000);
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(p,method='GET',body?)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 const {sessionId}=await api('/sessions','POST',{});await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 await api(`/sessions/${sessionId}/connectors`,'PUT',{id:'synthetic-office',enabled:true,expectedRevision:0});
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:configPath},stdio:'ignore'});
 const wait=async(fn)=>{while(!fn()){abort.signal.throwIfAborted();await new Promise(r=>setTimeout(r,50));}};
 const web=createWebServer({hostURL:base,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 try{
  const browser=spawn('python3',['scripts/permissions-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sessionId}`],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(browser,'exit'))[0],0);
 }finally{web.closeAllConnections();web.close();}
 for(const permission of ['always','auto','allow']){
  const sid=store.createSession();store.setPackages(sid,[]);
  const path=`/sessions/${sid}`;
  await api(path+'/permission','PUT',{permission,expectedRevision:0});
  const local=permission==='always';
  if(local)writeFileSync(join(workspace(db,sid),'sample.txt'),'SAMPLE_8246');
  else await api(path+'/connectors','PUT',{id:'synthetic-office',enabled:true,expectedRevision:0});
  const text=local?'仅调用 read 读取 sample.txt 并回答原文。':'仅调用一次 office_lookup，query=report，回答验证编号。';
  const {runId}=await api(path+'/turns','POST',{text,commandId:randomUUID()});
  const status=()=>store.status(runId);
  await wait(()=>['waiting_approval','failed','completed'].includes(status()));
  if(permission!=='allow'){
   assert.equal(status(),'waiting_approval');
   const id=store.checkpoint(runId)!.turn.approvalId;
   const row=store.approvals.get(id);
   assert.equal(row.connector,local?'builtin':'synthetic-office');
   assert.deepEqual(JSON.parse(row.args),local?{path:'sample.txt'}:{query:'report'});
   await api(path+'/approvals/'+id,'POST',{decision:'approved'});
   await wait(()=>['completed','failed'].includes(status()));
  }
  assert.equal(status(),'completed');
  const events=store.events(runId,0).map(e=>e.payload);
  assert.equal(events.filter(e=>e.type==='tool.approval.requested').length,permission==='allow'?0:1);
  assert.ok(events.some(e=>e.type==='tool.result'&&e.result.includes('8246')));
  const tokens=events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0);
  console.log({permission,tokens});
 }
 assert.equal(peer.calls.length,2);
}finally{clearTimeout(timer);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();await peer.close();}
