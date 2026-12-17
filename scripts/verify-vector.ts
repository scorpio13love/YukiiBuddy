import {recall} from '../packages/context/src/vector.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {KnowledgeStore,sourceRevision} from '../packages/context/src/index.ts';
import {Store} from '../packages/host/src/store.ts';
import {readSessionEvents} from '../packages/client/src/session-stream.ts';
import {mkdirSync} from 'node:fs';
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
 const k=new KnowledgeStore(db);
 const old='乘飞机出公差时只接受走道旁的位置，绝不坐窗边。';
 k.put('user:local','旅行习惯','memory',old);
 for(let i=0;i<300;i++)k.put('user:local','饮料'+i,'memory','下午茶喝绿茶'+i);
 const events=await turn(sessionId,'我的长期偏好变了，以后因公订航班只选靠窗座位，不接受过道座。请调用 memory_propose，标题为机票选座，提出这条新记忆建议供我确认。');
 const ann=await recall(k,sessionId,'出差坐飞机选哪种座位？',abort.signal);
 assert.ok(ann.approximate&&ann.scored===96&&ann.hits.some(h=>h.source==='user:旅行习惯'));
 console.log({indexed:ann.count,scored:ann.scored});
 assert.ok(events.some(p=>p.type==='context.prepared'&&p.sources.includes('user:旅行习惯')),'vector recall');
 const [c]=await api(`/sessions/${sessionId}/memory-candidates`);
 assert.ok(c?.related.some(r=>r.contradiction),'conflict');
 console.log({tokens:reports[0].tokens,dualSSE:true,vectorRecall:true,contradiction:true});
 const {sessionId:archive}=await api('/sessions','POST',{});
 await api(`/sessions/${archive}/config`,'PUT',{packages:[]});
 store.transaction(()=>{
  const run=store.db.prepare("INSERT INTO runs(id,command_id,input,status,session_id) VALUES(?,?,'','completed',?)");
  const put=store.db.prepare('INSERT INTO transcripts VALUES(?,?)');
  for(let i=0;i<10000;i++){
   const id=randomUUID();
   run.run(id,id,archive);
   put.run(id,JSON.stringify([{role:'user',content:i===7?'星桥项目归档编号 QZ87265':'普通记录 '+i}]));
  }
  store.saveSummary(archive,9998,'已归档历史记录，具体内容请查询原文。');
 });
 const history=await turn(archive,'调用 conversation_search 搜索“星桥项目”并只回答该项目的归档编号。');
 assert.ok(history.some(p=>p.type==='tool.result'&&p.name==='conversation_search'&&p.result.includes('QZ87265')));
 assert.ok(history.filter(p=>p.type==='message.delta').map(p=>p.text).join('').includes('QZ87265'));
 console.log('history tokens',reports[1].tokens);
 const web=createWebServer({hostURL:base,token});web.listen(0,'127.0.0.1');await once(web,'listening');
 try{
  const browser=spawn('python3',['scripts/memory-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sessionId}`],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(browser,'exit'))[0],0);
  assert.equal(k.get('user:local','旅行习惯')?.body,old);
  assert.equal(k.list(sessionId)[0]?.body,'出差订机票请优先选靠窗的座位。');
  const edit={source:'旅行习惯',kind:'memory',text:'出差乘机只接受靠窗座位，拒绝走道座位。',expectedRevision:sourceRevision('memory',old)};
  const path=`/sessions/${sessionId}/knowledge?scope=user`;
  const review=await api(path,'PUT',edit);
  assert.ok(review.confirmation&&review.warnings.length);
  assert.equal(k.get('user:local','旅行习惯')?.body,old);
  const accepted=await fetch(base+path,{method:'PUT',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...edit,confirmation:review.confirmation})});
  assert.equal(accepted.status,204);
  assert.equal(k.get('user:local','旅行习惯')?.body,edit.text);
  console.log('saved edit tokens',review.reviewTokens);
  const fresh=store.createSession();store.setPackages(fresh,[]);
  for(let i=0;i<7;i++){
   const input=i===1?'以后我的每份周报都必须先写结论，再列风险。':'这一次请计算 1+1。';
   const id=randomUUID();
   store.transaction(()=>{
    store.db.prepare("INSERT INTO runs(id,command_id,input,status,session_id) VALUES(?,?,?,'completed',?)").run(id,id,input,fresh);
    store.db.prepare("INSERT INTO transcripts VALUES(?,?)").run(id,JSON.stringify([{role:'user',content:input},{role:'assistant',content:'收到'}]));
   });
  }
  await turn(fresh,'只回复 OK，无需调用工具。');
  assert.ok(store.memoryCandidates.list(fresh).some(c=>String(c.evidence).includes('周报')));
  assert.equal(k.list(fresh).length,0);
  console.log('distill turn tokens',reports.at(-1).tokens);
 }finally{web.closeAllConnections();web.close();k.close();}
}finally{clearTimeout(timer);abort.abort();if(worker){worker.kill('SIGTERM');await once(worker,'exit');}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();}
