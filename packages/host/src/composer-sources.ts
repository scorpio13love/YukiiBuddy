import {sourceRevision} from '../../context/src/index.ts';
import type {Store} from './store.ts';
import type {ChatMessage} from '../../contracts/src/index.ts';

// Explicit references are isolated from memory and automatic knowledge retrieval.
export class ComposerSources{
 readonly store:Store;
 constructor(store:Store){
  this.store=store;
  store.db.exec(`CREATE TABLE IF NOT EXISTS session_imports(
    sid TEXT NOT NULL,source TEXT NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(sid,source,revision))`);
 }
 get(sid:string,source:string,revision:string){
  return this.store.db.prepare("SELECT 'document' AS kind,body FROM session_imports WHERE sid=? AND source=? AND revision=?")
   .get(sid,source,revision) as {kind:string;body:string}|undefined;
 }
 list(sid:string,group:string,query:string){
  const db=this.store.db;
  if(query.length>128)throw Error('INVALID_SEARCH');
  if(group==='imports')return db.prepare(`SELECT source,revision,length(body) AS chars FROM session_imports
    WHERE sid=? AND instr(lower(source),lower(?)) ORDER BY rowid DESC LIMIT 50`).all(sid,query);
  if(group==='history')return db.prepare(`SELECT s.id,coalesce(s.custom_title,substr(r.input,1,40)) AS title,s.archived
    FROM sessions s JOIN runs r ON r.rowid=(SELECT min(rowid) FROM runs WHERE session_id=s.id)
    WHERE s.id<>? AND EXISTS(SELECT 1 FROM runs x JOIN transcripts t ON t.run_id=x.id WHERE x.session_id=s.id AND x.status='completed')
    AND instr(lower(coalesce(s.custom_title,substr(r.input,1,40))),lower(?))
    ORDER BY s.rowid DESC LIMIT 50`).all(sid,query);
  if(group==='artifacts')return db.prepare(`SELECT r.id,substr(r.input,1,60) AS title,s.custom_title AS sessionTitle
    FROM runs r JOIN sessions s ON s.id=r.session_id JOIN transcripts t ON t.run_id=r.id
    WHERE r.status='completed' AND json_extract(t.body,'$[#-1].role')='assistant'
    AND length(trim(json_extract(t.body,'$[#-1].content')))>0
    AND (instr(lower(r.input),lower(?)) OR instr(lower(s.custom_title),lower(?)) OR instr(lower(json_extract(t.body,'$[#-1].content')),lower(?)))
    ORDER BY r.rowid DESC LIMIT 50`).all(query,query,query);
  throw Error('INVALID_SOURCE');
 }
 private resolve(item:any){
  const db=this.store.db;
  if(item?.type==='file'){
   if(typeof item.name!=='string'||!item.name.trim()||item.name.length>200||/[\\/\x00-\x1f]/.test(item.name)||item.name.startsWith('.'))throw Error('INVALID_SOURCE');
   return {source:(item.folder?'文件夹 · ':'文件 · ')+item.name,body:item.body};
  }
  if(typeof item?.id!=='string')throw Error('INVALID_SOURCE');
  if(item.type==='artifacts'){
   const row=db.prepare(`SELECT r.input,json_extract(t.body,'$[#-1].content') AS reply FROM runs r JOIN transcripts t ON t.run_id=r.id
    WHERE r.id=? AND r.status='completed' AND json_extract(t.body,'$[#-1].role')='assistant'`).get(item.id);
   if(!row)throw Error('MATERIAL_MISSING');
   return {source:'作品 · '+String(row.input).slice(0,60),body:row.reply};
  }
  if(item.type!=='history')throw Error('INVALID_SOURCE');
  const session=db.prepare(`SELECT coalesce(custom_title,(SELECT substr(input,1,40) FROM runs WHERE session_id=s.id ORDER BY rowid LIMIT 1)) AS title FROM sessions s WHERE id=?`).get(item.id);
  if(!session)throw Error('MATERIAL_MISSING');
  const turns:string[]=[];
  for(const row of db.prepare(`SELECT r.input,t.body FROM runs r JOIN transcripts t ON t.run_id=r.id
    WHERE r.session_id=? AND r.status='completed' ORDER BY r.rowid DESC LIMIT 21`).iterate(item.id)){
   const messages:ChatMessage[]=JSON.parse(String(row.body));
   const reply=messages.filter(m=>m.role==='assistant'&&m.content).map(m=>m.content).join('\n');
   const turn='用户：'+row.input+'\n助手：'+reply;
   if(turns.length===20||turn.length+turns.join('\n\n').length>15900){
    turns.unshift('【仅保留近期完整轮次，较早内容已省略】');break;
   }
   turns.unshift(turn);
  }
  if(!turns.length||turns.length===1&&turns[0].startsWith('【'))throw Error('MATERIAL_TOO_LARGE');
  return {source:'对话 · '+session.title,body:turns.join('\n\n')};
 }
 save(sid:string,items:any[]){
  if(!Array.isArray(items)||!items.length||items.length>8)throw Error('INVALID_MATERIALS');
  return this.store.transaction(()=>{
   let size=0;
   const seen=new Set<string>();
   return items.map(item=>{
    const {source,body}=this.resolve(item);
    if(typeof body!=='string'||!body.trim()||body.includes('\0')||seen.has(source))throw Error('INVALID_SOURCE');
    seen.add(source);
    size+=body.length;
    if(body.length>16000||size>32000)throw Error('MATERIAL_TOO_LARGE');
    const revision=sourceRevision('document',body);
    this.store.db.prepare('INSERT OR IGNORE INTO session_imports VALUES(?,?,?,?)').run(sid,source,revision,body);
    return {scope:'attachment',source,revision,chars:body.length};
   });
  });
 }
}
