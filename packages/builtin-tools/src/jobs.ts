import {supervisorEnv} from './windows-sandbox.ts';
import {mkdtempSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {JobStore,activeJobs,type JobRecord} from './job-store.ts';
import {sandboxCommand,sandboxProfile} from './sandbox.ts';
export class Jobs{
 store:JobStore;path:string;closed=false;monitors=new Set<ReturnType<typeof setInterval>>();
 constructor(path?:string){this.path=resolve(path??join(mkdtempSync(join(tmpdir(),'buddy-jobs-')),'jobs.sqlite'));this.store=new JobStore(this.path);this.path=realpathSync(this.path);this.store.recover();}
 stopGoal(goalId:string){this.store.db.prepare("UPDATE shell_jobs SET cancel=1 WHERE status IN ('starting','running','stopping') AND EXISTS(SELECT 1 FROM runs WHERE runs.goal_id=? AND substr(shell_jobs.request,1,length(runs.id)+1)=runs.id||':')").run(goalId);}
 stopSession(session:string){this.store.db.prepare("UPDATE shell_jobs SET cancel=1 WHERE session=? AND status IN ('starting','running','stopping')").run(session);}
 get items(){return new Map(this.store.list().map(j=>[j.id,this.handle(j.id)]));}
 start(session:string,root:string,command:string,signal:AbortSignal,changed:()=>void,request=randomUUID()){
  signal.throwIfAborted();root=realpathSync(root);const privatePath=relative(root,this.path);if(privatePath!=='..'&&!privatePath.startsWith('..'+sep)&&!isAbsolute(privatePath))throw Error('JOB_STORE_IN_WORKSPACE');sandboxCommand(root,command);this.store.recover();
  let id:string,newJob=false;
  this.store.db.exec('BEGIN IMMEDIATE');
  try{
   const existing=this.store.db.prepare('SELECT * FROM shell_jobs WHERE request=?').get(request) as JobRecord|undefined;
   if(existing){if(existing.session!==session||existing.root!==root||existing.command!==command)throw Error('JOB_REQUEST_CONFLICT');id=existing.id;}
   else{
    if(Number(this.store.db.prepare("SELECT count(*) AS n FROM shell_jobs WHERE status IN ('starting','running','stopping')").get()!.n)>=8)throw Error('JOB_LIMIT');
    id=randomUUID();const now=Date.now();this.store.db.prepare('INSERT INTO shell_jobs(id,session,request,root,command,status,created,heartbeat,deadline,boot) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,session,request,root,command,'starting',now,now,now+120000,this.store.boot);newJob=true;
   }
   this.store.db.exec('COMMIT');
  }catch(e){this.store.db.exec('ROLLBACK');throw e;}
  if(newJob){const child=spawn(process.execPath,[fileURLToPath(new URL('./job-worker.ts',import.meta.url)),this.path,id],{detached:true,stdio:'ignore',windowsHide:true,env:supervisorEnv()});child.on('error',()=>{if(!this.closed)this.store.db.prepare("UPDATE shell_jobs SET status='failed',error='SUPERVISOR_START_FAILED' WHERE id=? AND owner IS NULL").run(id);});child.unref();}
  const handle=this.handle(id);const abort=()=>handle.stop();signal.addEventListener('abort',abort,{once:true});
  this.wait(id).then(()=>{signal.removeEventListener('abort',abort);if(!this.closed)changed();}).catch(()=>{});return handle;
 }
 handle(id:string){const self=this;return {id,get session(){return self.store.get(id)!.session;},get status(){return self.store.get(id)!.status;},get output(){return self.store.get(id)!.output;},get exitCode(){return self.store.get(id)!.exitCode;},stop:()=>{self.store.db.prepare("UPDATE shell_jobs SET cancel=1 WHERE id=? AND status IN ('starting','running','stopping')").run(id);},get done(){return self.wait(id);}};}
 get(session:string,id:string){this.store.recover();const j=this.store.get(id);if(!j||j.session!==session)throw Error('JOB_NOT_FOUND');return this.handle(id);}
 view(j:{id:string}){
  this.store.recover();
  const r=this.store.get(j.id)!;
  let output=r.output;
  while(JSON.stringify(output).length>22000)output=output.slice(Math.floor(output.length/2));
  // Only advertise paging when bytes are missing. 短输出无需重复查询后台任务。
  const partial=Buffer.byteLength(output)<r.bytes || r.bytes>=1024*1024;
  const outputPolicy=partial?'Tail only. Use job_output with after=0 for stored output (1 MiB cap).':undefined;
  const hint=!partial && r.status==='completed' && r.exitCode===0
   ? '命令已结束。已核实的结果无需重复执行或改写。'
   : undefined;
  return {id:r.id,status:r.status,exitCode:r.exitCode,artifacts:r.artifacts ? JSON.parse(r.artifacts) as string[] : undefined,output,error:r.error,sandbox:sandboxProfile,outputPolicy,outputBytes:r.bytes,hint};
 }
 list(session:string){this.store.recover();return this.store.list(session).map(({id,status,exitCode,error,bytes})=>({id,status,exitCode,error,outputBytes:bytes}));}
 output(session:string,id:string,after=0){this.get(session,id);const chunks=this.store.db.prepare('SELECT seq,stream,text FROM shell_output WHERE job=? AND seq>? ORDER BY seq LIMIT 2').all(id,after);const r=this.store.get(id)!;return {id,status:r.status,exitCode:r.exitCode,artifacts:r.artifacts ? JSON.parse(r.artifacts) as string[] : undefined,error:r.error,chunks,nextAfter:chunks.length?Number(chunks.at(-1)!.seq):after,outputBytes:r.bytes};}
 wait(id:string):Promise<void>{if(!activeJobs.includes(this.store.get(id)!.status))return Promise.resolve();return new Promise(resolve=>{const t=setInterval(()=>{if(this.closed){clearInterval(t);this.monitors.delete(t);resolve();return;}this.store.recover();if(!activeJobs.includes(this.store.get(id)!.status)){clearInterval(t);this.monitors.delete(t);resolve();}},50);this.monitors.add(t);});}
 close(){this.closed=true;/* Monitors settle on their next tick; supervisors intentionally survive Runtime shutdown. */this.store.close();}
}
