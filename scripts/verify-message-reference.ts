import {createHostServer} from '../apps/api/src/server.ts';
import {createSessionProjection,applySessionEvent,readSessionEvents} from '../packages/client/src/session-stream.ts';
import {Store} from '../packages/host/src/store.ts';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir='.local/message-reference-'+Date.now();await mkdir(dir,{recursive:true,mode:0o700});
const token=randomBytes(32).toString('hex'),db=dir+'/host.sqlite',packs=dir+'/packs',host=createHostServer(db,token,{packDirectory:packs});
const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),90000);let worker;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=async(path,method='GET',body?)=>{const r=await fetch(base+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:abort.signal});assert.ok(r.ok);return r.status===204?null:r.json();};
 await api('/capabilities','POST',{id:'reference-fixture',version:'1.0.0',kind:'skill',title:'合成引用验证',instructions:'Use knowledge_search for the supplied question. End your final response with REF_OK_728.',dependencies:[{id:'knowledge',version:'1.0.0'}]});
 const {sessionId}=await api('/sessions','POST',{});
 await api(`/sessions/${sessionId}/knowledge`,'PUT',{source:'合成说明',kind:'document',text:'蓝鹊测试的预算是 728 元，此记录完全虚构。'});
 const [material]=await api(`/sessions/${sessionId}/knowledge`);
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_PACK_DIR:packs},stdio:'ignore'});
 const {runId}=await api(`/sessions/${sessionId}/turns`,'POST',{commandId:'reference-live',text:'查一下蓝鹊测试的预算，回复一句话。',references:[{id:'reference-fixture',version:'1.0.0'}],materials:[{scope:'session',source:material.source,revision:material.revision}]});
 async function collect(){const view=createSessionProjection(sessionId);const response=await fetch(base+`/sessions/${sessionId}/events`,{headers:{authorization:`Bearer ${token}`},signal:abort.signal});for await(const e of readSessionEvents(response.body!)){applySessionEvent(view,e);if(e.event.runId===runId&&e.event.payload.type==='run.status'&&['completed','failed'].includes(e.event.payload.status))return view;}throw new Error('STREAM_ENDED');}
 const [a,b]=await Promise.all([collect(),collect()]);assert.deepEqual(a,b);const run=a.runs[0];assert.equal(run.status,'completed');assert.equal(run.references[0].id,'reference-fixture');assert.equal(run.materials[0].source,material.source);
 const answer=run.blocks.filter(v=>v.kind==='text').map(v=>v.text).join('');assert.match(answer,/728/);assert.match(answer,/REF_OK_728/);assert.ok(run.blocks.some(v=>v.kind==='tool'&&v.name==='knowledge_search'&&v.status==='completed'));
 const store=new Store(db);try{const transcript=store.history(sessionId)[0];const first=transcript[0];assert.equal(first.role,'user');assert.match(first.content!,/skill_guidance/);assert.match(first.content!,/reference-fixture/);assert.match(first.content!,/reference_material/);assert.ok(first.content!.includes(material.body));assert.ok(!store.packages(sessionId).some(p=>p.id==='reference-fixture'));}finally{store.close();}
 const report={passed:true,totalTokens:run.usage,dualSubscribersEqual:true,referenceVisible:true,modelReceivedSkillGuidance:true,modelReceivedMaterialSnapshot:true,toolExecuted:true,sessionConfigUnchanged:true};
 await writeFile(dir+'/result.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
}catch{console.error('REFERENCE_LIVE_FAILED');process.exitCode=1;}
finally{clearTimeout(timeout);abort.abort();if(worker&&worker.exitCode===null){worker.kill('SIGTERM');const timer=setTimeout(()=>worker.kill('SIGKILL'),2000);await once(worker,'exit');clearTimeout(timer);}host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
