import {votes,saveFeedback} from '../../packages/host/src/reply-feedback.ts';
import {parseSchedule,schedules} from '../../packages/host/src/schedules.ts';
import {phoneSources} from '../../packages/host/src/phone-sources.ts';
import {branchSession} from '../../packages/host/src/branch.ts';
import {PhoneModels} from './phone-models.ts';
import {currentModel} from '../../packages/models/src/selection.ts';
import {PhoneUploads} from '../../packages/host/src/phone-uploads.ts';
import {apns,phonePush} from './push.ts';
import {phoneSchedules,scheduleStamp,phoneState,phoneWork,phoneFiles,phoneOriginal} from '../../packages/host/src/phone-workspace.ts';
import {appendChange} from '../../packages/host/src/changes.ts';
import {readFileSync} from 'node:fs';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket} from 'ws';
import type {Store} from '../../packages/host/src/store.ts';
import {loadRegistry} from '../../packages/capabilities/src/loader.ts';

export function validDeferredTurn(text:string,deadline:unknown,now=Date.now()){
 if(deadline===undefined)return true;
 const end=Number(deadline);
 return typeof deadline==='string'&&Number.isSafeInteger(end)&&now<end&&end<=now+300000&&!text.trimStart().startsWith('/');
}

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
export function devices(store:Store,origin:string){
 const db=store.db;
 db.exec('CREATE TABLE IF NOT EXISTS paired_devices(id TEXT PRIMARY KEY, origin TEXT, sid TEXT, revision INTEGER, name TEXT, hash TEXT UNIQUE, expires INTEGER)');
 if(!db.prepare("PRAGMA table_info(paired_devices)").all().some(c=>c.name==='sync_new'))
  db.exec('ALTER TABLE paired_devices ADD COLUMN sync_new INTEGER NOT NULL DEFAULT 0');
 // The original session remains the root grant. Additional grants are opt-in.
 db.exec(`CREATE TABLE IF NOT EXISTS phone_sessions(
   device TEXT NOT NULL,sid TEXT NOT NULL,revision INTEGER NOT NULL,creation TEXT,
   PRIMARY KEY(device,sid), UNIQUE(device,creation));
   CREATE TRIGGER IF NOT EXISTS forget_phone AFTER DELETE ON paired_devices
   BEGIN DELETE FROM phone_sessions WHERE device=OLD.id; END`);
 if(!db.prepare("PRAGMA table_info(phone_sessions)").all().some(c=>c.name==='batch'))
  db.exec('ALTER TABLE phone_sessions ADD COLUMN batch INTEGER NOT NULL DEFAULT 0');
 db.exec(`CREATE TABLE IF NOT EXISTS phone_work(device TEXT,sid TEXT,revision INTEGER,PRIMARY KEY(device,sid));
   CREATE TRIGGER IF NOT EXISTS forget_work AFTER DELETE ON paired_devices
   BEGIN DELETE FROM phone_work WHERE device=OLD.id; END`);
 if(!db.prepare("PRAGMA table_info(phone_work)").all().some(c=>c.name==='preview'))
  db.exec('ALTER TABLE phone_work ADD COLUMN preview TEXT');
 if(!db.prepare("PRAGMA table_info(phone_work)").all().some(c=>c.name==='schedule_grant'))
  db.exec('ALTER TABLE phone_work ADD COLUMN schedule_grant TEXT');
 function scheduleGrant(id:string,sid:string,revision:number){
  return db.prepare('SELECT schedule_grant FROM phone_work WHERE device=? AND sid=? AND revision=?')
    .get(id,sid,revision)?.schedule_grant as string|null|undefined;
 }
 // Old management grants cannot create recurring work.
 function createSchedule(key:string,sid:string,body:Record<string,string>){
  const device=scope(key,sid);
  if(!device||typeof body.grant!=='string'||!body.grant.startsWith('create:')||
    scheduleGrant(device.id,sid,device.revision)!==body.grant)throw Error('DENIED');
  const now=Date.now();
  const preview=body.action==='previewSchedule';
  const anchor=preview?now:Number(body.anchor);
  if(!Number.isSafeInteger(anchor)||anchor>now)throw Error('INVALID_TIME');
  const {prompt,nextAt,rule}=parseSchedule(body.source,anchor);
  if(preview)return {schedulePreview:{anchor,nextAt,prompt,rule,zone:Intl.DateTimeFormat().resolvedOptions().timeZone}};
  if(body.action!=='createSchedule'||nextAt<=now||nextAt!==Number(body.nextAt)||now-anchor>300000)
    throw Error('PREVIEW_EXPIRED');
  schedules(store).add(sid,body.id,body.source,anchor);
  return {ok:true};
 }
 function changeSchedule(key:string,sid:string,body:Record<string,string>){
  const device=scope(key,sid);
  if(!device||!body.grant||scheduleGrant(device.id,sid,device.revision)!==body.grant||
    typeof body.id!=='string'||typeof body.revision!=='string'||!/^\d+$/.test(body.revision))throw Error('DENIED');
  schedules(store).change(body.id,Number(body.revision),body.status,Date.now(),sid);
  return {ok:true};
 }
 if(!db.prepare("PRAGMA table_info(phone_work)").all().some(c=>c.name==='organize'))
  db.exec('ALTER TABLE phone_work ADD COLUMN organize INTEGER NOT NULL DEFAULT 0');
 if(!db.prepare("PRAGMA table_info(phone_work)").all().some(c=>c.name==='approval_grant'))
  db.exec('ALTER TABLE phone_work ADD COLUMN approval_grant TEXT');
 function approvalGrant(id:string,sid:string,revision:number){
  return db.prepare('SELECT approval_grant FROM phone_work WHERE device=? AND sid=? AND revision=?')
    .get(id,sid,revision)?.approval_grant as string|undefined;
 }
 // Reconnects get the live request, never a button reconstructed from historical events.
 function pendingApproval(id:string,sid:string,revision:number){
  const grant=approvalGrant(id,sid,revision);
  if(!grant)return;
  const row=db.prepare(`SELECT a.id,a.run_id AS run,a.tool AS name,a.connector,a.args,a.expires
    FROM tool_approvals a JOIN runs r ON r.id=a.run_id
    WHERE r.session_id=? AND r.status IN ('running','waiting_approval')
    AND a.state='pending' AND a.expires>? ORDER BY a.rowid LIMIT 1`).get(sid,Date.now());
  if(row)return {...row,grant};
 }
 function decide(key:string,sid:string,body:{approval:string;run:string;grant:string;decision:string}){
  const device=scope(key,sid);
  if(!device||!body.grant||approvalGrant(device.id,sid,device.revision)!==body.grant||
     !['approved','rejected'].includes(body.decision)||typeof body.approval!=='string')throw Error('DENIED');
  const row=store.approvals.get(body.approval);
  if(!row||row.run_id!==body.run)throw Error('STALE_APPROVAL');
  return store.approvals.resolve(sid,body.approval,body.decision as 'approved'|'rejected');
 }
 function canManage(id:string,sid:string,revision:number){
  return !!db.prepare('SELECT 1 FROM phone_work WHERE device=? AND sid=? AND revision=? AND organize=1').get(id,sid,revision);
 }
 function preview(id:string,sid:string,revision:number){
  return db.prepare('SELECT preview FROM phone_work WHERE device=? AND sid=? AND revision=?').get(id,sid,revision)?.preview;
 }
 function trusted(id:string){
  return !!db.prepare('SELECT 1 FROM paired_devices WHERE id=? AND origin=? AND work_default=1 AND expires>?').get(id,origin,Date.now());
 }
 function enabled(id:string,sid:string,revision:number){
  return !!db.prepare('SELECT 1 FROM phone_work WHERE device=? AND sid=? AND revision=?').get(id,sid,revision);
 }
 const active=(sid:string,revision:number)=>store.sessionExists(sid)&&store.permission(sid).revision===revision;
 // Only new desktop invitations and explicit upgrades opt in. 旧配对保持原授权。
 if(!db.prepare("PRAGMA table_info(paired_devices)").all().some(c=>c.name==='work_default'))
  db.exec('ALTER TABLE paired_devices ADD COLUMN work_default INTEGER NOT NULL DEFAULT 0');
 db.exec(`CREATE TRIGGER IF NOT EXISTS phone_default_management AFTER INSERT ON phone_work
   WHEN EXISTS(SELECT 1 FROM paired_devices WHERE id=NEW.device AND work_default=1)
   BEGIN
     UPDATE phone_work SET organize=1,schedule_grant='create:'||lower(hex(randomblob(16)))
     WHERE device=NEW.device AND sid=NEW.sid;
   END`);
 db.exec(`CREATE TRIGGER IF NOT EXISTS phone_default_work AFTER INSERT ON phone_sessions
   WHEN EXISTS(SELECT 1 FROM paired_devices WHERE id=NEW.device AND work_default=1 AND sid<>NEW.sid)
   AND NOT EXISTS(SELECT 1 FROM phone_work WHERE device=NEW.device AND sid=NEW.sid)
   BEGIN
     INSERT INTO phone_work(device,sid,revision,preview,approval_grant)
     VALUES(NEW.device,NEW.sid,NEW.revision,'export:'||lower(hex(randomblob(16))),lower(hex(randomblob(16))));
   END`);
 function workspaceDefaults(id:string,on:boolean){
  db.exec('SAVEPOINT device_defaults');
  try{
   db.prepare('UPDATE paired_devices SET work_default=? WHERE id=?').run(Number(on),id);
   if(on){
    // Preserve unrelated scheduling and organization grants.
    db.prepare(`INSERT INTO phone_work(device,sid,revision,preview,approval_grant)
      SELECT ?,s.id,s.permission_revision,'export:'||lower(hex(randomblob(16))),lower(hex(randomblob(16))) FROM sessions s
      JOIN (SELECT sid,revision FROM paired_devices WHERE id=?
            UNION SELECT sid,revision FROM phone_sessions WHERE device=?) g
      ON g.sid=s.id AND g.revision=s.permission_revision WHERE true
      ON CONFLICT(device,sid) DO UPDATE SET preview=excluded.preview,approval_grant=excluded.approval_grant
      WHERE phone_work.revision=excluded.revision`).run(id,id,id);
   }else db.prepare('DELETE FROM phone_work WHERE device=?').run(id);
   db.exec('RELEASE device_defaults');
  }catch(error){
   db.exec('ROLLBACK TO device_defaults; RELEASE device_defaults');
   throw error;
  }
 }
 let invite:{workspace:boolean;personal:boolean;multi:boolean;sid:string;revision:number;code:string;expires:number}|undefined;
 function manage(action:string,sid:string,id?:string){
  if(action==='revoke')db.prepare('DELETE FROM paired_devices WHERE id=?').run(id);
  if(action==='cancel')invite=undefined;
  if(['invite','multi','personal','myPhone'].includes(action))invite={workspace:action==='myPhone',personal:action==='personal'||action==='myPhone',multi:action!=='invite',sid,revision:store.permission(sid).revision,code:randomBytes(10).toString('hex'),expires:Date.now()+300000};
  if(invite&&(invite.expires<=Date.now()||!active(invite.sid,invite.revision)))invite=undefined;
  db.prepare('DELETE FROM paired_devices WHERE expires<=? OR NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id=paired_devices.sid AND permission_revision=paired_devices.revision)').run(Date.now());
  const root=db.prepare('SELECT sid FROM paired_devices WHERE id=? AND origin=?').get(id??'',origin);
  if(root){
   if(action==='workspaceOn'||action==='workspaceOff')workspaceDefaults(String(id),action==='workspaceOn');
   if(action==='syncOn'||action==='syncWorkspace'||action==='syncOff')
    db.prepare('UPDATE paired_devices SET sync_new=? WHERE id=?').run(action==='syncWorkspace'?2:Number(action==='syncOn'),id);
   // Snapshot only. Preserve existing grants and never revive stale revisions.
   if(action==='shareRecent'){
    db.prepare(`INSERT OR IGNORE INTO phone_sessions(device,sid,revision,batch)
      SELECT ?,id,permission_revision,1 FROM sessions WHERE archived=0 AND id<>?`).run(id,root.sid);
   }
   if(action==='undoRecent'){
    db.exec('BEGIN IMMEDIATE');
    try{
     db.prepare(`DELETE FROM phone_work WHERE device=? AND sid IN
       (SELECT sid FROM phone_sessions WHERE device=? AND batch=1)`).run(id,id);
     db.prepare('DELETE FROM phone_sessions WHERE device=? AND batch=1').run(id);
     db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
   }
   if(action==='workOn'&&(root.sid===sid||db.prepare('SELECT 1 FROM phone_sessions WHERE device=? AND sid=? AND revision=?').get(id,sid,store.permission(sid).revision)))
    db.prepare('INSERT OR REPLACE INTO phone_work(device,sid,revision) VALUES(?,?,?)').run(id,sid,store.permission(sid).revision);
   if(action==='scheduleOn'||action==='scheduleFullOn'||action==='scheduleOff')
    db.prepare('UPDATE phone_work SET schedule_grant=? WHERE device=? AND sid=? AND revision=?')
      .run(action==='scheduleFullOn'?'create:'+randomUUID():action==='scheduleOn'?randomUUID():null,id,sid,store.permission(sid).revision);
   if(action==='approvalOn'||action==='approvalOff')
    db.prepare('UPDATE phone_work SET approval_grant=? WHERE device=? AND sid=? AND revision=?')
      .run(action==='approvalOn'?randomUUID():null,id,sid,store.permission(sid).revision);
   if(action==='organizeOn'||action==='organizeOff')
    db.prepare('UPDATE phone_work SET organize=? WHERE device=? AND sid=? AND revision=?')
      .run(Number(action==='organizeOn'),id,sid,store.permission(sid).revision);
   if(action==='transferOn'||action==='previewOn'||action==='previewOff')
    db.prepare('UPDATE phone_work SET preview=? WHERE device=? AND sid=? AND revision=?')
      .run(action==='transferOn'?'export:'+randomUUID():action==='previewOn'?randomUUID():null,id,sid,store.permission(sid).revision);
   if(action==='workOff'||action==='unshare')db.prepare('DELETE FROM phone_work WHERE device=? AND sid=?').run(id,sid);
   // A row for the root session only grants creation. Other rows authorize one conversation each.
   const target=action==='allowNew'||action==='denyNew'?String(root.sid):sid;
   if((action==='share'&&target!==root.sid)||action==='allowNew')
    db.prepare('INSERT OR REPLACE INTO phone_sessions(device,sid,revision) VALUES(?,?,?)').run(id,target,store.permission(target).revision);
   if((action==='unshare'&&target!==root.sid)||action==='denyNew')
    db.prepare('DELETE FROM phone_sessions WHERE device=? AND sid=?').run(id,target);
  }
  return {origin,multi:invite?.multi,code:invite?.sid===sid?invite.code:undefined,devices:db.prepare(`SELECT id,name,sid,sync_new AS syncNew,work_default AS workDefault,
   (SELECT count(*) FROM phone_sessions g WHERE g.device=d.id AND g.batch=1) AS recentCount,
   EXISTS(SELECT 1 FROM phone_sessions g WHERE g.device=d.id AND g.sid=d.sid) AS canCreate,
   EXISTS(SELECT 1 FROM phone_sessions g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision) AS shared,
   EXISTS(SELECT 1 FROM phone_work g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision) AS work,
   EXISTS(SELECT 1 FROM phone_work g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision AND g.preview IS NOT NULL) AS preview,
   EXISTS(SELECT 1 FROM phone_work g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision AND g.preview LIKE 'export:%') AS originals,
   EXISTS(SELECT 1 FROM phone_work g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision AND g.organize=1) AS organize,
   (SELECT CASE WHEN g.schedule_grant LIKE 'create:%' THEN 'create' ELSE 'manage' END FROM phone_work g
    JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision AND g.schedule_grant IS NOT NULL) AS scheduling,
   EXISTS(SELECT 1 FROM phone_work g JOIN sessions s ON g.sid=s.id WHERE g.device=d.id AND g.sid=? AND g.revision=s.permission_revision AND g.approval_grant IS NOT NULL) AS approvals
   FROM paired_devices d WHERE origin=?`).all(sid,sid,sid,sid,sid,sid,sid,origin)};
 }
 function pair(code:string,name:string){
  if(!invite||code!==invite.code||invite.expires<=Date.now()||!active(invite.sid,invite.revision))return;
  const grant=invite;invite=undefined;
  return register(grant,name);
 }
 function registerWorkspace(name:string){
  const sid=store.createSession();
  return register({sid,revision:store.permission(sid).revision,multi:true,personal:true,workspace:true},name);
 }
 function register({sid,revision,multi,personal,workspace}:{sid:string;revision:number;multi:boolean;personal:boolean;workspace:boolean},name:string){
  const key=secret(),id=randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try{
   if(!active(sid,revision))throw Error('STALE_INVITE');
   db.prepare('INSERT INTO paired_devices(id,origin,sid,revision,name,hash,expires,sync_new) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,origin,sid,revision,name.trim().slice(0,40)||'手机',digest(key),Date.now()+30*86400000,personal?2:0);
   if(workspace)workspaceDefaults(id,true);
   if(multi)manage('allowNew',sid,id);
   if(personal)manage('shareRecent',sid,id);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return key;
 }
 function lookup(key:string){
  return db.prepare('SELECT id,sid,revision FROM paired_devices WHERE hash=? AND origin=? AND expires>? AND EXISTS (SELECT 1 FROM sessions WHERE sessions.id=paired_devices.sid AND permission_revision=paired_devices.revision)').get(digest(key),origin,Date.now()) as {id:string;sid:string;revision:number}|undefined;
 }
 function scope(key:string,sid?:string){
  const root=lookup(key);
  if(!root||sid===undefined||sid===root.sid)return root;
  const row=db.prepare('SELECT revision FROM phone_sessions WHERE device=? AND sid=?').get(root.id,sid);
  if(row&&active(sid,Number(row.revision)))return {...root,sid,revision:Number(row.revision)};
 }
 function directory(key:string,search=''){
  const root=lookup(key);
  if(!root)return;
  const allowed=new Set(db.prepare(`SELECT g.sid FROM phone_sessions g JOIN sessions s ON s.id=g.sid
    WHERE g.device=? AND g.revision=s.permission_revision`).all(root.id).map(r=>r.sid));
  const canCreate=allowed.has(root.sid);
  allowed.add(root.sid);
  const managed=new Set(db.prepare(`SELECT w.sid FROM phone_work w JOIN sessions s ON w.sid=s.id
    WHERE w.device=? AND w.revision=s.permission_revision AND w.organize=1`).all(root.id).map(r=>r.sid));
  const labels=store.executionLabels();
  return {canCreate,items:store.listSessions(search).filter(s=>allowed.has(s.id))
   .map(s=>({id:s.id,title:s.title,archived:s.archived,pinned:s.pinned,revision:s.revision,
    ...(labels.has(String(s.id))?{node:labels.get(String(s.id))}:{}),canManage:managed.has(s.id)}))};
 }
 // Only shared rows influence this marker. Workspace updates never advance the chat cursor.
 function listStamp(id:string,root:string){
  const rows=db.prepare(`SELECT s.id,s.list_revision,(SELECT max(rowid) FROM runs WHERE session_id=s.id) AS latest,w.organize,g.sid IS NOT NULL AS shared
   FROM sessions s LEFT JOIN phone_sessions g ON g.device=? AND g.sid=s.id AND g.revision=s.permission_revision
   LEFT JOIN phone_work w ON w.device=? AND w.sid=s.id AND w.revision=s.permission_revision
   WHERE s.id IN (SELECT sid FROM phone_sessions WHERE device=? UNION SELECT ?)
   AND (s.id=? OR g.sid IS NOT NULL) ORDER BY s.id`).all(id,id,id,root,root);
  return digest(JSON.stringify(rows));
 }
 function organize(key:string,sid:string,field:string,value:string,revision:string){
  const grant=scope(key,sid);
  if(!grant||!canManage(grant.id,sid,grant.revision)||typeof revision!=='string'||!/^\d+$/.test(revision))throw Error('DENIED');
  if(field==='title')return store.updateSession(sid,{title:value,expectedRevision:Number(revision)});
  if((field!=='pinned'&&field!=='archived')||!['true','false'].includes(value))throw Error('INVALID_SESSION_UPDATE');
  return store.updateSession(sid,{[field]:value==='true',expectedRevision:Number(revision)});
 }
 function canCreate(device:string,root:string){
  return !!db.prepare('SELECT 1 FROM phone_sessions WHERE device=? AND sid=?').get(device,root);
 }
 function branch(key:string,sid:string,runId:string,command:string,retry:boolean){
  const root=lookup(key);
  if(!root||!canCreate(root.id,root.sid)||typeof command!=='string'||!/^[a-f0-9-]{36}$/.test(command))throw Error('INVALID_BRANCH');
  const commandId=digest(root.id+':'+command).slice(0,36);
  const {sessionId}=branchSession(store,sid,{runId,commandId,retry},(target,created)=>{
   const grant=scope(key,sid);
   if(!grant||!enabled(root.id,sid,grant.revision)||!canCreate(root.id,root.sid))throw Error('DENIED');
   // A replay must never restore a revoked share.
   if(created){
    db.prepare('INSERT INTO phone_sessions(device,sid,revision,creation) VALUES(?,?,?,?)').run(root.id,target,store.permission(target).revision,'branch:'+commandId);
   }else if(!scope(key,target))throw Error('DENIED');
  });
  const row=db.prepare('SELECT custom_title,archived FROM sessions WHERE id=?').get(sessionId)!;
  return {id:sessionId,title:row.custom_title,archived:!!row.archived};
 }
 function create(key:string,command:string){
  const root=lookup(key);
  if(!root||!canCreate(root.id,root.sid))return;
  db.exec('BEGIN IMMEDIATE');
  try{
   const prior=db.prepare('SELECT sid FROM phone_sessions WHERE device=? AND creation=?').get(root.id,command);
   const sid=prior?String(prior.sid):store.createSession();
   if(!prior){
    // Preserve a stricter root policy, never propagate full access to a fresh session.
    if(store.permission(root.sid).permission==='always')
     db.prepare("UPDATE sessions SET permission='always' WHERE id=?").run(sid);
    db.prepare('INSERT INTO phone_sessions(device,sid,revision,creation) VALUES(?,?,?,?)').run(root.id,sid,store.permission(sid).revision,command);
    if(db.prepare('SELECT 1 FROM paired_devices WHERE id=? AND sync_new=2').get(root.id))
     store.syncNewSession(sid,true,root.id);
    appendChange(db,{type:'session.list.changed',sessionId:sid});
   }
   db.exec('COMMIT');
   return scope(key,sid)?.sid;
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 return {trusted,scheduleGrant,createSchedule,changeSchedule,manage,pair,registerWorkspace,lookup,scope,directory,organize,pendingApproval,decide,listStamp,create,canCreate,branch,enabled,preview};
}

export function connectRelay(store:Store,origin:string,token:string,localCert?:Buffer, requestControl?:(sid:string,device:string,command:string,trusted:boolean)=>Promise<boolean>,web='',provider=apns()){
 if(!origin&&!token)return;
 if(!origin.startsWith('https://')||new URL(origin).origin!==origin||token.length<32)throw Error('INVALID_RELAY_CONFIG');
 const ca=localCert??(process.env.YUKII_RELAY_CA?readFileSync(process.env.YUKII_RELAY_CA):undefined);
 return phoneEndpoint(store,origin,web,provider,{token,ca},requestControl);
}

// Local dispatch and WebSocket forwarding share the same device and scope checks.
export function directPhone(store:Store,origin:string,web:string,respond:(data:object)=>void,gatewayTokenHash?:string){
 return phoneEndpoint(store,origin,web,apns(),undefined,undefined,respond,gatewayTokenHash);
}

function phoneEndpoint(store:Store,origin:string,web:string,provider:ReturnType<typeof apns>,
 remote?:{token:string;ca?:Buffer},requestControl?:(sid:string,device:string,command:string,trusted:boolean)=>Promise<boolean>,
 respond?:(data:object)=>void,gatewayTokenHash?:string){
 const access=devices(store,origin);
 const uploads=new PhoneUploads();
 const models=new PhoneModels();
 const push=phonePush(store,origin,provider);
 const streams=new Map<string,{key:string;sid:string;rootSid:string;after:number;work:boolean;last?:string}>();
 let socket:WebSocket,retry:NodeJS.Timeout,stopped=false;
 function send(data:object){
  if(stopped)return;
  if(respond)return respond(data);
  if(socket.readyState!==WebSocket.OPEN)return;
  if(socket.bufferedAmount>2_000_000){socket.terminate();return;}
  socket.send(JSON.stringify(data));
 }
 async function receive(message:Record<string,any>){
  const {id,op,key,body,after,expires,binding,work}=message;
  if(typeof id!=='string')return;
  const reply=(status:number,data?:object)=>send({id,status,data});
  if(op==='close'){streams.delete(id);return;}
  if(!Number.isSafeInteger(expires)||expires<Date.now())return reply(408);
  if(op==='pair'){
   const name=String(body.name??'');
   const code=typeof body.code==='string'?body.code:'';
   // Direct HTTPS only. Device sessions remain independently revocable.
   const trusted=gatewayTokenHash && /^[a-f0-9]{64}$/.test(code) &&
    timingSafeEqual(Buffer.from(digest(code)),Buffer.from(gatewayTokenHash));
   const value=trusted?access.registerWorkspace(name):access.pair(code,name);
   return value?reply(200,{key:value}):reply(403);
  }
  const device=access.lookup(String(key));
  if(!device)return reply(401);
  if(op==='session')return reply(200,{sid:device.sid,binding:device.id});
  if(typeof binding!=='string'||(binding!==device.id&&!binding.startsWith(device.id+':')))return reply(401);
  if(op==='push'){
   if(binding!==device.id)return reply(403);
   if(body?.action==='status')return reply(200,{enabled:!!provider});
   return reply(push.register(device.id,body?.token));
  }
  if(op==='sessions'&&binding===device.id){
   if(typeof body.search!=='string'||body.search.length>128||body.search.includes('\0'))return reply(400);
   return reply(200,access.directory(key,body.search));
  }
  if(op==='new'&&binding===device.id){
   if(typeof body.commandId!=='string'||!/^[a-f0-9-]{36}$/.test(body.commandId))return reply(400);
   const created=access.create(key,body.commandId);
   return created?reply(201,{sid:created}):reply(409);
  }
  const selected=access.scope(key,binding===device.id?device.sid:binding.slice(device.id.length+1));
  if(!selected)return reply(409);
  const {sid,revision}=selected;
  if(op==='events'&&Number.isSafeInteger(after)&&after>=0){
   streams.set(id,{key,sid,rootSid:device.sid,after,work:work===true});return reply(200);
  }
  if(op==='work'){
   const original=body.action==='original';
   const fileRequest=original||body.action==='files'||body.action==='preview';
   const grant=fileRequest?access.preview(device.id,sid,revision):undefined;
   const allowed=()=>access.scope(key,sid)?.id===device.id&&access.enabled(device.id,sid,revision)
    &&(!fileRequest||!!grant&&access.preview(device.id,sid,revision)===grant);
   if(!allowed()||(original && !String(grant).startsWith('export:')))return reply(409);
   try{
    if(body.action==='branch'||body.action==='regenerate'){
     return reply(200,access.branch(key,sid,body.run,body.commandId,body.action==='regenerate'));
    }
    if(body.action==='previewSchedule'||body.action==='createSchedule')return reply(200,access.createSchedule(key,sid,body));
    if(body.action==='changeSchedule')return reply(200,access.changeSchedule(key,sid,body));
    if(body.action==='feedback')return reply(200,saveFeedback(store,sid,body));
    if(body.action==='schedules')return reply(200,phoneSchedules(store,sid,body.offset,body.stamp));
    if(body.action==='approval')return reply(200,access.decide(key,sid,body));
    if(body.action==='organize'){
     return reply(200,access.organize(key,sid,body.field,body.value,body.revision));
    }
    if(body.action==='upload'){
     const valid=()=>allowed()&&expires>=Date.now();
     try{
      const data=await uploads.accept(store,device.id,sid,revision,body,valid);
      return valid()?reply(200,data):reply(409);
     }catch(error){
      const code=error instanceof Error?error.message:'';
      return valid()?reply(200,{uploadError:['NO_DOCUMENT_TEXT','PARSER_MISSING','MATERIAL_TOO_LARGE'].includes(code)?code:'UPLOAD_FAILED'}):reply(409);
     }
    }
    const sources=phoneSources(store,sid,()=>access.directory(key)?.items.map(s=>({id:String(s.id),title:String(s.title)}))??[]);
    if(body.action==='sources')return reply(200,sources.list(body.kind,body.query));
    if(body.action==='quote')return reply(200,sources.resolve(body));
    const choice=body.phoneModel;
    if(choice!==undefined){
     if(!['send','plan'].includes(body.action))return reply(409);
     const config=models.resolve(choice,device.id,sid,revision);
     if(JSON.parse(body.refs??'[]').some(r=>r.visual===true)&&
        (!config.visionId||config.visionId!==currentModel()?.visionId))return reply(409);
    }
    const result=original ? await phoneOriginal(store,sid,body,web,revision) : fileRequest
     ?await phoneFiles(web,sid,revision,body.action==='preview'?body.path:undefined,body)
     :phoneWork(store,sid,revision,device.id,body,uploads.images,choice,sources);
    if(!allowed()||expires<Date.now())return reply(409);
    return reply(200,result);
   }catch{return reply(409);}
  }
  if(op!=='turn'||typeof body.text!=='string'||!body.text.trim()||body.text.length>4096||
     /^\s*\/(ask|plan|goal)\b/i.test(body.text)||!/^[a-f0-9-]{36}$/.test(body.commandId))return reply(400);
  try{
   const {registry}=loadRegistry();
   const command='phone:'+device.id+':'+body.commandId;
   if(/^\s*\/computer\b/i.test(body.text)){
    if(!/^\/computer\s+\S/.test(body.text))return reply(400);
    const prior=store.db.prepare('SELECT id,input FROM runs WHERE session_id=? AND command_id=?').get(sid,command);
    if(prior)return prior.input===body.text?reply(202,{runId:prior.id}):reply(409);
    const session=store.db.prepare('SELECT execution_node,execution_tools FROM sessions WHERE id=?').get(sid);
    if(session?.execution_node){
      // A node request still requires local target selection on the owning Mac.
      if(!JSON.parse(String(session.execution_tools??'[]')).includes('computer'))return reply(423);
    }else if(!await requestControl?.(sid,device.id,command,access.trusted(device.id)))return reply(423);
    if(expires<Date.now()||access.scope(key,sid)?.id!==device.id)return reply(401);
   }
   if(!validDeferredTurn(body.text,body.deadline))return reply(408);
   const runId=store.create(command,body.text,sid,[],roots=>registry.resolve(roots),[],undefined,[],undefined,revision);
   reply(202,{runId});
  }catch{reply(409);}
 }
 function pump(){
  for(const [id,s] of streams){
   const device=access.scope(s.key,s.sid);
   if(!device){streams.delete(id);send({id,end:true});continue;}
   if(s.work){
    const grant=access.preview(device.id,s.sid,device.revision);
    const title=store.db.prepare('SELECT custom_title FROM sessions WHERE id=?').get(s.sid)?.custom_title;
    const choices=access.enabled(device.id,s.sid,device.revision)?models.list(device.id,s.sid,device.revision):[];
    const probe=currentModel()?.visionId;
    const phoneModels=choices.map(m=>({...m,visual:!!probe&&models.resolve(m.id,device.id,s.sid,device.revision).visionId===probe}));
    const approval=access.pendingApproval(device.id,s.sid,device.revision);
    const canBranch=access.enabled(device.id,s.sid,device.revision)&&access.canCreate(device.id,s.rootSid);
    const enabled=access.enabled(device.id,s.sid,device.revision);
    const node=store.executionLabels(s.sid).get(s.sid);
    const workspace={node,votes:enabled?votes(store,s.sid):undefined,scheduleGrant:enabled?access.scheduleGrant(device.id,s.sid,device.revision):undefined,scheduleStamp:enabled?scheduleStamp(store,s.sid):undefined,canBranch,approval,phoneModels,customTitle:title,listStamp:access.listStamp(device.id,s.rootSid),...phoneState(store,s.sid,enabled),preview:!!grant,originals:String(grant).startsWith('export:')};
    const next=JSON.stringify(workspace);
    if(next!==s.last){send({id,event:{sessionId:s.sid,workspace}});s.last=next;}
   }
   for(const event of store.sessionEvents(device.sid,s.after)){
    // Arguments are reviewed only in an authorized, short-lived workspace snapshot.
    if(event.event.payload.type==='tool.approval.requested')event.event.payload.arguments='';
    send({id,event});s.after=event.seq;
   }
  }
 }
 function connect(){
  if(!remote)return;
  const {ca,token}=remote;
  socket=new WebSocket(origin.replace(/^https:/,'wss:')+'/desktop',{ca,headers:{authorization:'Bearer '+token},handshakeTimeout:8000,maxPayload:320000});
  let alive=true;
  const heartbeat=setInterval(()=>{if(!alive)socket.terminate();alive=false;},30000);
  socket.on('ping',()=>{alive=true;});
  socket.on('message',raw=>{void Promise.resolve().then(()=>receive(JSON.parse(raw.toString()))).catch(()=>socket.terminate());});
  socket.on('error',()=>socket.terminate());
  socket.on('close',()=>{clearInterval(heartbeat);uploads.clear();streams.clear();if(!stopped)retry=setTimeout(connect,3000);});
 }
 connect();
 const timer=setInterval(pump,150);
 const notifications=provider?setInterval(push.poll,1000):undefined;
 return {
  receive,
  images:(run:string)=>uploads.images.forRun(store,run),
  model:(run:string)=>models.forRun(store,run),
  clearModels:()=>models.clear(),
  clearImages:()=>uploads.images.forget(),
  manage(action:string,sid:string,id:string){
   if(action==='undoRecent'){
    uploads.cancel(id);
    uploads.images.forget(id);
    for(const row of store.db.prepare('SELECT sid FROM phone_sessions WHERE device=? AND batch=1').all(id))
     models.clear(id,String(row.sid));
   }
   if(['workspaceOff','workOff','unshare','revoke'].includes(action)){uploads.cancel(id);uploads.images.forget(id);}
   const result=access.manage(action,sid,id);
   const revision=store.permission(sid).revision;
   if(id&&['workspaceOff','workOff','workOn','unshare','modelsOff','revoke'].includes(action))
    models.clear(id,action==='revoke'||action==='workspaceOff'?undefined:sid);
   const config=currentModel();
   if(action==='modelAdd'&&id&&config&&access.enabled(id,sid,revision))
    models.allow(id,sid,revision,config);
   for(const row of result.devices)row.sharedModels=models.list(String(row.id),sid,revision).map(m=>m.model);
   pump();
   return {...result,online:!stopped&&(!remote||socket.readyState===WebSocket.OPEN)};
  },
  stop(){uploads.images.forget();uploads.clear();clearInterval(notifications);stopped=true;clearInterval(timer);clearTimeout(retry);socket?.terminate();}
 };
}
