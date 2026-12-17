import {extname,isAbsolute} from 'node:path';
import {statSync} from 'node:fs';
import {Files} from '../../packages/builtin-tools/src/index.ts';
import {projectRoot} from '../../packages/host/src/project.ts';
import type {Store} from '../../packages/host/src/store.ts';

// Never hand a renderer-supplied URL, executable or arbitrary path to Launch Services.
const documents=new Set('.txt .md .csv .tsv .json .pdf .docx .xlsx .pptx .png .jpg .jpeg .webp .gif .rtf'.split(' '));
export function nativeTarget(store:Store,db:string,sid:string,revision:number,path:string){
 if(store.permission(sid).revision!==revision)throw Error('STALE_PROJECT');
 const root=projectRoot(store,db,sid);
 if(path==='')return root;
 return projectDocument(root,path);
}
export function projectDocument(root:string,path:string){
 if(typeof path!=='string'||isAbsolute(path)||path.split('/').some(s=>!s||s==='..'||s==='.'||/\.(app|bundle|workflow|pkg)$/i.test(s)))throw Error('INVALID_PATH');
 const target=new Files(root).path(path),stat=statSync(target);
 if(!stat.isFile()||stat.mode&0o111||!documents.has(extname(target).toLowerCase()))throw Error('UNSUPPORTED_FILE');
 return target;
}

export function watchRuns(store:Store,send:(status:string,sid:string,event:number)=>void){
 // Start at the current tail. Reopening a window or replaying SSE cannot notify twice.
 let cursor=Number(store.db.prepare('SELECT max(rowid) AS n FROM session_events').get()?.n??0);
 const next=store.db.prepare("SELECT rowid,session_id,json_extract(body,'$.event.payload.status') AS status FROM session_events WHERE rowid>? AND rowid<=? AND json_extract(body,'$.event.payload.type')='run.status' ORDER BY rowid");
 return ()=>{
  const tail=Number(store.db.prepare('SELECT max(rowid) AS n FROM session_events').get()?.n??0);
  if(tail<=cursor)return;
  for(const row of next.all(cursor,tail))if(['waiting_approval','completed','failed'].includes(String(row.status)))send(String(row.status),String(row.session_id),Number(row.rowid));
  cursor=tail;
 };
}
