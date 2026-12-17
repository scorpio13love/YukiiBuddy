import {trackArtifacts} from './artifacts.ts';
import {supervisorEnv} from './windows-sandbox.ts';
import {JobStore} from './job-store.ts';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {initChanges,appendChange} from '../../host/src/changes.ts';
const [path,id]=process.argv.slice(2),store=new JobStore(path),owner=randomUUID();initChanges(store.db);
const claimed=store.db.prepare("UPDATE shell_jobs SET owner=?,heartbeat=? WHERE id=? AND owner IS NULL AND status='starting'").run(owner,Date.now(),id);
if(!claimed.changes){store.close();process.exit(0);}
const job=store.get(id)!;
let child:ReturnType<typeof spawn>|undefined,stopping=false,closed=false,timer:ReturnType<typeof setInterval>|undefined,force:ReturnType<typeof setTimeout>|undefined;
function kill(signal:NodeJS.Signals){
 if(process.platform==='win32'){
  // Disconnect asks the guard to remove its container, never signal a Windows PID group.
  if(child?.connected)child.disconnect();
  return;
 }
 try{if(child?.pid)process.kill(-child.pid,signal);}catch{}
}
function stop(reason:string){if(stopping||closed)return;stopping=true;store.db.prepare("UPDATE shell_jobs SET status='stopping',error=? WHERE id=? AND owner=? AND status IN ('starting','running','stopping')").run(reason,id,owner);kill('SIGTERM');force=setTimeout(()=>kill('SIGKILL'),250);}
let collect: ReturnType<typeof trackArtifacts> | undefined;
function finish(code:number|null,error?:string){
 if(closed)return;closed=true;clearInterval(timer);
 if(error&&child?.exitCode===null&&child.signalCode===null)kill('SIGKILL');
 clearTimeout(force);
 store.db.prepare("UPDATE shell_jobs SET artifacts=?,status=?,exitCode=?,heartbeat=?,error=COALESCE(?,error) WHERE id=? AND owner=? AND status IN ('starting','running','stopping')").run(!error && !stopping && code===0 ? collect?.() ?? null : null,error==='GUARD_LOST'?'needs_reconciliation':error?'failed':stopping?'stopped':'completed',code,Date.now(),error??null,id,owner);
 appendChange(store.db,{type:'workspace.changed',sessionId:job.session});store.close();
}
try{
 if(job.cancel||Date.now()>=job.deadline){stopping=true;finish(null);}
 else{
 const root=realpathSync(job.root);if(root!==job.root)throw Error('WORKSPACE_CHANGED');
 const ready=store.db.prepare("UPDATE shell_jobs SET status='running',heartbeat=? WHERE id=? AND owner=? AND status='starting' AND cancel=0").run(Date.now(),id,owner);
 if(!ready.changes){stopping=true;finish(null);process.exit(0);}
 collect=trackArtifacts(root);
 child=spawn(process.execPath,[fileURLToPath(new URL('./job-guard.ts',import.meta.url))],{
  detached:true,windowsHide:true,env:supervisorEnv(),stdio:['ignore','pipe','pipe','ipc']
 });
 let result:{code:number|null;error?:'SANDBOX_UNAVAILABLE'|'TIMEOUT'}|undefined;
 // A dead guard can leave the sandbox holding the output pipes open, delaying close.
 child.once('exit',()=>{clearTimeout(force);if(!result)kill('SIGKILL');});
 child.once('message',(message:{code:number|null})=>{result=message;});
 store.db.prepare("UPDATE shell_jobs SET pid=? WHERE id=? AND owner=?").run(child.pid??null,id,owner);
 child.send({root,command:job.command,deadline:job.deadline});
 const output=(stream:string,b:Buffer)=>{
  if(closed)return;const current=store.get(id)!;const remaining=Math.max(0,1024*1024-current.bytes);const text=b.subarray(0,remaining).toString('utf8');
  if(text){for(let offset=0;offset<text.length;offset+=2048)store.db.prepare('INSERT INTO shell_output(job,stream,text) VALUES(?,?,?)').run(id,stream,text.slice(offset,offset+2048));store.db.prepare('UPDATE shell_jobs SET output=?,bytes=bytes+? WHERE id=?').run((current.output+text).slice(-16000),Buffer.byteLength(text),id);}
  if(b.length>remaining)stop('OUTPUT_LIMIT');
 };
 child.stdout!.on('data',b=>output('stdout',b));child.stderr!.on('data',b=>output('stderr',b));
 child.on('error',()=>finish(null,'SANDBOX_START_FAILED'));child.on('close',()=>finish(result?.code??null,stopping?undefined:result?result.error:'GUARD_LOST'));
 timer=setInterval(()=>{const row=store.get(id);if(!row||row.owner!==owner||!['starting','running','stopping'].includes(row.status)){stop('OWNERSHIP_LOST');return;}store.db.prepare('UPDATE shell_jobs SET heartbeat=? WHERE id=? AND owner=?').run(Date.now(),id,owner);if(row.cancel)stop('CANCELLED');else if(Date.now()>=row.deadline)stop('TIMEOUT');},100);
 for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>stop('SUPERVISOR_STOPPED'));
 }
}catch(e){finish(null,e instanceof Error&&['SANDBOX_UNAVAILABLE','WORKSPACE_CHANGED'].includes(e.message)?e.message:'SANDBOX_START_FAILED');}
