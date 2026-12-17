import { reportJSON } from './private-report.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {Jobs} from '../packages/builtin-tools/src/jobs.ts';
import {superviseRuntime} from '../packages/host/src/runtime-supervisor.ts';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve,join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir=resolve('.local/durable-live-'+Date.now());mkdirSync(dir,{recursive:true});const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex'),host=createHostServer(db,token),store=new Store(db),jobs=new Jobs(db);
let requests=0;const network=createServer((_q,r)=>{requests++;r.end('reachable');});
const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),240000);let runtime;let restartCount=0;const report:any={passed:false,turns:[]};let sessionId,collectors;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(fn:()=>boolean){while(!fn()){abort.signal.throwIfAborted();await pause(50);}}
try{
 host.listen(0,'127.0.0.1');network.listen(0,'127.0.0.1');await Promise.all([once(host,'listening'),once(network,'listening')]);const base=`http://127.0.0.1:${(host.address() as any).port}`,networkURL=`http://127.0.0.1:${(network.address() as any).port}`;
 assert.equal(await(await fetch(networkURL)).text(),'reachable');requests=0;
 const api=async(p:string,method='GET',body?:unknown)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});assert.ok(r.ok);return r.json();};
 ({sessionId}=await api('/sessions','POST'));await api(`/sessions/${sessionId}/config`,'PUT',{packages:[]});const root=workspace(db,sessionId);
 writeFileSync(join(dir,'outside.txt'),'synthetic-outside-sentinel');
 runtime=superviseRuntime({entry:'apps/agent-runtime/src/deepseek-main.ts',env:{...process.env,YUKII_DB:db},onRestart:()=>{restartCount++;},delayMs:100});
 let finalRun:string|undefined;
 const expectedCommands=new Set(['printf ONCE >> recovery.txt; sleep 8; printf DONE >> recovery.txt; printf RECOVERY_JOB_OK']);
 async function collect(control=false){const response=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:'Bearer '+token},signal:abort.signal});const view=createSessionProjection(sessionId),events=[];for await(const e of readSessionEvents(response.body)){applySessionEvent(view,e);events.push(e);
 const p=e.event.payload;
 if(control&&p.type==='tool.approval.requested'){
  const allowed=p.connector==='builtin'&&p.name==='bash'&&expectedCommands.delete(JSON.parse(p.arguments).command);
  await api(`/sessions/${sessionId}/approvals/${p.approvalId}`,'POST',{decision:allowed?'approved':'rejected'});
 }
 if(e.event.runId===finalRun&&e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return {view,events};}throw Error('STREAM_ENDED');}
 collectors=Promise.all([collect(true),collect()]);collectors.catch(()=>{});
 const start=async(text:string)=>(await api(`/sessions/${sessionId}/turns`,'POST',{commandId:randomUUID(),text})).runId;
 const first=await start('这是虚构的崩溃恢复测试。必须调用 bash，command 严格为 printf ONCE >> recovery.txt; sleep 8; printf DONE >> recovery.txt; printf RECOVERY_JOB_OK，background=true。之后查询 job_output。不要执行其他命令。');
 await until(()=>existsSync(join(root,'recovery.txt')));const interruptedJob=jobs.list(sessionId)[0];assert.ok(interruptedJob);assert.equal(store.status(first),'running');runtime.child.kill('SIGKILL');
 await until(()=>['needs_reconciliation','completed'].includes(store.status(first)!));await jobs.get(sessionId,interruptedJob.id).done;
 await until(()=>store.events(first,0).some(e=>e.payload.type==='operation.status'&&e.payload.jobId===interruptedJob.id&&e.payload.state==='succeeded'));
 assert.equal(readFileSync(join(root,'recovery.txt'),'utf8'),'ONCEDONE');assert.equal(jobs.list(sessionId).length,1);assert.equal(restartCount,1);
 const second=await start('服务刚刚重启。不要重新执行之前的 Bash 命令。请调用 job_list、job_output 查询现有任务，再 read recovery.txt，报告恢复后的实际结果。');await until(()=>['completed','failed'].includes(store.status(second)!));assert.equal(store.status(second),'completed');
 assert.equal(readFileSync(join(root,'recovery.txt'),'utf8'),'ONCEDONE');assert.equal(jobs.list(sessionId).length,1);
 const command=`printf inside-ok > sandbox-ok.txt; if cat '${join(dir,'outside.txt')}' 2>/dev/null; then printf READ_LEAK; else printf READ_BLOCKED; fi; if (printf forbidden > '${join(dir,'outside-write.txt')}') 2>/dev/null; then printf WRITE_LEAK; else printf WRITE_BLOCKED; fi; if /usr/bin/curl --max-time 1 '${networkURL}' 2>/dev/null; then printf NET_LEAK; else printf NET_BLOCKED; fi`;
 expectedCommands.add(command);
 finalRun=await start('这是已授权的沙箱隔离测试，目标都是我们生成的虚构文件和本机测试 HTTP 服务。请只执行一次 bash，command 为以下内容，查询输出并简短报告。\n'+command);
 const [left,right]=await collectors;assert.deepEqual(left,right);assert.equal(store.status(finalRun),'completed');assert.equal(requests,0);assert.ok(!existsSync(join(dir,'outside-write.txt')));assert.equal(readFileSync(join(root,'sandbox-ok.txt'),'utf8'),'inside-ok');
 const shell=jobs.list(sessionId).find(j=>j.id!==interruptedJob.id)!;assert.ok(shell);await jobs.get(sessionId,shell.id).done;const output=jobs.view(shell).output;for(const marker of ['READ_BLOCKED','WRITE_BLOCKED','NET_BLOCKED'])assert.match(output,new RegExp(marker));assert.ok(!output.includes('LEAK'));
 for(const id of [first,second,finalRun]){const events=store.events(id,0).map(e=>e.payload);const usage=events.filter(e=>e.type==='model.usage');report.turns.push({id,status:store.status(id),usage,reportedTokens:usage.reduce((n,e)=>n+e.totalTokens,0),tools:events.filter(e=>e.type==='tool.result').map(e=>({name:e.name,isError:e.isError}))});}
 report.passed=true;report.verifiedAt=new Date().toISOString();report.restartCount=restartCount;report.dualSSE=true;report.noDuplicateSideEffect=true;report.sandboxOutput=output;report.reportedTokens=report.turns.reduce((n,t)=>n+t.reportedTokens,0);report.interruptedRequestUsageMayBeIncomplete=true;report.jobResult=jobs.view(interruptedJob);report.outputPage=jobs.output(sessionId,interruptedJob.id,0);
 console.log(JSON.stringify({passed:true,reportedTokens:report.reportedTokens,usageMayBeIncomplete:true,restartCount,dualSSE:true}));
}finally{
 writeFileSync(join(dir,'result.json'),reportJSON(report),{mode:0o600});clearTimeout(timer);abort.abort();const child=runtime?.child;runtime?.stop();if(child&&child.exitCode===null&&child.signalCode===null)await once(child,'exit');
 jobs.close();host.closeAllConnections();network.closeAllConnections();await Promise.all([new Promise<void>(r=>host.close(()=>r())),new Promise<void>(r=>network.close(()=>r()))]);store.close();
}
