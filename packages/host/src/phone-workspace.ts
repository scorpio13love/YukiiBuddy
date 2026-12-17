import {editorial} from '../../catalog/src/index.ts';
import {phoneFilePath as safeFile} from './directory.ts';
import type {phoneSources} from './phone-sources.ts';
import type {PhoneImages} from './phone-images.ts';
import {imageModel} from '../../models/src/deepseek.ts';
import {currentModel} from '../../models/src/selection.ts';
import {ComposerSources} from './composer-sources.ts';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {Files} from '../../builtin-tools/src/index.ts';
import {projectRoot} from './project.ts';
import type {Store} from './store.ts';
import {loadRegistry} from '../../capabilities/src/loader.ts';
import {sourceRevision} from '../../context/src/index.ts';

export function phoneState(store:Store,sid:string,enabled:boolean){
  if(!enabled)return {enabled};
  const goal=store.goal(sid);
  return {enabled,defaultModel:currentModel()?.model,visualModel:imageModel(currentModel()),...store.mode(sid),plan:store.db.prepare('SELECT ready_plan FROM sessions WHERE id=?').get(sid)?.ready_plan,
    goalRevision:goal?.revision??0,goal:goal&&goal.status!=='cleared'?{text:goal.text,status:goal.status,turns:goal.turns}:null};
}

// Keep each reply below the relay limit. A changed file invalidates the transfer.
export async function phoneOriginal(store:Store,sid:string,{path,offset,version}:{path:string,offset:string,version:string},web?:string,revision?:number){
  const start=Number(offset);
  if(!safeFile(path)||!Number.isSafeInteger(start)||start<0)throw Error('INVALID_FILE');
  if(store.db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sid)?.execution_node){
    if(!web||!/^http:\/\/127\.0\.0\.1:\d+$/.test(web))throw Error('PROJECT_UNAVAILABLE');
    const response=await fetch(web+'/api/sessions/'+sid+'/files/original',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path,offset:start,version,revision}),
      redirect:'error',signal:AbortSignal.timeout(8000)
    });
    if(!response.ok)throw Error('FILE_CHANGED');
    return response.json();
  }
  const db=store.db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get();
  if(!db?.file)throw Error('PROJECT_UNAVAILABLE');
  const target=new Files(projectRoot(store,String(db.file),sid)).path(path);
  const file=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.nlink!==1||stat.size>8*1024*1024||start>=stat.size)throw Error('INVALID_FILE');
    const data=Buffer.alloc(stat.size);
    if((await file.read(data)).bytesRead!==stat.size)throw Error('FILE_CHANGED');
    const digest=createHash('sha256').update(data).digest('hex');
    if(start && version!==digest)throw Error('FILE_CHANGED');
    return {chunk:data.subarray(start,start+384*1024).toString('base64'),size:data.length,version:digest};
  }finally{await file.close();}
}

// Only the session's existing file preview endpoint is reachable here.
export async function phoneFiles(web:string,sid:string,revision:number,path?:string,{query='',sort='mtime',offset='0'}:{query?:string;sort?:string;offset?:string}={}){
  if(!web||!/^http:\/\/127\.0\.0\.1:\d+$/.test(web)||(path!==undefined&&!safeFile(path)))throw Error('INVALID_FILE');
  if(typeof query!=='string'||query.length>128||!['mtime','size','name'].includes(sort)||
     typeof offset!=='string'||!/^\d{1,5}$/.test(offset))throw Error('BAD_QUERY');
  const params=new URLSearchParams({revision:String(revision),sort,q:query,offset,phone:'1',limit:'100'});
  if(path!==undefined){params.set('path',path);params.set('preview','1');}
  const response=await fetch(web+'/api/sessions/'+sid+'/files?'+params,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('PREVIEW_UNAVAILABLE');
  const result=await response.json();
  if(result.unavailable)throw Error('PROJECT_UNAVAILABLE');
  if(path===undefined)return {
    truncated:!!result.more||!!result.limited,limited:!!result.limited,total:result.total,
    next:result.more?Number(offset)+100:undefined,
    files:result.entries.map((item:{path:string})=>item.path).filter(safeFile).slice(0,100)
  };
  if(result.image){
    if(result.image.length>1400000)throw Error('IMAGE_TOO_LARGE');
    return {image:result.image};
  }
  return {body:result.body.slice(0,16000),truncated:!!result.truncated||result.body.length>16000};
}

export function phoneWork(store:Store,sid:string,revision:number,device:string,b:any,images?:PhoneImages,phoneModel?:string,sources?:ReturnType<typeof phoneSources>){
  const action=b.action;
  if(action==='goalHistory'){
    const page=store.goalHistory(sid,b.before===undefined?undefined:Number(b.before));
    // Leave context, resource identifiers and original attachments on the desktop.
    const history=page.items.flatMap(({seq,goal})=>goal?[{
      id:seq,text:goal.text,status:goal.status,reason:goal.reason,turns:goal.turns,updatedAt:goal.updatedAt
    }]:[]);
    return {history,next:page.next};
  }
  if(action==='stop'){
    if(!store.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND id=? AND status IN ('running','queued','waiting_approval')").get(sid,b.run))throw Error('STALE_RUN');
    store.cancel(sid,b.run);
    return {};
  }
  if(action==='revisePlan')return {runId:store.executePlan(sid,b.run,Number(b.modeRevision),revision,'revise',b.markdown)};
  if(action==='goalPlan')return {goalId:store.executePlan(sid,b.run,Number(b.modeRevision),revision,'goal',undefined,Number(b.goalRevision))};
  if(action==='execute')return {runId:store.executePlan(sid,b.run,Number(b.modeRevision),revision)};
  if(action==='default'){store.setMode(sid,'default',Number(b.modeRevision));return {};}
  if(['pause','resume','clear'].includes(action)){
    store.goalCommand(sid,{action,expectedRevision:Number(b.goalRevision)},undefined,revision);
    return {};
  }
  const {registry,manifests}=loadRegistry();
  const skills=manifests.filter(m=>m.kind==='skill'||m.kind==='bundle').map(m=>({
    id:m.id,version:m.version,title:m.title||m.id
  }));
  if(action==='choices'){
    const rows=store.db.prepare('SELECT source,kind,body FROM knowledge WHERE scope=? ORDER BY rowid DESC LIMIT 100').all(sid);
    // Keep display metadata out of the references sent with a turn.
    const skillDetails=Object.fromEntries(manifests.filter(m=>m.kind==='skill'||m.kind==='bundle').map(m=>{
      const copy=editorial[m.id];
      return [m.id,{category:copy?.category,summary:copy?.outcome || m.description,example:copy?.examples[0]}];
    }));
    return {skills,skillDetails,materials:rows.filter(r=>r.kind!=='memory'&&String(r.body).length<=16000)
      .map(r=>({source:r.source,chars:String(r.body).length,revision:sourceRevision(String(r.kind),String(r.body))}))};
  }
  if(!['plan','goal','send'].includes(action)||typeof b.text!=='string'||!b.text.trim()||b.text.length>4096||
    /^\s*\/(computer|plan|ask|goal)\b/i.test(b.text)||typeof b.commandId!=="string"||!/^[-a-f0-9]{36}$/.test(b.commandId))throw Error('BAD_TURN');
  const refs=JSON.parse(b.refs??'[]');
  if(!Array.isArray(refs)||refs.length>8)throw Error('BAD_REFS');
  const references:typeof skills=[], materials:{scope:'session'|'attachment';source:string;revision:string}[]=[];
  const used=new Set<string>();
  let size=0;
  const snapshots=[];
  for(const r of refs){
    const name=r.id?'skill:'+r.id:'material:'+r.source;
    if(used.has(name))throw Error('DUPLICATE');
    used.add(name);
    if(r.id){
      const skill=skills.find(s=>s.id===r.id&&s.version===r.version);
      if(!skill)throw Error('SKILL_CHANGED');
      references.push(skill);
    }else if(r.scope==='conversation'){
      const item=sources?.resolve(r);
      if(!item||item.attachment.source!==r.source||item.attachment.revision!==r.revision||
         (size+=item.body.length)>32000)throw Error('MATERIAL_CHANGED');
      const ref={scope:'attachment' as const,source:r.source,revision:r.revision};
      materials.push(ref);
      snapshots.push({...ref,kind:'document',body:item.body});
    }else if(r.scope==='attachment'){
      if(typeof r.source!=='string'||!r.source.startsWith('文件 · ')||typeof r.revision!=='string')throw Error('BAD_ATTACHMENT');
      const frame=r.visual===true?images?.match(sid,device,revision,r.source,r.revision):undefined;
      const item=frame ? {kind:'phone-image',body:'此附件的图像随本轮模型请求提供。'} :
        new ComposerSources(store).get(sid,r.source,r.revision);
      if(!item||(size+=item.body.length)>32000)throw Error('MATERIAL_CHANGED');
      const ref={scope:'attachment' as const,source:r.source,revision:r.revision};
      materials.push(ref);
      snapshots.push({...ref,...item});
    }else{
      const row=store.db.prepare('SELECT kind,body FROM knowledge WHERE scope=? AND source=?').get(sid,r.source);
      if(!row||row.kind==='memory'||sourceRevision(String(row.kind),String(row.body))!==r.revision||
        String(row.body).length>16000||(size+=String(row.body).length)>32000)throw Error('MATERIAL_CHANGED');
      const ref={scope:'session' as const,source:r.source,revision:r.revision};
      materials.push(ref);
      snapshots.push({...ref,kind:String(row.kind),body:String(row.body)});
    }
  }
  if(action==='goal'){
    if(store.mode(sid).mode!=='default'||store.mode(sid).revision!==Number(b.modeRevision)||store.goal(sid)?.status==='active')throw Error('MODE_CONFLICT');
    const packages=store.packages(sid);
    for(const {id,version} of references)if(!packages.some(p=>p.id===id&&p.version===version))packages.push({id,version});
    const resolved=registry.resolve(packages);
    store.goalCommand(sid,{action:'create',expectedRevision:Number(b.goalRevision),text:b.text},{
      references,materials:snapshots,layout:[],packages,manifests:manifests.filter(m=>resolved.packages.includes(m.id+'@'+m.version))
    },revision);
    return {};
  }
  const runId=store.create('phone:'+device+':'+b.commandId,action==='plan'?'/plan '+b.text:b.text,
    sid,references,roots=>registry.resolve(roots),materials,()=>snapshots,[],Number(b.modeRevision),revision,phoneModel);
  return {runId};
}

// SSE carries only a change fingerprint. Load visible text on demand.
const scheduledRuns = `FROM schedules s LEFT JOIN runs r ON r.id=s.lastRun AND r.session_id=s.sessionId
  WHERE s.sessionId=? AND s.status!='cancelled'`;

export function scheduleStamp(store:Store,sid:string){
  const rows=store.db.prepare(`SELECT s.id,s.revision,r.status ${scheduledRuns} ORDER BY s.rowid`).all(sid);
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function phoneSchedules(store:Store,sid:string,offset='0',stamp?:string){
  // A state change can move rows across pages. Never combine two orderings.
  if(typeof offset!=='string'||!/^\d{1,9}$/.test(offset))throw Error('BAD_OFFSET');
  if(Number(offset)>0 && stamp!==scheduleStamp(store,sid))throw Error('STALE_PAGE');
  const rows=store.db.prepare(`SELECT s.id,s.revision,substr(s.source,1,160) AS title,s.status,
    CASE WHEN s.status='active' THEN s.nextAt END AS nextAt,r.id AS run,r.status AS outcome
    ${scheduledRuns} ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
    s.nextAt,s.rowid DESC LIMIT 51 OFFSET ?`).all(sid,Number(offset));
  const chunks=store.db.prepare(`SELECT json_extract(body,'$.payload.text') AS text FROM events
    WHERE run_id=? AND json_extract(body,'$.payload.type')='message.delta' ORDER BY seq`);
  const tasks=rows.slice(0,50).map(({run,...task})=>{
    let result='';
    if(run && task.outcome==='completed'){
      for(const part of chunks.iterate(run)){
        result+=String(part.text);
        if(result.length>240){result=result.slice(0,240)+'…';break;}
      }
    }
    return {...task,run,result};
  });
  return {tasks,truncated:rows.length>50,...(rows.length>50?{next:Number(offset)+50}:{})};
}
