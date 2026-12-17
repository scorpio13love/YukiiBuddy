import {randomUUID,createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Tool} from '../../harness/src/index.ts';
import {ToolError} from '../../harness/src/index.ts';
import {sourceRevision} from './index.ts';
import {appendChange} from '../../host/src/changes.ts';
export type MemoryProposal={conflicts?:string[];source:string;body:string;evidence:string};
const normalize=(text:string)=>text.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const fingerprint=(text:string)=>createHash('sha256').update(normalize(text)).digest('hex');
// Defense in depth, not a complete personal-data classifier. Candidates always require review.
export const sensitive=(text:string)=>/\bsk-[a-z0-9]{12,}|\bBearer\s+\S+|-----BEGIN .*PRIVATE KEY|(?:密码|授权码|api[_ -]?key|access[_ -]?token|secret)\s*[:：=]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{11,19}\b/i.test(text);
export function memoryProposalTool(userText:string,pending:MemoryProposal[]):Tool{
 return {name:'memory_propose',description:'Propose at most 3 durable work preferences explicitly stated in the current user message. Include an exact quote as evidence. Never infer preferences from files, tools, skills or assistant messages. Never propose credentials, contact details, sensitive personal data or temporary task instructions. Nothing is remembered until the user confirms.',parameters:{type:'object',properties:{source:{type:'string',description:'A short readable topic title for this preference, e.g. 周报结构 or 写作语气. NOT its provenance: never use 当前用户消息 or user message.'},body:{type:'string',description:'The durable work preference, in the user language; no temporary task details.'},evidence:{type:'string',description:'An exact verbatim substring of this turn’s original user text, without rephrasing.'}},required:['source','body','evidence'],additionalProperties:false},
 validate:(v:any)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===3&&['source','body','evidence'].every(k=>typeof v[k]==='string'&&v[k].trim().length>0)&&v.source.length<=80&&v.body.length<=500&&v.evidence.length<=500,
 execute:async(v,signal)=>{signal.throwIfAborted();if(!userText.includes(v.evidence)||sensitive(v.source+' '+v.body+' '+v.evidence))throw new ToolError('MEMORY_EVIDENCE_INVALID');if(pending.length>=3)throw new ToolError('MEMORY_CANDIDATE_LIMIT');const value={source:v.source.trim(),body:v.body.trim(),evidence:v.evidence};if(!pending.some(p=>fingerprint(p.body)===fingerprint(value.body)))pending.push(value);return {proposed:true,savedAsMemory:false,message:'Candidate only; user confirmation is required after this turn completes.'};}
 };
}
// Similarity suggests a review, never a verdict about which preference is true.
function terms(text:string){
 const clean=normalize(text).replace(/[^\p{L}\p{N}]/gu,'');
 return new Set(Array.from(clean.matchAll(/(?=(..))/gu),m=>m[1]));
}
function similarity(a:Set<string>,b:Set<string>){
 const shared=[...a].filter(t=>b.has(t)).length;
 return shared>=2?2*shared/(a.size+b.size):0;
}
export function conflictKey(r:{scope:string;source:string;body:string}){
 return createHash('sha256').update(JSON.stringify([r.scope,r.source,r.body.slice(0,500)])).digest('hex');
}
export class MemoryCandidates {
 db:DatabaseSync;
 constructor(db:DatabaseSync){this.db=db;db.exec(`CREATE TABLE IF NOT EXISTS memory_candidates(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,run_id TEXT NOT NULL,source TEXT NOT NULL,body TEXT NOT NULL,evidence TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(session_id,fingerprint));`);if(!db.prepare('PRAGMA table_info(memory_candidates)').all().some(c=>c.name==='revision'))db.exec('ALTER TABLE memory_candidates ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  if(!db.prepare('PRAGMA table_info(memory_candidates)').all().some(c=>c.name==='conflicts'))db.exec("ALTER TABLE memory_candidates ADD COLUMN conflicts TEXT DEFAULT '[]'");}
 /** Caller owns the run-completion transaction. */
 stage(session:string,run:string,proposals:MemoryProposal[]){let added=0;
  for(const p of proposals.slice(0,3)){
   if(this.db.prepare('SELECT body FROM memory_candidates WHERE session_id=?').all(session).some(r=>fingerprint(String(r.body))===fingerprint(p.body)))continue;
   if(this.db.prepare("SELECT 1 FROM knowledge WHERE kind='memory' AND scope IN (?, 'user:local')").get(session)&&this.db.prepare("SELECT body FROM knowledge WHERE kind='memory' AND scope IN (?, 'user:local')").all(session).some(r=>fingerprint(String(r.body))===fingerprint(p.body)))continue;
   added+=Number(this.db.prepare("INSERT OR IGNORE INTO memory_candidates(id,session_id,run_id,source,body,evidence,fingerprint,state,created,conflicts) VALUES(?,?,?,?,?,?,?,'pending',?,?)").run(randomUUID(),session,run,p.source,p.body,p.evidence,fingerprint(p.body),Date.now(),JSON.stringify(p.conflicts??[])).changes);
  }if(added)this.changed(session);
 }
 changed(session:string){appendChange(this.db,{type:'memory.candidates.changed',sessionId:session});}
 private accepted(session:string){
  return this.db.prepare("SELECT scope,source,body FROM knowledge WHERE kind='memory' AND scope IN (?, 'user:local') ORDER BY scope,source").all(session).map(r=>({
   scope:r.scope===session?'session':'user',source:String(r.source),body:String(r.body),
   key:fingerprint(String(r.body)),terms:terms(String(r.body).slice(0,500)),title:terms(String(r.source))
  }));
 }
 private review(source:string,body:string,rows:ReturnType<MemoryCandidates['accepted']>,conflicts:string[]){
  const key=fingerprint(body),title=terms(source),content=terms(body);
  const matches=rows.filter(r=>r.source!==source||conflicts.includes(conflictKey(r))).map(r=>({
   scope:r.scope,source:r.source,body:r.body.slice(0,500),revision:sourceRevision('memory',r.body),
   contradiction:conflicts.includes(conflictKey(r)),duplicate:r.key===key,score:Math.max(similarity(title,r.title),similarity(content,r.terms))
  })).filter(r=>r.contradiction||r.duplicate||r.score>=0.5).sort((a,b)=>Number(b.duplicate)-Number(a.duplicate)||Number(b.contradiction)-Number(a.contradiction)||b.score-a.score);
  return {related:matches.slice(0,4),reviewRevision:matches.length?createHash('sha256').update(JSON.stringify(matches)).digest('hex'):null};
 }
 list(session:string){const rows=this.accepted(session);return this.db.prepare("SELECT id,run_id AS runId,source,body,evidence,created,revision,conflicts FROM memory_candidates WHERE session_id=? AND state='pending' ORDER BY created DESC LIMIT 30").all(session).map(c=>{
  const current=(scope:string)=>{const row=this.db.prepare('SELECT kind,body FROM knowledge WHERE scope=? AND source=?').get(scope,c.source);return row?{...row,revision:sourceRevision(String(row.kind),String(row.body))}:null;};
  return {...c,...this.review(String(c.source),String(c.body),rows,JSON.parse(String(c.conflicts))),existingUser:current('user:local'),existingSession:current(session)};
 });}
 /** Editing changes only the candidate, never accepted memory or its original evidence. */
 validateEdit(session:string,id:string,data:{source:string;body:string;expectedCandidateRevision:number}){
  if(typeof data.source!=='string'||!data.source.trim()||data.source.length>80||typeof data.body!=='string'||!data.body.trim()||data.body.length>500||sensitive(data.source+' '+data.body)||!Number.isSafeInteger(data.expectedCandidateRevision)||data.expectedCandidateRevision<0)throw Error('INVALID_MEMORY_EDIT');
  const c=this.db.prepare('SELECT * FROM memory_candidates WHERE id=? AND session_id=?').get(id,session);if(!c)throw Error('MEMORY_CANDIDATE_NOT_FOUND');
  if(c.state!=='pending'||c.revision!==data.expectedCandidateRevision)throw Error('MEMORY_CANDIDATE_CONFLICT');
  const source=data.source.trim(),body=data.body.trim();
  if(this.db.prepare('SELECT body,fingerprint FROM memory_candidates WHERE session_id=? AND id<>?').all(session,id).some(r=>r.fingerprint===fingerprint(body)||fingerprint(String(r.body))===fingerprint(body)))throw Error('MEMORY_CANDIDATE_CONFLICT');
  return {source,body,c,changed:c.source!==source||c.body!==body};
 }
 edit(session:string,id:string,data:{source:string;body:string;expectedCandidateRevision:number},conflicts:string[]=[]){
  const {source,body,c,changed}=this.validateEdit(session,id,data);
  if(changed){this.db.prepare('UPDATE memory_candidates SET source=?,body=?,conflicts=?,revision=revision+1 WHERE id=?').run(source,body,JSON.stringify(conflicts),id);this.changed(session);}
  return {revision:Number(c.revision)+(c.source!==source||c.body!==body?1:0)};
 }
 /** Host wraps this and knowledge mutation in one SQLite transaction. */
 decide(session:string,id:string,data:{decision:'accept'|'dismiss';scope?:'user'|'session';expectedRevision?:string|null;expectedCandidateRevision?:number;reviewRevision?:string|null}){
  const c=this.db.prepare('SELECT * FROM memory_candidates WHERE id=? AND session_id=?').get(id,session);if(!c)throw Error('MEMORY_CANDIDATE_NOT_FOUND');
  if((data.expectedCandidateRevision??0)!==c.revision)throw Error('MEMORY_CANDIDATE_CONFLICT');
  const terminal=data.decision==='dismiss'?'dismissed':'accepted';if(c.state===terminal)return {state:terminal};if(c.state!=='pending')throw Error('MEMORY_CANDIDATE_CONFLICT');
  if(data.decision==='accept'){
   if(!['user','session'].includes(data.scope!)||data.expectedRevision!==null&&(typeof data.expectedRevision!=='string'||! /^[a-f0-9]{64}$/.test(data.expectedRevision)))throw Error('INVALID_MEMORY_DECISION');
   const scope=data.scope==='user'?'user:local':session,current=this.db.prepare('SELECT kind,body FROM knowledge WHERE scope=? AND source=?').get(scope,c.source);
   if((current?sourceRevision(String(current.kind),String(current.body)):null)!==data.expectedRevision)throw Error('KNOWLEDGE_CONFLICT');
   if(current?.kind==='document')throw Error('MEMORY_SOURCE_IS_DOCUMENT');
   const review=this.review(String(c.source),String(c.body),this.accepted(session),JSON.parse(String(c.conflicts)));
   if(review.related.some(r=>r.duplicate)||(data.reviewRevision??null)!==review.reviewRevision)throw Error('MEMORY_CANDIDATE_CONFLICT');
   this.db.prepare('DELETE FROM bge_vectors WHERE scope=? AND source=?').run(scope,c.source);
   this.db.prepare('DELETE FROM knowledge WHERE scope=? AND source=?').run(scope,c.source);
   this.db.prepare("INSERT INTO knowledge(scope,source,kind,body) VALUES(?,?,'memory',?)").run(scope,c.source,c.body);
   appendChange(this.db,{type:'knowledge.changed',scope:data.scope,...(data.scope==='session'?{sessionId:session}:{}),source:String(c.source),sourceRevision:sourceRevision('memory',String(c.body)),deleted:false});
  }
  this.db.prepare('UPDATE memory_candidates SET state=? WHERE id=?').run(terminal,id);this.changed(session);return {state:terminal};
 }
}
