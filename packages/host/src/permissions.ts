import {ApprovalPending,ToolError} from '../../harness/src/index.ts';
import type {Store} from './store.ts';

export const levels=['always','auto','allow'] as const;
export type Permission=typeof levels[number];

export function authorize(store:Store,run:string,call:{callId:string;approvalId?:string},
 connector:string,tool:string,args:unknown,risky:boolean){
 const row=store.db.prepare(`SELECT r.permission AS initial,s.permission AS current,r.status
  FROM runs r JOIN sessions s ON s.id=r.session_id WHERE r.id=?`).get(run);
 if(row?.status!=='running')throw new ToolError('TURN_INACTIVE');
 const level=levels[Math.min(levels.indexOf(row.initial as Permission),levels.indexOf(row.current as Permission))];
 const a=store.approvals;
 if(!call.approvalId&&(level==='allow'||level==='auto'&&!risky)){
  if(risky||connector!=='builtin')store.operations.automatic(run,call.callId,connector==='builtin'&&tool==='bash');
  return;
 }
 const id=call.approvalId?a.reuse(call.approvalId,run,connector,call.callId,tool,args)
  :a.request(run,connector,call.callId,tool,args);
 const state=a.poll(id);
 if(state==='pending')throw new ApprovalPending(id);
 if(state!=='approved')throw new ToolError((connector.startsWith('outbound:')?'SEND':connector==='builtin'?'BUILTIN':connector.startsWith('package:')?'SCRIPT':'MCP')+'_APPROVAL_'+state.toUpperCase());
 a.consume(id);
}
