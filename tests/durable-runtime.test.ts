import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync,realpathSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Jobs} from '../packages/builtin-tools/src/jobs.ts';
import {JobStore} from '../packages/builtin-tools/src/job-store.ts';
import {Store} from '../packages/host/src/store.ts';
import {sandboxCommand} from '../packages/builtin-tools/src/sandbox.ts';
import {createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(fn:()=>boolean,timeout=15000){const end=Date.now()+timeout;while(!fn()){if(Date.now()>end)throw Error('WAIT_TIMEOUT');await pause(50);}}
function setup(){const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-durable-')));const root=join(dir,'workspace');mkdirSync(root);return {dir,root,path:join(dir,'host.sqlite')};}

test('Bash sandbox permits workspace operations and denies outside reads, writes, symlinks, network and process signals',{skip:process.platform!=='darwin'&&!(process.platform==='linux'&&process.env.YUKII_TEST_LINUX==='1'),timeout:20000},async()=>{
 const {createServer}=await import('node:http');let requests=0;const network=createServer((_q,r)=>{requests++;r.end('reachable');});network.listen(0,'127.0.0.1');await once(network,'listening');const url=`http://127.0.0.1:${(network.address() as any).port}`;assert.equal(await(await fetch(url)).text(),'reachable');requests=0;
 const {dir,root,path}=setup(),other=setup();const jobs=new Jobs(path);writeFileSync(join(other.dir,'private.txt'),'private-test-value');symlinkSync(other.dir,join(root,'escape'));
 const run=async(command:string)=>{const h=jobs.start('sandbox',root,command,new AbortController().signal,()=>{});await h.done;return jobs.view(h);};
 try{
  const good=await run('printf good > allowed.txt; cat allowed.txt');
  assert.equal(good.output,'good');
  assert.equal(good.sandbox,process.platform==='linux'?'linux-bubblewrap-v1':'macos-seatbelt-v1');
  if(process.platform==='linux')assert.equal((await run('pwd; echo "$HOME"; test -x /usr/bin/curl && echo ready')).output,'/workspace\n/workspace\nready\n');
  for(const command of [`cat '${path}'`,`cat '${other.dir}/private.txt'`,`printf bad > '${other.dir}/outside.txt'`,'cat escape/private.txt',`/usr/bin/curl --max-time 1 ${url}`,`kill -0 ${process.pid}`]){
   const r=await run(command);assert.notEqual(r.exitCode,0,command);assert.ok(!r.output.includes('private-test-value'));
  }
  assert.equal(requests,0);assert.ok(!existsSync(join(other.dir,'outside.txt')));assert.equal(readFileSync(join(root,'allowed.txt'),'utf8'),'good');
  assert.throws(()=>sandboxCommand('/nonexistent-root','true'));assert.throws(()=>jobs.start('sandbox',dir,'true',new AbortController().signal,()=>{}),/JOB_STORE_IN_WORKSPACE/);
 }finally{network.closeAllConnections();await new Promise<void>(r=>network.close(()=>r()));jobs.close();rmSync(dir,{recursive:true,force:true});rmSync(other.dir,{recursive:true,force:true});}
});

test('supervisor survives Runtime SIGKILL, persists output, deduplicates calls and stops from a new client',{skip:process.platform!=='darwin',timeout:20000},async()=>{
 const {dir,root,path}=setup();let child;let jobs:Jobs|undefined;
 try{
  const source=`import {Jobs} from './packages/builtin-tools/src/jobs.ts';const j=new Jobs(process.argv[1]);const h=j.start('s',process.argv[2],'printf once >> count.txt; sleep 1; printf finished',new AbortController().signal,()=>{},'run:call');console.log(h.id);setInterval(()=>{},1000);`;
  child=spawn(process.execPath,['--input-type=module','-e',source,path,root],{stdio:['ignore','pipe','inherit']});
  const [line]=await once(child.stdout,'data');const id=String(line).trim();jobs=new Jobs(path);
  await until(()=>existsSync(join(root,'count.txt')));child.kill('SIGKILL');await once(child,'exit');
  await jobs.get('s',id).done;assert.equal(jobs.view({id}).output,'finished');
  const duplicate=jobs.start('s',root,'printf once >> count.txt; sleep 1; printf finished',new AbortController().signal,()=>{},'run:call');assert.equal(duplicate.id,id);assert.equal(readFileSync(join(root,'count.txt'),'utf8'),'once');
  jobs.close();jobs=new Jobs(path);assert.match(JSON.stringify(jobs.output('s',id,0)),/finished/);
  const long=jobs.start('s',root,'sleep 30',new AbortController().signal,()=>{});await until(()=>long.status==='running');jobs.close();jobs=new Jobs(path);const recovered=jobs.get('s',long.id);recovered.stop();await recovered.done;assert.equal(recovered.status,'stopped');
  assert.throws(()=>jobs!.get('other',id),/JOB_NOT_FOUND/);
 }finally{if(child?.exitCode===null&&child?.signalCode===null)child.kill('SIGKILL');jobs?.close();rmSync(dir,{recursive:true,force:true});}
});

test('lost supervisor is marked uncertain without replay or PID-only kill',()=>{
 const {dir,path}=setup();const s=new JobStore(path);try{
  s.db.prepare("INSERT INTO shell_jobs(id,session,request,root,command,status,created,heartbeat,deadline,pid) VALUES('j','s','r',?,'do not run','running',0,0,1,?)").run(dir,process.pid);
  s.recover();assert.equal(s.get('j')!.status,'needs_reconciliation');assert.equal(s.get('j')!.error,'SUPERVISOR_LOST');
 }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

test('runtime leases fence old writers and recover interrupted runs without automatic replay',()=>{
 const {dir,path}=setup();const a=new Store(path),b=new Store(path);
 try{a.acquireRuntime('a');const sid=a.createSession(),id=a.create('first','create a file',sid);a.claim();a.emit(id,{type:'tool.start',callId:'t',name:'bash'});
 assert.throws(()=>b.acquireRuntime('b'),/ALREADY_ACTIVE/);a.db.prepare('UPDATE runtime_lease SET expires=0').run();b.acquireRuntime('b');
 assert.equal(b.status(id),'needs_reconciliation');assert.equal(a.heartbeatRuntime(),false);assert.throws(()=>a.emit(id,{type:'message.delta',messageId:'late',text:'late'}),/LEASE_LOST/);assert.throws(()=>a.complete(id),/LEASE_LOST/);
 a.releaseRuntime();assert.ok(b.heartbeatRuntime());assert.equal(b.history(sid).length,0);assert.equal(b.recoveryContext(sid)[0].runId,id);
 const view=createSessionProjection(sid);for(const e of b.sessionEvents(sid,0))applySessionEvent(view,e);assert.equal(view.runs[0].blocks[0].status,'interrupted');
 assert.equal(b.claim(),undefined);const next=b.create('second','inspect existing file',sid);assert.equal(b.claim()!.id,next);b.complete(next);b.releaseRuntime();
 }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true});}
});

test('real Runtime restart recovers a killed turn, retains queue and emits one terminal recovery',{timeout:20000},async()=>{
 const {dir,path}=setup(),s=new Store(path);let worker;
 const launch=()=>spawn(process.execPath,['apps/agent-runtime/src/main.ts'],{env:{...process.env,YUKII_DB:path,YUKII_MODEL_PROVIDER:'simulator'},stdio:'ignore'});
 try{const sid=s.createSession(),first=s.create('long','x'.repeat(4000),sid);worker=launch();await until(()=>s.events(first,0).some(e=>e.payload.type==='message.delta'));worker.kill('SIGKILL');await once(worker,'exit');
 const second=s.create('after','continued',sid);worker=launch();await until(()=>s.status(second)==='completed');assert.equal(s.status(first),'needs_reconciliation');assert.equal(s.events(first,0).filter(e=>e.payload.type==='turn/end').length,1);assert.equal(s.history(sid).length,1);
 }finally{if(worker?.exitCode===null&&worker?.signalCode===null){worker.kill('SIGTERM');await once(worker,'exit');}s.close();rmSync(dir,{recursive:true,force:true});}
});

test('local supervisor replaces a crashed Runtime process without restarting Host',{timeout:10000},async()=>{
 const {superviseRuntime}=await import('../packages/host/src/runtime-supervisor.ts');const {dir}=setup(),entry=join(dir,'idle.mjs');writeFileSync(entry,'setInterval(()=>{},1000);');let restarted=0;
 const runtime=superviseRuntime({entry,env:{PATH:'/usr/bin:/bin'},delayMs:20,onRestart:()=>{restarted++;}});
 try{const pid=runtime.child.pid;runtime.child.kill('SIGKILL');await until(()=>runtime.child.pid!==pid);assert.equal(restarted,1);assert.ok(runtime.child.pid);}finally{const child=runtime.child;runtime.stop();await once(child,'exit');rmSync(dir,{recursive:true,force:true});}
});

test('durable output pagination, output cap and deadline termination remain bounded',{skip:process.platform!=='darwin',timeout:15000},async()=>{
 const {dir,root,path}=setup();const jobs=new Jobs(path);
 try{
  const first=jobs.start('s',root,"printf '%010000d' 0",new AbortController().signal,()=>{});await first.done;
  let after=0,body='';while(true){const page=jobs.output('s',first.id,after);if(!page.chunks.length)break;body+=page.chunks.map(c=>c.text).join('');assert.ok(JSON.stringify(page).length<32768);after=page.nextAfter;}
  assert.equal(body.length,10000);assert.equal(body,'0'.repeat(10000));
  const flood=jobs.start('s',root,'/usr/bin/yes x',new AbortController().signal,()=>{});await flood.done;assert.equal(jobs.view(flood).error,'OUTPUT_LIMIT');assert.ok(jobs.view(flood).outputBytes<=1024*1024);
  assert.match(jobs.view(flood).outputPolicy ?? '', /after=0/);
  assert.equal(jobs.view(flood).hint, undefined);
  const timed=jobs.start('s',root,"/bin/sh -c 'sleep 2; printf bad > should-not-exist.txt' & wait",new AbortController().signal,()=>{});await until(()=>timed.status==='running');jobs.store.db.prepare('UPDATE shell_jobs SET deadline=? WHERE id=?').run(Date.now()-1,timed.id);await timed.done;assert.equal(jobs.view(timed).error,'TIMEOUT');await pause(2100);assert.ok(!existsSync(join(root,'should-not-exist.txt')));
 }finally{jobs.close();rmSync(dir,{recursive:true,force:true});}
});

test('a supervisor crash closes its sandbox group before the next write',{skip:process.platform!=='darwin',timeout:10000},async()=>{
 const {dir,root,path}=setup();
 const store=new JobStore(path),now=Date.now();
 const marker=join(root,'marker');
 store.db.prepare("INSERT INTO shell_jobs(id,session,request,root,command,status,created,heartbeat,deadline) VALUES('job','s','request',?,?,'starting',?,?,?)")
  .run(root,'printf start > marker; sleep 1; printf orphan >> marker',now,now,now+5000);
 const worker=spawn(process.execPath,['packages/builtin-tools/src/job-worker.ts',path,'job'],{stdio:'ignore'});
 try{
  await until(()=>existsSync(marker),4000);
  const exited=once(worker,'exit');
  worker.kill('SIGKILL');await exited;
  await pause(1300);
  assert.equal(readFileSync(marker,'utf8'),'start');
  store.recover(Date.now()+11000);
  assert.equal(store.get('job')?.error,'SUPERVISOR_LOST');
 }finally{
  if(worker.exitCode===null&&worker.signalCode===null)worker.kill('SIGKILL');
  store.close();rmSync(dir,{recursive:true,force:true});
 }
});

test('a different system boot invalidates even fresh heartbeats without replay',{skip:process.platform!=='darwin'},()=>{
 const {dir,root,path}=setup();
 let store=new JobStore(path);
 try{
  assert.ok(store.boot);
  const now=Date.now();
  store.db.prepare("INSERT INTO shell_jobs(id,session,request,root,command,status,created,heartbeat,deadline,boot,pid) VALUES('j','s','req',?,'never','running',?,?,?,?,?)")
   .run(root,now,now,now+5000,'previous-boot',process.pid);
  store.close();store=new JobStore(path);
  assert.equal(store.get('j')?.status,'needs_reconciliation');
  assert.equal(store.get('j')?.error,'SYSTEM_RESTARTED');
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('a crashed sandbox guard cannot leave children holding output streams open',{skip:process.platform!=='darwin',timeout:10000},async()=>{
 const {dir,root,path}=setup(),jobs=new Jobs(path);
 try{
  const job=jobs.start('s',root,'printf start > marker; sleep 1; printf orphan >> marker',new AbortController().signal,()=>{});
  await until(()=>existsSync(join(root,'marker')),4000);
  const guard=jobs.store.get(job.id)!.pid;
  assert.ok(guard&&guard>1);
  process.kill(guard,'SIGKILL');
  await job.done;
  assert.equal(jobs.view(job).error,'GUARD_LOST');
  assert.equal(job.status,'needs_reconciliation');
  await pause(1200);
  assert.equal(readFileSync(join(root,'marker'),'utf8'),'start');
 }finally{jobs.close();rmSync(dir,{recursive:true,force:true});}
});
