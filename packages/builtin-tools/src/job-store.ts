import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

function bootFingerprint(){
 if(!['darwin','linux'].includes(process.platform))return null;
 try{
  const boot=process.platform==='linux'?readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim():execFileSync('/usr/sbin/sysctl',['-n','kern.bootsessionuuid'],{encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore']}).trim();
  return /^[a-f0-9-]{36}$/i.test(boot)?createHash('sha256').update(boot).digest('hex'):null;
 }catch{return null;}
}
const boot=bootFingerprint();
export type JobRecord={artifacts?:string|null;id:string;session:string;request:string;root:string;command:string;status:string;output:string;exitCode:number|null;created:number;heartbeat:number;deadline:number;cancel:number;owner:string|null;pid:number|null;bytes:number;error:string|null};
export const activeJobs=['starting','running','stopping'];
export class JobStore{
 db:DatabaseSync;
 constructor(path:string){mkdirSync(dirname(path),{recursive:true});this.db=new DatabaseSync(path);this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS shell_jobs(id TEXT PRIMARY KEY, session TEXT NOT NULL, request TEXT UNIQUE NOT NULL, root TEXT NOT NULL, command TEXT NOT NULL,status TEXT NOT NULL,output TEXT NOT NULL DEFAULT '',exitCode INTEGER,created INTEGER NOT NULL,heartbeat INTEGER NOT NULL,deadline INTEGER NOT NULL,cancel INTEGER NOT NULL DEFAULT 0,owner TEXT,pid INTEGER,bytes INTEGER NOT NULL DEFAULT 0,error TEXT,boot TEXT);
 CREATE TABLE IF NOT EXISTS shell_output(job TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT, stream TEXT NOT NULL, text TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS shell_session ON shell_jobs(session,created);`);
  for(const column of ['boot','artifacts']) if(!this.db.prepare('PRAGMA table_info(shell_jobs)').all().some(c=>c.name===column)){
   this.db.exec('BEGIN IMMEDIATE');
   try{
    for(const column of ['boot','artifacts']) if(!this.db.prepare('PRAGMA table_info(shell_jobs)').all().some(c=>c.name===column))
     this.db.exec('ALTER TABLE shell_jobs ADD COLUMN '+column+' TEXT');
    this.db.exec('COMMIT');
   }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  if(boot)this.db.prepare("UPDATE shell_jobs SET status='needs_reconciliation',error='SYSTEM_RESTARTED' WHERE status IN ('starting','running','stopping') AND boot<>?").run(boot);
 }
 get boot(){return boot;}
 get(id:string){return this.db.prepare('SELECT * FROM shell_jobs WHERE id=?').get(id) as JobRecord|undefined;}
 list(session?:string){return (session?this.db.prepare("SELECT * FROM shell_jobs WHERE session=? ORDER BY CASE WHEN status IN ('starting','running','stopping') THEN 0 ELSE 1 END,created DESC LIMIT 100").all(session):this.db.prepare("SELECT * FROM shell_jobs ORDER BY CASE WHEN status IN ('starting','running','stopping') THEN 0 ELSE 1 END,created DESC LIMIT 100").all()) as JobRecord[];}
 recover(now=Date.now()){
  // No PID-only kills: stale PIDs can belong to unrelated processes. Never replay uncertain jobs.
  this.db.prepare("UPDATE shell_jobs SET status='needs_reconciliation',error='SUPERVISOR_LOST' WHERE status IN ('starting','running','stopping') AND heartbeat<?").run(now-10000);
 }
 close(){this.db.close();}
}
