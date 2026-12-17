import {randomUUID,createHash} from 'node:crypto';
import type {Store} from './store.ts';
export type ApprovalState='pending'|'approved'|'rejected'|'expired'|'revoked'|'consumed';
export class Approvals {
 store:Store;
 constructor(store:Store){this.store=store;store.db.exec(`CREATE TABLE IF NOT EXISTS tool_approvals(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,connector TEXT NOT NULL,call_id TEXT NOT NULL,tool TEXT NOT NULL,args TEXT NOT NULL,digest TEXT NOT NULL,owner TEXT,state TEXT NOT NULL,expires INTEGER NOT NULL)`);}
 get(id:string):any{return this.store.db.prepare('SELECT * FROM tool_approvals WHERE id=?').get(id);}
 private state(row:any,state:ApprovalState){this.store.db.prepare('UPDATE tool_approvals SET state=? WHERE id=?').run(state,row.id);this.store.append(row.run_id,{type:'tool.approval.resolved',approvalId:row.id,state});return {...row,state};}
 request(runId:string,connector:string,callId:string,tool:string,args:unknown,ttl=300000){return this.store.transaction(()=>{
  this.store.assertRuntime();if(this.store.status(runId)!=='running')throw Error('APPROVAL_INACTIVE');
  const body=JSON.stringify(args);if(body.length>12000)throw Error('APPROVAL_ARGUMENT_LIMIT');
  const id=randomUUID(),expires=Date.now()+ttl,digest=createHash('sha256').update(body).digest('hex');
  this.store.db.prepare('INSERT INTO tool_approvals VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,runId,connector,callId,tool,body,digest,this.store.runtimeOwner??null,'pending',expires);
  this.store.append(runId,{type:'tool.approval.requested',approvalId:id,connector,callId,name:tool,arguments:body,expiresAt:expires});return id;
 });}
 reuse(id:string,runId:string,connector:string,callId:string,tool:string,args:unknown){
  const row=this.get(id);if(!row||row.run_id!==runId||row.connector!==connector||row.call_id!==callId||row.tool!==tool||row.args!==JSON.stringify(args))throw Error('APPROVAL_INACTIVE');return id;
 }
 private refresh(row:any){
  if(['pending','approved'].includes(row.state)){
   if(!['running','waiting_approval'].includes(this.store.status(row.run_id)??''))return this.state(row,'revoked');
   if(Date.now()>=row.expires)return this.state(row,'expired');
  }return row;
 }
 resolve(session:string,id:string,decision:'approved'|'rejected'){const result=this.store.transaction(()=>{
  const row=this.get(id);if(!row||!this.store.db.prepare('SELECT 1 FROM runs WHERE id=? AND session_id=?').get(row.run_id,session))throw Error('APPROVAL_NOT_FOUND');
  const current=this.refresh(row);if(current.state===decision)return {state:current.state};
  if(current.state!=='pending')return {state:current.state,conflict:true};
  return {state:this.state(current,decision).state};
 });if(result.conflict)throw Error('APPROVAL_CONFLICT');return {state:result.state};}
 poll(id:string){return this.store.transaction(()=>{const r=this.get(id);if(!r)throw Error('APPROVAL_NOT_FOUND');return this.refresh(r).state as ApprovalState;});}
 consume(id:string){return this.store.transaction(()=>{
  this.store.assertRuntime();const row=this.get(id);if(!row||row.owner!==(this.store.runtimeOwner??null))throw Error('APPROVAL_INACTIVE');
  if(this.refresh(row).state!=='approved')throw Error('APPROVAL_INACTIVE');this.state(row,'consumed');this.store.operations.begin(id,row.run_id,row.call_id);
 });}
 /** Caller owns the surrounding transaction. Already dispatched operations cannot be undone. */
 revoke(runId:string){for(const row of this.store.db.prepare("SELECT * FROM tool_approvals WHERE run_id=? AND state IN ('pending','approved')").all(runId))this.state(row,'revoked');}
}
