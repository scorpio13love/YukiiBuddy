import {initReceipts} from './send-receipts.ts';
import {randomUUID} from 'node:crypto';
import type {Store} from './store.ts';

type Outcome='pending'|'running'|'returned'|'unknown'|'succeeded'|'failed';
export class Operations {
 store:Store;
 constructor(store:Store){
  this.store=store;
  initReceipts(store.db);
  store.db.exec(`CREATE TABLE IF NOT EXISTS operation_receipts(
   approval TEXT PRIMARY KEY,run TEXT NOT NULL,call TEXT NOT NULL,state TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS receipt_state ON operation_receipts(state,run,call);`);
 }
 // Same transaction as consuming a one-use grant, before dispatch.
 begin(id:string,run:string,call:string){
  this.store.db.prepare("INSERT INTO operation_receipts VALUES(?,?,?,'pending')").run(id,run,call);
 }
 automatic(run:string,call:string,shell:boolean){
  this.store.transaction(()=>{
   this.store.assertRuntime();
   this.begin((shell?'shell:':'tool:')+randomUUID(),run,call);
  });
 }
 private record(row:any,state:Outcome,jobId?:string){
  if(row.state===state)return;
  this.store.db.prepare('UPDATE operation_receipts SET state=? WHERE approval=?').run(state,row.approval);
  this.store.append(row.run,{type:'operation.status',approvalId:row.approval,state,jobId});
 }
 result(run:string,call:string,isError:boolean){
  const row=this.store.db.prepare(`SELECT o.*,a.connector,a.tool FROM operation_receipts o
    LEFT JOIN tool_approvals a ON a.id=o.approval WHERE o.run=? AND o.call=? AND o.state='pending'`).get(run,call);
  if(!row)return;
  if(String(row.approval).startsWith('shell:')||row.connector==='builtin'&&row.tool==='bash')this.job(row);
  else this.record(row,isError?'unknown':'returned');
 }
 private job(row:any){
  const db=this.store.db;
  const job=db.prepare("SELECT 1 FROM sqlite_master WHERE name='shell_jobs'").get()&&db.prepare(`
    SELECT j.id,j.status,j.exitCode FROM shell_jobs j JOIN runs r ON j.session=r.session_id
    WHERE r.id=? AND j.request=?`).get(row.run,row.run+':'+row.call);
  if(!job||job.status==='needs_reconciliation')return this.record(row,'unknown');
  const active=['starting','running','stopping'].includes(String(job.status));
  this.record(row,active?'running':job.status==='completed'&&job.exitCode===0?'succeeded':'failed',String(job.id));
 }
 // Reconcile from durable evidence only. Never infer no side effects from a missing receipt.
 refresh(){
  const confirmed=this.store.db.prepare(`SELECT o.* FROM operation_receipts o
   JOIN send_receipts s ON s.run=o.run AND s.call=o.call JOIN runs r ON r.id=o.run
   WHERE s.accepted=1 AND (o.state='unknown' OR (o.state='pending' AND r.status NOT IN ('running','cancelling')))`).all();
  for(const row of confirmed)this.record(row,'returned');
  const rows=this.store.db.prepare(`SELECT o.*,a.connector,a.tool FROM operation_receipts o
    LEFT JOIN tool_approvals a ON a.id=o.approval JOIN runs r ON r.id=o.run
    WHERE o.state='running' OR (o.state='pending' AND r.status NOT IN ('running','cancelling'))`).all();
  for(const row of rows){
   if(String(row.approval).startsWith('shell:')||row.connector==='builtin'&&row.tool==='bash')this.job(row);
   else this.record(row,'unknown');
  }
 }
}
