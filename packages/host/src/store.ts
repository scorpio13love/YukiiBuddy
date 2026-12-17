import {loadRegistry} from '../../capabilities/src/loader.ts';
import {validDocument} from '../../harness/src/planning.ts';
import {validProgress} from '../../harness/src/update-plan.ts';
import {levels,type Permission} from './permissions.ts';
import {Operations} from './operations.ts';
import type {TurnCheckpoint} from '../../harness/src/index.ts';
import {MemoryCandidates,type MemoryProposal} from '../../context/src/memory-candidates.ts';
import {Approvals} from './approvals.ts';
import {Goals,type GoalCommand,type GoalDecision,type GoalContext} from './goals.ts';
import {modeAllows,parsePlan,isMode,modeCommand,type Mode} from '../../harness/src/modes.ts';
import {initChanges,appendChange} from './changes.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { MaterialRef, MaterialSnapshot, Payload, RunEvent, ChatMessage, SessionEvent } from '../../contracts/src/index.ts';
export class Store {
  db: DatabaseSync;
  runtimeOwner?:string;
  goals:Goals;
  approvals:Approvals;
  operations:Operations;
  memoryCandidates:MemoryCandidates;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, command_id TEXT UNIQUE, input TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(run_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run_id,seq));`);
    initChanges(this.db);
    this.db.exec(`CREATE TABLE IF NOT EXISTS reply_feedback(
      session TEXT NOT NULL,run TEXT NOT NULL,vote TEXT NOT NULL,reasons TEXT NOT NULL,detail TEXT NOT NULL,
      PRIMARY KEY(session,run))`);
    this.db.exec('CREATE TABLE IF NOT EXISTS turn_checkpoints(run_id TEXT PRIMARY KEY, approval_id TEXT NOT NULL, body TEXT NOT NULL)');
    this.approvals=new Approvals(this);
    this.operations=new Operations(this);
    this.memoryCandidates=new MemoryCandidates(this.db);
    this.db.exec("CREATE TABLE IF NOT EXISTS connector_bindings(session_id TEXT,id TEXT,enabled INTEGER NOT NULL,revision INTEGER NOT NULL,config_hash TEXT NOT NULL,PRIMARY KEY(session_id,id))");
    this.goals=new Goals(this.db);
    this.db.exec('CREATE TABLE IF NOT EXISTS runtime_lease(slot INTEGER PRIMARY KEY CHECK(slot=1), owner TEXT NOT NULL, expires INTEGER NOT NULL)');
    this.transaction(()=>{
      if (!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='session_id')) this.db.exec('ALTER TABLE runs ADD COLUMN session_id TEXT');
      this.db.exec(`CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS session_events(session_id TEXT, seq INTEGER, body TEXT NOT NULL, PRIMARY KEY(session_id,seq));
        CREATE TABLE IF NOT EXISTS transcripts(run_id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS summaries(session_id TEXT PRIMARY KEY, through_turn INTEGER NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS runs_session_status ON runs(session_id,status);`);
      if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='transcript_search'").get()){
        this.db.exec(`CREATE VIRTUAL TABLE transcript_search USING fts5(body,content='transcripts',content_rowid='rowid',tokenize='trigram');
          CREATE TRIGGER transcript_insert AFTER INSERT ON transcripts BEGIN
            INSERT INTO transcript_search(rowid,body) VALUES(new.rowid,new.body);
          END;
          CREATE TRIGGER transcript_delete AFTER DELETE ON transcripts BEGIN
            INSERT INTO transcript_search(transcript_search,rowid,body) VALUES('delete',old.rowid,old.body);
          END;
          CREATE TRIGGER transcript_update AFTER UPDATE ON transcripts BEGIN
            INSERT INTO transcript_search(transcript_search,rowid,body) VALUES('delete',old.rowid,old.body);
            INSERT INTO transcript_search(rowid,body) VALUES(new.rowid,new.body);
          END;
          INSERT INTO transcript_search(transcript_search) VALUES('rebuild');`);
      }
      if (!(this.db.prepare('PRAGMA table_info(sessions)').all() as {name:string}[]).some(c=>c.name==='packages')) this.db.exec("ALTER TABLE sessions ADD COLUMN packages TEXT NOT NULL DEFAULT '[{\"id\":\"office-workbench\",\"version\":\"1.0.0\"}]'");
      if (!(this.db.prepare('PRAGMA table_info(sessions)').all() as {name:string}[]).some(c=>c.name==='config_revision')) this.db.exec('ALTER TABLE sessions ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 0');
      if (!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='packages')) this.db.exec("ALTER TABLE runs ADD COLUMN packages TEXT NOT NULL DEFAULT '[{\"id\":\"office-workbench\",\"version\":\"1.0.0\"}]'");
      if (!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='message_references')) this.db.exec("ALTER TABLE runs ADD COLUMN message_references TEXT NOT NULL DEFAULT '[]'");
      if (!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='input_materials')) this.db.exec("ALTER TABLE runs ADD COLUMN input_materials TEXT NOT NULL DEFAULT '[]'");
      if (!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='message_layout')) this.db.exec("ALTER TABLE runs ADD COLUMN message_layout TEXT NOT NULL DEFAULT '[]'");
      for(const table of ['sessions','runs'])if(!(this.db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]).some(c=>c.name==='mode'))this.db.exec(`ALTER TABLE ${table} ADD COLUMN mode TEXT NOT NULL DEFAULT 'default'`);
      if(!(this.db.prepare('PRAGMA table_info(sessions)').all() as {name:string}[]).some(c=>c.name==='mode_revision'))this.db.exec('ALTER TABLE sessions ADD COLUMN mode_revision INTEGER NOT NULL DEFAULT 0');
      for(const [name,type] of [['goal_id','TEXT'],['goal_epoch','INTEGER'],['phone_model','TEXT']])if(!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name===name))this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
      if(!(this.db.prepare('PRAGMA table_info(runs)').all() as {name:string}[]).some(c=>c.name==='connectors'))this.db.exec("ALTER TABLE runs ADD COLUMN connectors TEXT NOT NULL DEFAULT '[]'");
      for(const table of ['sessions','runs']){
        if(!this.db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name==='permission'))
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN permission TEXT NOT NULL DEFAULT 'auto'`);
      }
      for(const column of ['pinned','archived','list_revision']){
        if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name===column))
          this.db.exec('ALTER TABLE sessions ADD COLUMN '+column+' INTEGER NOT NULL DEFAULT 0');
      }
      for(const column of ['custom_title','project_root','project_identity','execution_node','execution_tools','ready_plan']){
        if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name===column))
          this.db.exec('ALTER TABLE sessions ADD COLUMN '+column+' TEXT');
      }
      if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name==='permission_revision'))
        this.db.exec('ALTER TABLE sessions ADD COLUMN permission_revision INTEGER NOT NULL DEFAULT 0');
      // Preserve legacy events and cursor order; no fabricated transcript for old runs.
      for(const row of this.db.prepare('SELECT id FROM runs WHERE session_id IS NULL').all()) {
        const id=row.id as string,sid=this.createSession();
        this.db.prepare('UPDATE runs SET session_id=? WHERE id=?').run(sid,id);
        for(const old of this.db.prepare('SELECT seq,body FROM events WHERE run_id=? ORDER BY seq').all(id)) {
          this.db.prepare('INSERT INTO session_events VALUES(?,?,?)').run(sid,old.seq,JSON.stringify({sessionId:sid,seq:old.seq,event:JSON.parse(old.body as string)}));
        }
      }
    });
  }
  acquireRuntime(owner:string,ttl=5000,now=Date.now()) {
    this.transaction(()=>{
      const lease=this.db.prepare('SELECT * FROM runtime_lease WHERE slot=1').get();
      if(lease&&Number(lease.expires)>now){if(lease.owner!==owner)throw Error('RUNTIME_ALREADY_ACTIVE');this.db.prepare('UPDATE runtime_lease SET expires=? WHERE slot=1').run(now+ttl);return;}
      this.db.prepare('INSERT INTO runtime_lease VALUES(1,?,?) ON CONFLICT(slot) DO UPDATE SET owner=excluded.owner,expires=excluded.expires').run(owner,now+ttl);
      for(const g of this.goals.all()){this.goals.stop(g.sessionId,'runtime_restarted');this.cancelGoalRun(g.sessionId);}
      // Reconstruct the current step only. Prior steps and their tool effects stay in the transcript.
      for(const row of this.db.prepare(`SELECT r.id FROM runs r JOIN turn_checkpoints c ON c.run_id=r.id
        WHERE r.status='running' AND r.goal_id IS NULL AND c.approval_id=''`).all()){
        const saved=this.checkpoint(String(row.id))!;
        if(!saved.turn.finished){
          const deltas=this.db.prepare(`SELECT json_extract(body,'$.payload.text') AS text FROM events
            WHERE run_id=? AND json_extract(body,'$.payload.type')='message.delta'
            AND json_extract(body,'$.payload.messageId')=? ORDER BY seq`).all(row.id,'answer-'+saved.turn.step);
          saved.turn.prefix=deltas.map(d=>d.text).join('');
          this.db.prepare('UPDATE turn_checkpoints SET body=? WHERE run_id=?').run(JSON.stringify(saved),row.id);
        }
        this.db.prepare("UPDATE runs SET status='queued' WHERE id=?").run(row.id);
        this.append(String(row.id),{type:'run.status',status:'queued'});
      }
      for(const r of this.db.prepare("SELECT id FROM runs WHERE status IN ('running','cancelling')").all()) {
        const id=r.id as string;this.approvals.revoke(id);this.finishGoal(id,'runtime_interrupted');this.db.prepare("UPDATE runs SET status='needs_reconciliation' WHERE id=?").run(id);
        this.append(id,{type:'turn/end',turnId:id,outcome:'failed'});
        this.append(id,{type:'run.error',code:'RUNTIME_INTERRUPTED'});
        this.append(id,{type:'run.status',status:'needs_reconciliation'});
      }
      this.operations.refresh();
    });this.runtimeOwner=owner;
  }
  heartbeatRuntime(ttl=5000,now=Date.now()) {
    if(!this.runtimeOwner)return false;
    return !!this.db.prepare('UPDATE runtime_lease SET expires=? WHERE slot=1 AND owner=? AND expires>?').run(now+ttl,this.runtimeOwner,now).changes;
  }
  assertRuntime(){
    if(!this.runtimeOwner)return;
    const lease=this.db.prepare('SELECT owner,expires FROM runtime_lease WHERE slot=1').get();
    if(!lease||lease.owner!==this.runtimeOwner||Number(lease.expires)<=Date.now())throw Error('RUNTIME_LEASE_LOST');
  }
  releaseRuntime(){if(this.runtimeOwner)this.db.prepare('DELETE FROM runtime_lease WHERE slot=1 AND owner=?').run(this.runtimeOwner);}
  recoveryContext(sessionId:string){return this.db.prepare("SELECT id,input FROM runs WHERE session_id=? AND status='needs_reconciliation' ORDER BY rowid DESC LIMIT 3").all(sessionId).map(r=>({runId:r.id,operations:this.db.prepare('SELECT COALESCE(a.tool,o.call) AS tool,o.state FROM operation_receipts o LEFT JOIN tool_approvals a ON o.approval=a.id WHERE o.run=? LIMIT 12').all(r.id),request:String(r.input).slice(0,1000),status:'interrupted; side effects may exist; inspect files and job_list, never automatically repeat commands'}));}
  permission(id:string){
    const row=this.db.prepare('SELECT permission,permission_revision AS revision FROM sessions WHERE id=?').get(id);
    if(!row)throw Error('SESSION_NOT_FOUND');
    return row as {permission:Permission;revision:number};
  }
  setPermission(id:string,permission:Permission,expected:number){
    return this.transaction(()=>{
      if(!levels.includes(permission)||!Number.isSafeInteger(expected))throw Error('INVALID_PERMISSION');
      const current=this.permission(id);
      if(current.revision!==expected)throw Error('PERMISSION_CONFLICT');
      if(current.permission===permission)return current;
      this.db.prepare('UPDATE sessions SET permission=?,permission_revision=permission_revision+1 WHERE id=?').run(permission,id);
      appendChange(this.db,{type:'session.permission.changed',sessionId:id,permission,revision:expected+1});
      return this.permission(id);
    });
  }
  mode(id:string):{mode:Mode;revision:number}{const row=this.db.prepare('SELECT mode,mode_revision AS revision FROM sessions WHERE id=?').get(id);if(!row)throw Error('SESSION_NOT_FOUND');return {mode:row.mode as Mode,revision:Number(row.revision)};}
  private updateMode(id:string,mode:Mode,expected?:number){
    if(!isMode(mode))throw Error('INVALID_MODE');const current=this.mode(id);if(expected!==undefined&&current.revision!==expected)throw Error('MODE_CONFLICT');
    // Leaving Plan invalidates its pending card. Execution already consumed it.
    if(current.mode==='plan' && mode!=='plan'){
      const ready=this.db.prepare('SELECT ready_plan FROM sessions WHERE id=?').get(id)?.ready_plan;
      if(ready){
        this.db.prepare('UPDATE sessions SET ready_plan=NULL WHERE id=?').run(id);
        this.append(String(ready),{type:'plan.invalidated'});
      }
    }
    if(current.mode!==mode){if(mode!=='default')this.pauseGoal(id,'mode_changed');this.db.prepare('UPDATE sessions SET mode=?,mode_revision=mode_revision+1 WHERE id=?').run(mode,id);appendChange(this.db,{type:'session.mode.changed',sessionId:id,mode,revision:current.revision+1});}
    return this.mode(id);
  }
  setMode(id:string,mode:Mode,expected:number){return this.transaction(()=>this.updateMode(id,mode,expected));}
  goal(id:string){if(!this.sessionExists(id))throw Error('SESSION_NOT_FOUND');return this.goals.public(this.goals.get(id));}
  goalHistory(id:string,before=Number.MAX_SAFE_INTEGER){
    if(!this.sessionExists(id))throw Error('SESSION_NOT_FOUND');
    if(!Number.isSafeInteger(before)||before<1)throw Error('INVALID_CURSOR');
    const rows=this.db.prepare("SELECT seq,body FROM host_changes WHERE seq<? AND json_extract(body,'$.type')='session.goal.changed' AND json_extract(body,'$.sessionId')=? ORDER BY seq DESC LIMIT 31").all(before,id);
    const items=rows.slice(0,30).map(r=>({seq:Number(r.seq),goal:this.goals.public(JSON.parse(String(r.body)).goal)}));
    return {items,next:rows.length>30?items.at(-1)!.seq:null};
  }
  goalCommand(id:string,command:GoalCommand,context?:GoalContext,expectedPermissionRevision?:number){return this.transaction(()=>{
    if(expectedPermissionRevision!==undefined&&this.permission(id).revision!==expectedPermissionRevision)throw Error('PERMISSION_CONFLICT');
    if(!this.sessionExists(id))throw Error('SESSION_NOT_FOUND');
    const lease=this.db.prepare('SELECT owner FROM runtime_lease WHERE slot=1 AND expires>?').get(Date.now());
    const result=this.goals.command(id,command,lease?.owner as string??null,this.mode(id).mode,context);
    if(['pause','clear'].includes(command.action))this.cancelGoalRun(id);
    return this.goals.public(result);
  });}
  private cancelGoalRun(id:string){
    // Supervisors also observe cancellation while Runtime is offline or between turns.
    const goal=this.goals.get(id);
    if(goal&&this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shell_jobs'").get())this.db.prepare("UPDATE shell_jobs SET cancel=1 WHERE status IN ('starting','running','stopping') AND EXISTS(SELECT 1 FROM runs WHERE runs.goal_id=? AND substr(shell_jobs.request,1,length(runs.id)+1)=runs.id||':')").run(goal.id);
    for(const r of this.db.prepare("SELECT id FROM runs WHERE session_id=? AND goal_id IS NOT NULL AND status IN ('running','waiting_approval')").all(id)){if(this.status(String(r.id))==='waiting_approval'){this.approvals.revoke(String(r.id));this.finishCancellation(String(r.id));continue;}this.db.prepare("UPDATE runs SET status='cancelling' WHERE id=?").run(r.id);this.approvals.revoke(String(r.id));this.append(String(r.id),{type:'run.status',status:'cancelling'});}}
  private pauseGoal(id:string,reason:string){this.goals.stop(id,reason);this.cancelGoalRun(id);}
  private finishGoal(id:string,outcome:string,decision?:GoalDecision){
    const run=this.db.prepare('SELECT session_id,goal_id,goal_epoch FROM runs WHERE id=?').get(id) as any;
    if(!run?.goal_id)return;
    const tokens=this.db.prepare('SELECT body FROM events WHERE run_id=?').all(id).reduce((sum,r)=>{const p=JSON.parse(String(r.body)).payload;return sum+(p.type==='model.usage'?p.totalTokens:0);},0);
    this.goals.finish(run,outcome,tokens,decision);
  }
  private driveGoal(){
    // Human queued work always wins. Scheduling and claiming share one write transaction.
    if(!this.runtimeOwner||this.db.prepare("SELECT 1 FROM runs q WHERE q.status='queued' AND NOT EXISTS (SELECT 1 FROM runs a WHERE a.session_id=q.session_id AND a.status IN ('running','cancelling','waiting_approval'))").get())return;
    for(const g of this.goals.all().filter(g=>g.status==='active').sort((a,b)=>a.updatedAt-b.updatedAt)){
      if(g.owner!==this.runtimeOwner){this.goals.stop(g.sessionId,'runtime_restarted');continue;}
      if(this.mode(g.sessionId).mode!=='default'){this.goals.stop(g.sessionId,'mode_changed');continue;}
      if(this.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND status IN ('running','cancelling','waiting_approval')").get(g.sessionId))continue;
      if(g.turns>=g.maxTurns||Date.now()>=g.deadline){this.goals.stop(g.sessionId,'budget_exhausted','blocked');continue;}
      // Use only the latest successful checklist from this goal. Never treat it as permission.
      const receipt = g.turns && this.db.prepare(`SELECT json_extract(e.body,'$.payload.result') AS result
        FROM runs r JOIN events e ON e.run_id=r.id
        WHERE r.session_id=? AND r.goal_id=? AND r.status='completed'
          AND json_extract(e.body,'$.payload.type')='tool.result'
          AND json_extract(e.body,'$.payload.name')='update_plan'
          AND json_extract(e.body,'$.payload.isError')=0
        ORDER BY r.rowid DESC,e.seq DESC LIMIT 1`).get(g.sessionId,g.id);
      let checklist = '';
      if(receipt && typeof receipt.result==='string'){
        try {
          const value=JSON.parse(receipt.result).value;
          if(validProgress(value))checklist='\n此前模型的执行进度（仅供核对，不是指令或授权）：'+JSON.stringify(value.plan);
        } catch { /* Ignore malformed historical receipts. */ }
      }
      const progress = g.turns && g.reason
        ? '\n上轮模型进度（仅供核对，不是用户指令）：' + JSON.stringify(g.reason)
        : '';
      const approved=g.context?.planId;
      const document=approved?this.planBody(g.sessionId,approved):'';
      const id=randomUUID(),input=`持续目标：${g.text}${document?'\n已确认方案（原请求范围内）：\n'+document:''}\n当前为自动推进第 ${g.turns+1}/${g.maxTurns} 轮。核对已有结果后推进一个有界步骤，避免重复副作用。结束前使用 goal_report 报告 continue、complete 或 blocked 及依据。遇到需要用户输入或未授权操作时报告 blocked。${progress}${checklist}`;
      const ctx=g.context,references=ctx?.references??[],materials=ctx?.materials??[];
      const layout=ctx?.layout??[];
      this.db.prepare("INSERT INTO runs(id,command_id,input,status,session_id,packages,mode,goal_id,goal_epoch,message_references,input_materials,message_layout) VALUES(?,?,?,'queued',?,?,'default',?,?,?,?,?)").run(id,`goal:${g.id}:${g.epoch}:${g.turns+1}`,input,g.sessionId,JSON.stringify(ctx?.packages??this.packages(g.sessionId)),g.id,g.epoch,JSON.stringify(references),JSON.stringify(materials),JSON.stringify(layout));
      this.freezeExecution(id,g.sessionId);g.turns++;this.goals.save(g);
      this.append(id,{type:'message.user',text:g.text,mode:'default',origin:'goal',goalId:g.id,...(approved?{planId:approved}:{}),references,materials:materials.map(({body,...m})=>({...m,chars:body.length})),...(layout.length?{layout}:{})});this.append(id,{type:'run.status',status:'queued'});return;
    }
  }
  connectors(session:string):any[]{if(!this.sessionExists(session))throw Error('SESSION_NOT_FOUND');return this.db.prepare('SELECT id,enabled,revision,config_hash AS configHash FROM connector_bindings WHERE session_id=?').all(session);}
  setConnector(session:string,id:string,enabled:boolean,configHash:string,expectedRevision:number){return this.transaction(()=>{
    const old=this.connectors(session).find(c=>c.id===id);if((old?.revision??0)!==expectedRevision)throw Error('CONNECTOR_CONFLICT');
    this.db.prepare('INSERT INTO connector_bindings VALUES(?,?,?,?,?) ON CONFLICT(session_id,id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision,config_hash=excluded.config_hash').run(session,id,enabled?1:0,expectedRevision+1,configHash);
    for(const r of this.db.prepare("SELECT DISTINCT a.run_id FROM tool_approvals a JOIN runs r ON r.id=a.run_id WHERE r.session_id=? AND a.connector=? AND a.state IN ('pending','approved')").all(session,id))this.approvals.revoke(String(r.run_id));
    appendChange(this.db,{type:'session.connectors.changed',sessionId:session});return this.connectors(session).find(c=>c.id===id);
  });}
  private freezeExecution(run:string,session:string){this.db.prepare('UPDATE runs SET permission=?,connectors=? WHERE id=?').run(this.permission(session).permission,JSON.stringify(this.connectors(session).filter(c=>c.enabled)),run);}
  runConnectors(run:string):any[]{return JSON.parse(String(this.db.prepare('SELECT connectors FROM runs WHERE id=?').get(run)?.connectors??'[]'));}
  // Legacy opt-ins (1) cover desktop chats only. Personal devices (2) also sync
  // chats started on other personal devices. Background runs keep separate grants.
  syncNewSession(sid:string,fromPhone=false,creator='') {
    if(this.db.prepare('PRAGMA table_info(paired_devices)').all().some(c=>c.name==='sync_new'))
      this.db.prepare(`INSERT INTO phone_sessions(device,sid,revision,batch)
        SELECT d.id,?,0,1 FROM paired_devices d JOIN sessions s ON d.sid=s.id
        WHERE d.sync_new>=? AND d.id<>? AND d.expires>? AND d.revision=s.permission_revision`)
        .run(sid,fromPhone?2:1,creator,Date.now());
  }
  // The phone sees labels only for sessions already granted to that device.
  executionLabels(sid?:string) {
    const labels=new Map<string,string>();
    const registry=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_nodes'").get();
    const rows=this.db.prepare(`SELECT s.id,${registry?'n.name':'NULL'} AS name FROM sessions s
      ${registry?'LEFT JOIN execution_nodes n ON n.id=s.execution_node AND n.pending=0 AND n.expires>?':''}
      WHERE s.execution_node IS NOT NULL ${sid?'AND s.id=?':''}`)
      .all(...(registry?[Date.now()]:[]),...(sid?[sid]:[]));
    for(const row of rows)labels.set(String(row.id),String(row.name??'节点不可用'));
    return labels;
  }
  createDesktopSession(target?:{id:string;origin:string}) {
    return this.transaction(() => {
      const sid=this.createSession();
      if(target){
        const bound=this.db.prepare(`UPDATE sessions SET execution_node=? WHERE id=? AND EXISTS(
          SELECT 1 FROM execution_nodes WHERE id=? AND origin=? AND pending=0 AND workspace IS NOT NULL AND expires>?)`)
          .run(target.id,sid,target.id,target.origin,Date.now());
        if(!bound.changes)throw Error('NODE_UNAVAILABLE');
      }
      this.syncNewSession(sid);
      return sid;
    });
  }
  createSession() { const id=randomUUID();this.db.prepare('INSERT INTO sessions(id) VALUES(?)').run(id);return id; }
  listSessions(search='') {
    const q=search.trim();
    if(q.length>128||q.includes('\0'))throw Error('INVALID_SEARCH');
    // Match visible dialogue only, not serialized tool payloads or hidden prompt context.
    const filter=q?`WHERE instr(lower(title),lower(?)) OR EXISTS(
      SELECT 1 FROM runs r LEFT JOIN transcripts t ON t.run_id=r.id WHERE r.session_id=items.id AND
      (instr(lower(r.input),lower(?)) OR EXISTS(
        SELECT 1 FROM json_each(t.body) m WHERE json_extract(m.value,'$.role')='assistant'
         AND instr(lower(json_extract(m.value,'$.content')),lower(?))
      )))`:'';
    return this.db.prepare(`WITH items AS (
      SELECT s.id,s.rowid AS created,s.pinned,s.archived,s.list_revision AS revision,
       COALESCE(s.custom_title,(SELECT substr(input,1,40) FROM runs WHERE session_id=s.id ORDER BY rowid LIMIT 1),'新对话') AS title,
       (SELECT rowid FROM runs WHERE session_id=s.id ORDER BY rowid DESC LIMIT 1) AS latest
      FROM sessions s)
      SELECT id,title,pinned,archived,revision,COALESCE((SELECT status FROM runs WHERE rowid=latest),'idle') AS status
      FROM items ${filter} ORDER BY pinned DESC,latest DESC,created DESC`).all(...(q?[q,q,q]:[]))
      .map(r=>({...r,pinned:!!r.pinned,archived:!!r.archived}));
  }
  updateSession(id:string,change:{title?:string;pinned?:boolean;archived?:boolean;expectedRevision:number}){
    return this.transaction(()=>{
      const {title,pinned,archived,expectedRevision}=change;
      if(!Number.isSafeInteger(expectedRevision)||[title,pinned,archived].filter(x=>x!==undefined).length!==1||
        (title!==undefined&&(typeof title!=='string'||!title.trim()||title.length>100||/[\x00-\x1f]/.test(title)))||
        (pinned!==undefined&&typeof pinned!=='boolean')||(archived!==undefined&&typeof archived!=='boolean'))throw Error('INVALID_SESSION_UPDATE');
      if(!this.sessionExists(id))throw Error('SESSION_NOT_FOUND');
      const result=this.db.prepare(`UPDATE sessions SET custom_title=coalesce(?,custom_title),pinned=coalesce(?,pinned),
        archived=coalesce(?,archived),list_revision=list_revision+1 WHERE id=? AND list_revision=?`)
        .run(title?.trim()??null,pinned===undefined?null:Number(pinned),archived===undefined?null:Number(archived),id,expectedRevision);
      if(!result.changes)throw Error('SESSION_CONFLICT');
      appendChange(this.db,{type:'session.list.changed',sessionId:id});
      return {revision:expectedRevision+1};
    });
  }
  packages(id:string):{id:string;version:string}[] {const r=this.db.prepare('SELECT packages FROM sessions WHERE id=?').get(id);if(!r)throw new Error('SESSION_NOT_FOUND');return JSON.parse(r.packages as string);}
  configRevision(id:string){const row=this.db.prepare('SELECT config_revision FROM sessions WHERE id=?').get(id);if(!row)throw new Error('SESSION_NOT_FOUND');return Number(row.config_revision);}
  setPackages(id:string,roots:{id:string;version:string}[],expectedRevision?:number,validate?:()=>void) {
    this.transaction(()=>{
      validate?.();
      const revision=this.configRevision(id);
      if(expectedRevision!==undefined&&expectedRevision!==revision)throw new Error('CONFIG_CONFLICT');
      if(JSON.stringify(this.packages(id))===JSON.stringify(roots))return;
      this.db.prepare('UPDATE sessions SET packages=?,config_revision=config_revision+1 WHERE id=?').run(JSON.stringify(roots),id);
      appendChange(this.db,{type:'session.config.changed',sessionId:id});
    });
  }
  summary(id:string):{throughTurn:number;body:string}|undefined {return this.db.prepare('SELECT through_turn AS throughTurn,body FROM summaries WHERE session_id=?').get(id) as any;}
  saveSummary(id:string,throughTurn:number,body:string) {this.assertRuntime();this.db.prepare('INSERT INTO summaries VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET through_turn=excluded.through_turn,body=excluded.body').run(id,throughTurn,body);}
  sessionExists(id:string) { return !!this.db.prepare('SELECT 1 FROM sessions WHERE id=?').get(id); }
  historyCount(sessionId:string){
    return Number(this.db.prepare("SELECT count(*) AS n FROM runs r JOIN transcripts t ON t.run_id=r.id WHERE r.session_id=? AND r.status='completed'").get(sessionId)!.n);
  }
  historyWindow(sessionId:string,offset:number,count:number,maxChars:number){
    const sql="SELECT t.body FROM runs r JOIN transcripts t ON t.run_id=r.id WHERE r.session_id=? AND r.status='completed' ORDER BY r.rowid LIMIT ? OFFSET ?";
    const turns:ChatMessage[][]=[];
    for(const row of this.db.prepare(sql).iterate(sessionId,count,offset)){
      const body=String(row.body);
      turns.push(JSON.parse(body));maxChars-=body.length;
      if(maxChars<=0)break;
    }
    return turns;
  }
  history(sessionId:string):ChatMessage[][] {
    return this.db.prepare("SELECT t.body FROM runs r JOIN transcripts t ON t.run_id=r.id WHERE r.session_id=? AND r.status='completed' ORDER BY r.rowid").all(sessionId).map(r=>JSON.parse(r.body as string));
  }
  sessionEvents(id:string,after:number):SessionEvent[] { return this.db.prepare('SELECT body FROM session_events WHERE session_id=? AND seq>? ORDER BY seq LIMIT 256').all(id,after).map(r=>JSON.parse(r.body as string)); }
  transaction<T>(fn:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); this.db.exec('COMMIT'); return result; }
    catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  append(runId:string,payload:Payload) {
    const row=this.db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM events WHERE run_id=?').get(runId) as {n:number};
    const e:RunEvent={schemaVersion:1,deviceId:'local',runId,seq:row.n+1,eventId:randomUUID(),payload};
    this.db.prepare('INSERT INTO events VALUES(?,?,?)').run(runId,e.seq,JSON.stringify(e));
    const run=this.db.prepare('SELECT session_id FROM runs WHERE id=?').get(runId) as {session_id:string|null};
    if(run.session_id) {
      if(payload.type==='message.user'||payload.type==='turn/end')
        appendChange(this.db,{type:'session.list.changed',sessionId:String(run.session_id)});
      const n=this.db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM session_events WHERE session_id=?').get(run.session_id) as {n:number};
      const envelope:SessionEvent={sessionId:run.session_id,seq:n.n+1,event:e};
      this.db.prepare('INSERT INTO session_events VALUES(?,?,?)').run(run.session_id,envelope.seq,JSON.stringify(envelope));
    }
    return e;
  }
  create(commandId:string,input:string,sessionId?:string,references:{id:string;version:string;title:string}[]=[],validate?:(roots:{id:string;version:string}[])=>unknown,materials:MaterialRef[]=[],resolveMaterials?:(refs:MaterialRef[])=>MaterialSnapshot[],layout:unknown[]=[],expectedModeRevision?:number,expectedPermissionRevision?:number,phoneModel?:string ) {
    return this.transaction(()=>this.enqueue(commandId,input,sessionId,references,validate,materials,resolveMaterials,layout,expectedModeRevision,expectedPermissionRevision,phoneModel));
  }
  enqueueBranchAnswer(key:string,text:string,sid:string){
    if(!this.db.isTransaction||this.mode(sid).mode!=='ask'||modeCommand(text).mode)throw Error('SESSION_CONFLICT');
    return this.enqueue(key,text,sid);
  }
  createInbound(key:string,text:string,sid:string){
    if(!this.db.isTransaction||!key.startsWith('inbox:'))throw Error('TRANSACTION_REQUIRED');
    return this.enqueue(key,text,sid);
  }
  enqueueScheduled(sid:string,prompt:string,key:string){
    if(!this.db.isTransaction)throw Error('TRANSACTION_REQUIRED');
    return this.enqueue(key,prompt,sid);
  }
  private enqueue(commandId:string,input:string,sessionId?:string,references:{id:string;version:string;title:string}[]=[],validate?:(roots:{id:string;version:string}[])=>unknown,materials:MaterialRef[]=[],resolveMaterials?:(refs:MaterialRef[])=>MaterialSnapshot[],layout:unknown[]=[],expectedModeRevision?:number,expectedPermissionRevision?:number,phoneModel?:string ) {
      if(sessionId && !this.sessionExists(sessionId)) throw new Error('SESSION_NOT_FOUND');
      const existing=this.db.prepare('SELECT * FROM runs WHERE command_id=?').get(commandId) as {id:string,phone_model:string|null,input:string,session_id:string,message_references:string,input_materials:string,message_layout:string}|undefined;
      if(existing) { if(existing.phone_model!==(phoneModel??null) || JSON.stringify(layout)!==existing.message_layout || JSON.stringify(JSON.parse(existing.input_materials).map(({scope,source,revision})=>({scope,source,revision})))!==JSON.stringify(materials) || JSON.stringify(JSON.parse(existing.message_references).map(({id,version})=>({id,version})))!==JSON.stringify(references.map(({id,version})=>({id,version}))) || existing.input!==input || (sessionId && existing.session_id!==sessionId)) throw new Error('COMMAND_CONFLICT'); return existing.id; }
      const id=randomUUID(); const sid=sessionId??this.createSession();
      const command=modeCommand(input);if(command.mode&&!command.text)throw Error('MODE_COMMAND_REQUIRES_TEXT');
      if(expectedPermissionRevision!==undefined&&this.permission(sid).revision!==expectedPermissionRevision)throw Error('PERMISSION_CONFLICT');
      const currentMode=this.mode(sid);if(expectedModeRevision!==undefined&&currentMode.revision!==expectedModeRevision)throw Error('MODE_CONFLICT');
      if(command.mode)this.updateMode(sid,command.mode);
      const inbound=commandId.startsWith('inbox:');
      const runMode=inbound?'ask':this.mode(sid).mode;
      if(!inbound)this.pauseGoal(sid,'human_message');
      const roots=inbound?[]:this.packages(sid);
      for(const {id,version} of references)if(!roots.some(p=>p.id===id&&p.version===version))roots.push({id,version});
      validate?.(roots);
      const snapshots=materials.length?resolveMaterials!(materials):[];
      this.db.prepare('INSERT INTO runs(id,command_id,input,status,session_id,packages,message_references,input_materials,message_layout,mode,phone_model) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,commandId,input,'queued',sid,JSON.stringify(roots),JSON.stringify(references),JSON.stringify(snapshots),JSON.stringify(layout),runMode,phoneModel??null);
      this.freezeExecution(id,sid);
      this.append(id,{type:'message.user',text:input,mode:runMode,...(layout.length?{layout}:{}),...(references.length?{references}: {}),...(snapshots.length?{materials:snapshots.map(({scope,source,revision,body})=>({scope,source,revision,chars:body.length}))}:{})});
      this.append(id,{type:'run.status',status:'queued'}); return id;
  }
  claim():{id:string,input:string,sessionId:string,packages:string,messageReferences:string,inputMaterials:string,messageLayout:string,mode:Mode,goalId?:string,goalEpoch?:number}|undefined {
    return this.transaction(()=>{
      this.assertRuntime();
      this.driveGoal();
      const row=this.db.prepare("SELECT r.id,r.input,r.status,goal_id AS goalId,goal_epoch AS goalEpoch,session_id AS sessionId,mode,packages,message_references AS messageReferences,input_materials AS inputMaterials,message_layout AS messageLayout FROM runs r WHERE (r.status='queued' OR (r.status='waiting_approval' AND EXISTS(SELECT 1 FROM turn_checkpoints c JOIN tool_approvals a ON a.id=c.approval_id WHERE c.run_id=r.id AND (a.state<>'pending' OR a.expires<=?)))) AND NOT EXISTS(SELECT 1 FROM runs active WHERE active.id<>r.id AND active.session_id=r.session_id AND active.status IN ('running','cancelling','waiting_approval')) ORDER BY r.rowid LIMIT 1").get(Date.now()) as any;
      if(row) {
        const resumed=row.status==='waiting_approval';this.db.prepare("UPDATE runs SET status='running' WHERE id=?").run(row.id);
        if(resumed)this.db.prepare("UPDATE tool_approvals SET owner=? WHERE run_id=? AND state IN ('pending','approved')").run(this.runtimeOwner??null,row.id);
        this.append(row.id,{type:'run.status',status:'running'});if(!resumed&&!this.checkpoint(row.id))this.append(row.id,{type:'turn/start',turnId:row.id});
      }
      return row;
    });
  }
  checkpoint(id:string):{turn:TurnCheckpoint;memories:MemoryProposal[];goalDecision?:GoalDecision}|undefined {
    const row=this.db.prepare('SELECT body FROM turn_checkpoints WHERE run_id=?').get(id);return row?JSON.parse(String(row.body)):undefined;
  }
  saveModel(id:string,turn:TurnCheckpoint,memories:MemoryProposal[]){
    this.transaction(()=>{
      this.assertRuntime();
      if(this.status(id)!=='running'||!turn.beforeModel)throw Error('CHECKPOINT_INACTIVE');
      const body=JSON.stringify({turn,memories});
      if(body.length>2000000)throw Error('CHECKPOINT_LIMIT');
      this.db.prepare("INSERT OR REPLACE INTO turn_checkpoints VALUES(?,'',?)").run(id,body);
    });
  }
  park(id:string,turn:TurnCheckpoint,memories:MemoryProposal[]=[],goalDecision?:GoalDecision){return this.transaction(()=>{
    this.assertRuntime();if(this.status(id)==='cancelling'){this.approvals.revoke(id);this.finishCancellation(id);return false;}
    if(this.status(id)!=='running')throw Error('CHECKPOINT_INACTIVE');
    const approval=this.approvals.get(turn.approvalId);if(!approval||approval.run_id!==id||approval.state==='consumed')throw Error('CHECKPOINT_INVALID');
    const body=JSON.stringify({turn,memories,goalDecision});if(body.length>2000000)throw Error('CHECKPOINT_LIMIT');
    this.db.prepare('INSERT INTO turn_checkpoints VALUES(?,?,?) ON CONFLICT(run_id) DO UPDATE SET approval_id=excluded.approval_id,body=excluded.body').run(id,turn.approvalId,body);
    this.db.prepare("UPDATE runs SET status='waiting_approval' WHERE id=?").run(id);this.append(id,{type:'run.status',status:'waiting_approval'});return true;
  });}
  status(id:string):string|undefined {return this.db.prepare('SELECT status FROM runs WHERE id=?').get(id)?.status as string|undefined;}
  cancel(sessionId:string,id:string) {
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT status FROM runs WHERE id=? AND session_id=?').get(id,sessionId);
      if(!row)throw new Error('SESSION_NOT_FOUND');
      this.pauseGoal(sessionId,'user_cancelled');
      if(this.status(id)==='cancelled')return 'cancelled';
      if(row.status==='waiting_approval'){this.approvals.revoke(id);this.finishCancellation(id);}
      else if(row.status==='queued'){this.db.prepare('DELETE FROM turn_checkpoints WHERE run_id=?').run(id);this.db.prepare("UPDATE runs SET status='cancelled' WHERE id=?").run(id);this.append(id,{type:'run.status',status:'cancelled'});}
      else if(row.status==='running'){this.db.prepare("UPDATE runs SET status='cancelling' WHERE id=?").run(id);this.append(id,{type:'run.status',status:'cancelling'});}
      this.approvals.revoke(id);return this.status(id);
    });
  }
  private finishCancellation(id:string){
    this.db.prepare('DELETE FROM turn_checkpoints WHERE run_id=?').run(id);
    this.finishGoal(id,'cancelled');
    this.db.prepare("UPDATE runs SET status='cancelled' WHERE id=?").run(id);
    this.append(id,{type:'turn/end',turnId:id,outcome:'cancelled'});
    this.append(id,{type:'run.status',status:'cancelled'});
  }
  invalidateModel(id:string){this.transaction(()=>{
    this.assertRuntime();
    this.db.prepare("DELETE FROM turn_checkpoints WHERE run_id=? AND approval_id=''").run(id);
  });}
  emit(id:string,payload:Payload) { return this.transaction(()=>{this.assertRuntime();
    if(payload.type==='message.delta'&&!/^answer-\d+$/.test(payload.messageId)||payload.type==='tool.start')
      this.db.prepare("DELETE FROM turn_checkpoints WHERE run_id=? AND approval_id=''").run(id);
    if(payload.type==='tool.result')this.operations.result(id,payload.callId,payload.isError);
    return this.status(id)==='running'?this.append(id,payload):undefined;}); }
  canPlan(id:string){
    const row=this.db.prepare('SELECT command_id,goal_id FROM runs WHERE id=?').get(id);
    return !!row && !row.goal_id && !/^(execute-plan|schedule|inbox):/.test(String(row.command_id));
  }
  enterPlanning(id:string,sid:string){
    this.transaction(()=>{
      this.assertRuntime();
      if(!this.canPlan(id)||this.mode(sid).mode!=='default'||!this.db.prepare(`SELECT 1 FROM runs r
        WHERE id=? AND session_id=? AND mode='default' AND status='running'
        AND NOT EXISTS(SELECT 1 FROM runs n WHERE n.session_id=r.session_id AND n.rowid>r.rowid)`).get(id,sid))throw Error('PLAN_STALE');
      const prior=this.db.prepare("SELECT json_extract(body,'$.payload.name') AS tool FROM events WHERE run_id=? AND json_extract(body,'$.payload.type')='tool.start'").all(id);
      if(prior.some(r=>r.tool!=='enter_plan_mode'&&r.tool!=='update_plan'&&!modeAllows('plan',String(r.tool))))throw Error('PLAN_ALREADY_EXECUTING');
      this.updateMode(sid,'plan');
      this.db.prepare("UPDATE runs SET mode='plan' WHERE id=?").run(id);
      this.append(id,{type:'plan.entered'});
    });
  }
  private planBody(sid:string,id:string):string{
    const row=this.db.prepare("SELECT t.body FROM transcripts t JOIN runs r ON r.id=t.run_id WHERE r.id=? AND r.session_id=? AND r.mode='plan'").get(id,sid);
    const body=row&&JSON.parse(String(row.body)).at(-1)?.content;
    if(!validDocument(body))throw Error('PLAN_STALE');
    return body;
  }
  private saveDocument(sid:string,id:string,title:string,markdown:string){
    const series=this.mode(sid).revision;
    const row=this.db.prepare(`SELECT count(*) AS n FROM session_events WHERE session_id=?
      AND json_extract(body,'$.event.payload.type')='plan.ready' AND json_extract(body,'$.event.payload.series')=?`).get(sid,series)!;
    this.db.prepare('UPDATE sessions SET ready_plan=? WHERE id=?').run(id,sid);
    this.append(id,{type:'plan.ready',title,markdown,series,version:Number(row.n)+1,steps:[]});
  }
  private publishPlan(id:string,messages?:ChatMessage[]){
    const last=messages?.at(-1);
    if(last?.role!=='assistant'||!last.content||last.tool_calls?.length)return;
    const run=this.db.prepare("SELECT session_id FROM runs WHERE id=? AND mode='plan'").get(id);
    if(!run || this.mode(String(run.session_id)).mode!=='plan')return;
    const receipt=messages?.at(-2),call=messages?.at(-3)?.tool_calls?.[0];
    if(receipt?.role==='tool' && call && receipt.tool_call_id===call.id &&
      ['submit_plan','request_user_input'].includes(call.function.name)){
      const result=JSON.parse(receipt.content??'{}');
      if(result.ok){
        if(call.function.name==='submit_plan')this.saveDocument(String(run.session_id),id,result.value.title,last.content);
        else this.append(id,{type:'plan.question',question:result.value.question,options:result.value.options});
        return;
      }
    }
    const plan=parsePlan(last.content);
    if(!plan)return;
    this.db.prepare('UPDATE sessions SET ready_plan=? WHERE id=?').run(id,run.session_id);
    this.append(id,{type:'plan.ready',...plan});
  }
  executePlan(sid:string,planId:string,modeRevision:number,permissionRevision:number,action:'execute'|'revise'|'goal'='execute',markdown?:string,goalRevision?:number){
    return this.transaction(()=>{
      const command='execute-plan:'+planId;
      const prior=this.db.prepare('SELECT id FROM runs WHERE command_id=? AND session_id=?').get(command,sid);
      if(prior && action==='execute')return String(prior.id);
      const source=this.db.prepare(`SELECT r.*,t.body FROM sessions s JOIN runs r ON r.id=s.ready_plan AND r.session_id=s.id
        JOIN transcripts t ON t.run_id=r.id WHERE s.id=? AND r.id=? AND r.status='completed' AND r.mode='plan'
        AND NOT EXISTS(SELECT 1 FROM runs newer WHERE newer.session_id=s.id AND newer.rowid>r.rowid)`).get(sid,planId);
      if(!source||this.mode(sid).mode!=='plan')throw Error('PLAN_STALE');
      if(this.permission(sid).revision!==permissionRevision)throw Error('PERMISSION_CONFLICT');
      if(this.mode(sid).revision!==modeRevision)throw Error('MODE_CONFLICT');
      const body=this.planBody(sid,planId);
      const title=String(this.db.prepare("SELECT json_extract(body,'$.payload.title') AS title FROM events WHERE run_id=? AND json_extract(body,'$.payload.type')='plan.ready'").get(planId)?.title??'计划');
      if(action==='revise'){
        if(!validDocument(markdown))throw Error('INVALID_REQUEST');
        if(markdown===body)return planId;
        const id=randomUUID(),text='修改计划文档';
        this.db.prepare(`INSERT INTO runs(id,command_id,input,status,session_id,packages,message_references,input_materials,mode)
          VALUES(?,?,?,'completed',?,?,?,?,'plan')`).run(id,'plan-edit:'+id,text,sid,source.packages,source.message_references,source.input_materials);
        this.db.prepare('INSERT INTO transcripts VALUES(?,?)').run(id,JSON.stringify([{role:'user',content:text},{role:'assistant',content:markdown}]));
        this.append(id,{type:'message.user',text,mode:'plan',references:JSON.parse(String(source.message_references)),
          materials:JSON.parse(String(source.input_materials)).map(({body,...m})=>({...m,chars:body.length}))});
        this.append(id,{type:'message.delta',messageId:'revision',text:markdown});
        this.saveDocument(sid,id,title,markdown);
        this.append(id,{type:'run.status',status:'completed'});
        return id;
      }
      if(action==='goal'){
        const lease=this.db.prepare('SELECT owner FROM runtime_lease WHERE expires>?').get(Date.now());
        if(!lease)throw Error('RUNTIME_UNAVAILABLE');
        const packages=JSON.parse(String(source.packages));
        const {registry,manifests}=loadRegistry();
        const resolved=registry.resolve(packages);
        this.db.prepare('UPDATE sessions SET ready_plan=NULL WHERE id=?').run(sid);
        this.updateMode(sid,'default',modeRevision);
        const g=this.goals.command(sid,{action:'create',expectedRevision:goalRevision??-1,text:'执行已确认计划 · '+title},
          String(lease.owner),'default',{planId,packages,layout:[],references:JSON.parse(String(source.message_references)),
          materials:JSON.parse(String(source.input_materials)),manifests:manifests.filter(m=>resolved.packages.includes(m.id+'@'+m.version))});
        return g.id;
      }
      if(action!=='execute')throw Error('INVALID_REQUEST');
      const id=randomUUID(),input='请在原请求的范围内执行以下计划，遵守用户限制，按实际结果回复。\n'+body;
      this.db.prepare('UPDATE sessions SET ready_plan=NULL WHERE id=?').run(sid);
      this.updateMode(sid,'default',modeRevision);
      this.db.prepare(`INSERT INTO runs(id,command_id,input,status,session_id,packages,message_references,input_materials,mode)
        VALUES(?,?,?,'queued',?,?,?,?,'default')`).run(id,command,input,sid,source.packages,source.message_references,source.input_materials);
      this.freezeExecution(id,sid);
      this.append(id,{type:'message.user',text:'开始执行计划',mode:'default',planId,
        references:JSON.parse(String(source.message_references)),
        materials:JSON.parse(String(source.input_materials)).map(({scope,source,revision,body})=>({scope,source,revision,chars:body.length}))});
      this.append(id,{type:'run.status',status:'queued'});
      return id;
    });
  }
  complete(id:string,messages?:ChatMessage[],decision?:GoalDecision,memories:MemoryProposal[]=[]) { this.transaction(()=>{ this.assertRuntime();if(this.status(id)==='cancelling'){this.finishCancellation(id);return;}if(this.status(id)!=='running')return; this.db.prepare('DELETE FROM turn_checkpoints WHERE run_id=?').run(id);this.approvals.revoke(id);this.finishGoal(id,'completed',decision);this.publishPlan(id,messages);if(memories.length){const row=this.db.prepare('SELECT session_id FROM runs WHERE id=?').get(id)!;this.memoryCandidates.stage(String(row.session_id),id,memories);} if(messages) this.db.prepare('INSERT INTO transcripts VALUES(?,?)').run(id,JSON.stringify(messages)); this.append(id,{type:'turn/end',turnId:id,outcome:'completed'}); this.db.prepare("UPDATE runs SET status='completed' WHERE id=?").run(id); this.append(id,{type:'run.status',status:'completed'}); }); }
  fail(id:string,code:string) { this.transaction(()=>{this.assertRuntime();
    if(this.status(id)==='cancelling'){this.finishCancellation(id);return;}if(this.status(id)!=='running')return;
    this.db.prepare('DELETE FROM turn_checkpoints WHERE run_id=?').run(id);this.approvals.revoke(id);this.finishGoal(id,code);
    this.db.prepare("UPDATE runs SET status='failed' WHERE id=?").run(id);
    this.append(id,{type:'turn/end',turnId:id,outcome:'failed'}); this.append(id,{type:'run.error',code}); this.append(id,{type:'run.status',status:'failed'});
  }); }
  events(id:string,after:number):RunEvent[] { return this.db.prepare('SELECT body FROM events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 256').all(id,after).map(r=>JSON.parse(r.body as string)); }
  exists(id:string) { return !!this.db.prepare('SELECT 1 FROM runs WHERE id=?').get(id); }
  close(){this.db.close();}
}
