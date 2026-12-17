import {sourceRevision} from '../../context/src/index.ts';
import type {Store} from './store.ts';

type Conversation = {id:string;title:string};
type Target = {originID:string;replyID?:string};
type Source = Target & {label:string};

// Resolve only displayed text. Transcripts may include model prompts and tool results.
export function phoneSources(store:Store, destination:string, shared:()=>Conversation[]){
  const db=store.db;
  const visibleRuns=`SELECT r.id,r.session_id,r.rowid AS position,
    (SELECT json_extract(u.body,'$.payload.text') FROM events u WHERE u.run_id=r.id
      AND json_extract(u.body,'$.payload.type')='message.user' ORDER BY u.seq LIMIT 1) AS input
    FROM runs r WHERE r.status='completed'`;
  function list(kind:string,query:string){
    if(typeof query!=='string'||query.length>128||!['history','replies'].includes(kind))throw Error('BAD_QUERY');
    const allowed=shared();
    const ids=JSON.stringify(allowed.map(s=>s.id));
    const matchingTitles=allowed.filter(s=>s.title.toLowerCase().includes(query.toLowerCase())).map(s=>s.id);
    const rows=db.prepare(`SELECT r.id,r.session_id,substr(r.input,1,60) AS label FROM (${visibleRuns}) r
      WHERE r.session_id IN (SELECT value FROM json_each(?)) AND r.input IS NOT NULL
      AND EXISTS (SELECT 1 FROM events e WHERE e.run_id=r.id AND json_extract(e.body,'$.payload.type')='message.delta')
      AND (?='' OR r.session_id IN (SELECT value FROM json_each(?)) OR instr(lower(r.input),lower(?)) OR EXISTS (
        SELECT 1 FROM events e WHERE e.run_id=r.id AND json_extract(e.body,'$.payload.type')='message.delta'
        GROUP BY e.run_id HAVING instr(lower(group_concat(json_extract(e.body,'$.payload.text'),'' ORDER BY e.seq)),lower(?))))
      ORDER BY r.position DESC`);
    const sources:Source[]=[];
    const titles=new Map(allowed.map(s=>[s.id,s.title]));
    const seen=new Set<string>();
    for(const row of rows.iterate(ids,query,JSON.stringify(matchingTitles),query,query)){
      const originID=String(row.session_id);
      if(kind==='history'){
        if(originID===destination||seen.has(originID))continue;
        seen.add(originID);
        sources.push({originID,label:titles.get(originID)!});
      }else sources.push({originID,replyID:String(row.id),label:String(row.label)});
      if(sources.length===51)break;
    }
    return {sources:sources.slice(0,50),truncated:sources.length>50};
  }

  function resolve({originID,replyID}:Target){
    const origin=shared().find(s=>s.id===originID);
    if(!origin || (!replyID&&originID===destination) || (replyID!==undefined&&typeof replyID!=='string'))
      throw Error('SOURCE_UNAVAILABLE');
    const rows=db.prepare(`SELECT id,input FROM (${visibleRuns}) WHERE session_id=? AND input IS NOT NULL
      AND (? IS NULL OR id=?) ORDER BY position DESC LIMIT 21`).all(originID,replyID??null,replyID??null);
    const chunks=db.prepare(`SELECT json_extract(body,'$.payload.text') AS text FROM events
      WHERE run_id=? AND json_extract(body,'$.payload.type')='message.delta' ORDER BY seq`);
    let body='',source='对话 · '+origin.title;
    const skipped='【仅保留近期完整轮次，较早内容已省略】\n';
    for(const [index,row] of rows.entries()){
      let answer='';
      for(const part of chunks.iterate(row.id)){
        answer+=String(part.text);
        if(answer.length>16000)break;
      }
      if(replyID){
        source='作品 · '+String(row.input).slice(0,60);
        body=answer;
        break;
      }
      if(!answer.trim())continue;
      const turn='用户：'+row.input+'\n助手：'+answer;
      if(body.length+turn.length+2>15900||index===20){
        if(!body)throw Error('SOURCE_TOO_LARGE');
        body=skipped+body;
        break;
      }
      body=turn+(body?'\n\n'+body:'');
    }
    if(!body.trim()||body.length>16000)throw Error('SOURCE_UNAVAILABLE');
    const attachment={scope:'conversation',originID,replyID,source,revision:sourceRevision('document',body),chars:body.length};
    return {attachment,body};
  }
  return {list,resolve};
}
