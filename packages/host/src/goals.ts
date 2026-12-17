import type {Manifest} from '../../capabilities/src/loader.ts';
export type GoalContext={planId?:string;references:{id:string;version:string;title:string}[];materials:{scope:string;source:string;revision:string;kind:string;body:string}[];layout:any[];packages:{id:string;version:string}[];manifests:Manifest[]};
import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {appendChange} from './changes.ts';
export type Goal={context?:GoalContext;id:string;sessionId:string;revision:number;epoch:number;text:string;status:'active'|'paused'|'blocked'|'complete'|'cleared';reason:string;maxTurns:number;turns:number;tokens:number;deadline:number;owner:string|null;updatedAt:number};
export type GoalDecision={status:'continue'|'complete'|'blocked';summary:string};
export type GoalCommand={action:'create'|'edit'|'pause'|'resume'|'clear';expectedRevision:number;text?:string;maxTurns?:number;minutes?:number};
/** Methods run inside Store's transaction; this module owns state, not model execution. */
export class Goals {
 db:DatabaseSync;
 constructor(db:DatabaseSync){this.db=db;db.exec('CREATE TABLE IF NOT EXISTS goals(session_id TEXT PRIMARY KEY, body TEXT NOT NULL)');}
 get(sid:string):Goal|null{const r=this.db.prepare('SELECT body FROM goals WHERE session_id=?').get(sid);if(!r)return null;const {maxTokens,...goal}=JSON.parse(String(r.body));return goal;}
 all():Goal[]{return this.db.prepare('SELECT session_id FROM goals ORDER BY rowid').all().map(r=>this.get(String(r.session_id))!);}
 save(g:Goal){g.revision++;g.updatedAt=Date.now();this.db.prepare('INSERT INTO goals VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET body=excluded.body').run(g.sessionId,JSON.stringify(g));appendChange(this.db,{type:'session.goal.changed',sessionId:g.sessionId,revision:g.revision,goal:this.public(g)});return g;}
 public(g:Goal|null){if(!g)return null;const {owner,context,...value}=g;return {...value,...(context?{references:context.references,materials:context.materials.map(({body,...m})=>({...m,chars:body.length})),layout:context.layout}:{})};}
 stop(sid:string,reason:string,status:Goal['status']='paused') {const g=this.get(sid);if(g?.status==='active'){g.status=status;g.reason=reason;g.owner=null;g.epoch++;this.save(g);}return g;}
 command(sid:string,c:GoalCommand,owner:string|null,mode:string,context?:GoalContext){
  let g=this.get(sid);if(c.expectedRevision!==(g?.revision??0))throw Error('GOAL_CONFLICT');
  if(!['create','edit','pause','resume','clear'].includes(c.action))throw Error('INVALID_GOAL');
  if(c.action==='create'||c.action==='edit'){
   if(typeof c.text!=='string'||!c.text.trim()||c.text.length>4000||c.action==='edit'&&!g)throw Error('INVALID_GOAL');
   if(this.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND goal_id IS NOT NULL AND status IN ('running','cancelling')").get(sid))throw Error('GOAL_BUSY');
   g={context:context??(c.action==='edit'&&g?.context?{...g.context,planId:undefined}:undefined),id:randomUUID(),sessionId:sid,revision:g?.revision??0,epoch:(g?.epoch??0)+1,text:c.text.trim(),status:'paused',reason:'created',maxTurns:3,turns:0,tokens:0,deadline:0,owner:null,updatedAt:Date.now()};
  }
  if(!g)throw Error('GOAL_NOT_FOUND');
  if(c.action==='pause'&&g&&['complete','cleared'].includes(g.status))throw Error('GOAL_TERMINAL');
  if(c.action==='pause'||c.action==='clear'){g.status=c.action==='clear'?'cleared':'paused';g.reason=c.action==='clear'?'cleared':'user_paused';g.owner=null;g.epoch++;return this.save(g);}
  if(c.action==='resume'&&['complete','cleared'].includes(g.status))throw Error('GOAL_TERMINAL');
  if(c.action==='resume'&&(g.status==='active'||this.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND goal_id IS NOT NULL AND status IN ('running','cancelling')").get(sid)))throw Error('GOAL_BUSY');
  const turns=c.maxTurns??g.maxTurns,minutes=c.minutes??10;
  if(!Number.isSafeInteger(turns)||turns<1||turns>20||!Number.isSafeInteger(minutes)||minutes<1||minutes>60)throw Error('INVALID_GOAL_BUDGET');
  if(turns<=g.turns)throw Error('GOAL_BUDGET_EXHAUSTED');
  g.maxTurns=turns;g.deadline=Date.now()+minutes*60000;g.epoch++;g.owner=mode==='default'?owner:null;
  g.status=g.owner?'active':'paused';g.reason=mode!=='default'?'mode_requires_default':!owner?'runtime_unavailable':'';
  return this.save(g);
 }
 finish(run:{goal_id?:string;goal_epoch?:number;session_id:string},outcome:string,tokens:number,decision?:GoalDecision){
  if(!run.goal_id)return;const g=this.get(run.session_id);if(!g||g.id!==run.goal_id)return;
  g.tokens+=tokens;
  if(g.epoch===run.goal_epoch&&g.status==='active'){
   if(outcome!=='completed'){g.status='blocked';g.reason=outcome;g.owner=null;}
   else if(!decision){g.status='blocked';g.reason='missing_progress_report';g.owner=null;}
   else if(decision.status==='complete'||decision.status==='blocked'){g.status=decision.status;g.reason=decision.summary;g.owner=null;}
   else {g.reason=decision.summary;if(g.turns>=g.maxTurns||Date.now()>=g.deadline){g.status='blocked';g.reason='budget_exhausted';g.owner=null;}}
  }
  this.save(g);
 }
}
