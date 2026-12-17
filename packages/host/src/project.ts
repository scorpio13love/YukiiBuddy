import {realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {workspace} from '../../builtin-tools/src/index.ts';
import {appendChange} from './changes.ts';
import type {Store} from './store.ts';

function identify(path:string,dbPath:string){
 try{
  if(!isAbsolute(path))throw Error();
  const root=realpathSync(path),stat=statSync(root,{bigint:true});
  const db=realpathSync(resolve(dbPath));
  const contains=(child:string)=>{const rel=relative(root,child);return rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);};
  if(!stat.isDirectory()||dirname(root)===root||contains(realpathSync(homedir()))||contains(db))throw Error();
  return {root,identity:[stat.dev,stat.ino,stat.birthtimeNs].join(':')};
 }catch{throw Error('PROJECT_UNAVAILABLE');}
}

export function projectRoot(store:Store,path:string,sid:string){
 const row=store.db.prepare('SELECT execution_node,project_root,project_identity FROM sessions WHERE id=?').get(sid);
 if(!row)throw Error('SESSION_NOT_FOUND');
 if(row.execution_node!==null)throw Error('PROJECT_UNAVAILABLE');
 if(!row.project_root)return workspace(path,sid);
 const {root,identity}=identify(String(row.project_root),path);
 if(root!==row.project_root||identity!==row.project_identity)throw Error('PROJECT_UNAVAILABLE');
 return root;
}

// Only the local Host picker supplies a directory. Never accept a client path.
export function changeProject(store:Store,path:string,sid:string,selected:string|null,expected:number){
 return store.transaction(()=>{
  const access=store.permission(sid);
  if(expected!==access.revision)throw Error('PERMISSION_CONFLICT');
  if(store.db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sid)?.execution_node)
    throw Error('PROJECT_UNAVAILABLE');
  const goal=store.goals.get(sid);
  if((goal&&!['complete','cleared'].includes(goal.status))||
   store.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND status IN ('queued','running','waiting_approval','cancelling')").get(sid)||
   (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shell_jobs'").get()&&
    store.db.prepare("SELECT 1 FROM shell_jobs WHERE session=? AND status IN ('starting','running','stopping')").get(sid)))throw Error('PROJECT_BUSY');
  const project=selected===null?null:identify(selected,path);
  const ready=store.db.prepare('SELECT ready_plan FROM sessions WHERE id=?').get(sid)?.ready_plan;
  if(ready)store.append(String(ready),{type:'plan.invalidated'});
  const permission=access.permission==='allow'?'auto':access.permission;
  store.db.prepare('UPDATE sessions SET ready_plan=NULL,project_root=?,project_identity=?,permission=?,permission_revision=permission_revision+1 WHERE id=?')
   .run(project?.root??null,project?.identity??null,permission,sid);
  const projectName=project?basename(project.root):null;
  appendChange(store.db,{type:'session.permission.changed',sessionId:sid,permission,revision:expected+1,projectName});
  appendChange(store.db,{type:'workspace.changed',sessionId:sid});
  return {...store.permission(sid),projectName};
 });
}
