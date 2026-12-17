import {nodeFileLimit,nodeChunkSize} from '../../../packages/contracts/src/node-transfer.ts';
import type {Store} from '../../../packages/host/src/store.ts';
import {phoneFilePath} from '../../../packages/host/src/directory.ts';

type Row={key:string;label:string;text:string};
type Result={body?:unknown;image?:unknown;office?:unknown;truncated?:boolean};
type Part={offset:number;version:string};
export type NodePreview=(node:string,path:string,proof:string,part?:Part)=>Promise<unknown>;

// This index contains deliveries only. Directory search never walks the Gateway workspace.
export async function nodeFiles(store:Store,sid:string,node:string,revision:number,params:URLSearchParams,preview?:NodePreview,part?:Part){
  const db=store.db;
  const indexed=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='node_deliveries'").get();
  const base=` FROM node_deliveries d JOIN runs r ON r.id=d.run WHERE r.session_id=? AND d.node=?`;
  if(params.has('path')){
    const path=params.get('path')!;
    if(!indexed||!preview||!phoneFilePath(path)||params.get('preview')!=='1'||params.get('revision')!==String(revision))
      throw Error('PREVIEW_UNAVAILABLE');
    const current=()=>db.prepare('SELECT proof'+base+' AND d.path=? ORDER BY d.rowid DESC LIMIT 1').get(sid,node,path)?.proof;
    const proof=current();
    if(typeof proof!=='string')throw Error('PREVIEW_UNAVAILABLE');
    if(part&&(!Number.isSafeInteger(part.offset)||part.offset<0||part.offset>=nodeFileLimit||
      typeof part.version!=='string'||!(!part.offset&&!part.version||/^[a-f0-9]{64}$/.test(part.version))))
      throw Error('PREVIEW_UNAVAILABLE');
    const value=await preview(node,path,proof,part) as Result;
    if(store.permission(sid).revision!==revision||current()!==proof||
       db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sid)?.execution_node!==node)
      throw Error('PERMISSION_CONFLICT');
    if(part){
      const {chunk,size,version}=value as {chunk:string;size:number;version:string};
      if(typeof version!=='string'||!/^[a-f0-9]{64}$/.test(version)||(part.version&&version!==part.version)||
        !Number.isSafeInteger(size)||size<=part.offset||size>nodeFileLimit||typeof chunk!=='string'||
        Buffer.from(chunk,'base64').length!==Math.min(nodeChunkSize,size-part.offset))
        throw Error('PREVIEW_UNAVAILABLE');
      return {chunk,size,version};
    }
    const meta={path,remote:true,truncated:value?.truncated===true};
    if(typeof value?.body==='string')return {...meta,body:value.body};
    if(typeof value?.image==='string'&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(value.image))
      return {...meta,image:value.image};
    if(Array.isArray(value?.office)&&value.office.every((r:Row)=>typeof r?.key==='string'&&typeof r.label==='string'&&typeof r.text==='string')){
      const office=value.office.map(({key,label,text}:Row)=>({key,label,text}));
      return {...meta,office,body:office.map((r:Row)=>r.label+'\n'+r.text).join('\n\n')};
    }
    throw Error('PREVIEW_UNAVAILABLE');
  }
  const sort=params.get('sort');
  const order=sort==='name'?'d.path':sort==='size'?'d.size DESC':'MAX(d.rowid) DESC';
  const offset=Math.max(0,Math.floor(Number(params.get('offset'))||0));
  const limit=Math.min(500,Math.max(1,Math.floor(Number(params.get('limit'))||500)));
  const args=[sid,node,params.get('q')??''];
  const filter=base+' AND instr(lower(d.path),lower(?))';
  const total=indexed?Number(db.prepare('SELECT count(DISTINCT d.path) AS total'+filter).get(...args)?.total):0;
  const entries=total?db.prepare('SELECT d.path,d.size,MAX(d.rowid) AS latest'+filter+
    ' GROUP BY d.path ORDER BY '+order+',d.path LIMIT ? OFFSET ?').all(...args,limit,offset).map(({path,size})=>({path,size})):[];
  return {revision,remote:true,root:'',bound:false,picker:false,unavailable:false,entries,total,more:offset+limit<total,limited:false};
}
