import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {sourceRevision} from '../packages/context/src/index.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {once} from 'node:events';
import {createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';

test('material snapshot is immutable, idempotent, private and turn-scoped',()=>{
 const store=new Store(':memory:');try{
 const sid=store.createSession(),body='Original synthetic material',ref={scope:'session' as const,source:'Brief',revision:sourceRevision('document',body)};
 let calls=0;const resolve=refs=>{calls++;return refs.map(r=>({...r,kind:'document',body}));};
 const id=store.create('material','Summarize',sid,[],undefined,[ref],resolve);
 assert.equal(store.create('material','Summarize',sid,[],undefined,[ref],()=>{throw Error('deleted');}),id);assert.equal(calls,1);
 assert.throws(()=>store.create('material','Summarize',sid,[],undefined,[]),/COMMAND_CONFLICT/);
 assert.equal(JSON.parse(store.claim()!.inputMaterials)[0].body,body);
 store.create('next','Next',sid);
 const row=store.db.prepare('SELECT input_materials FROM runs WHERE command_id=?').get('next');assert.equal(row!.input_materials,'[]');
 const a=createSessionProjection(sid),b=createSessionProjection(sid);
 for(const e of store.sessionEvents(sid,0)){applySessionEvent(a,e);applySessionEvent(b,e);}
 assert.deepEqual(a,b);assert.equal(a.runs[0].materials[0].source,'Brief');
 assert.ok(!JSON.stringify(store.sessionEvents(sid,0)).includes(body));
 }finally{store.close();}
});

test('Host rejects stale, missing, cross-session and oversized material references',async()=>{
 const token='material-fixture-not-private-token',host=createHostServer(':memory:',token);host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+(host.address() as any).port;
 const request=(path,method='GET',body?)=>fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 try{
 const {sessionId:sid}=await (await request('/sessions','POST',{})).json();
 const {sessionId:other}=await (await request('/sessions','POST',{})).json();
 const knowledge='/sessions/'+sid+'/knowledge',turn='/sessions/'+sid+'/turns';
 await request(knowledge,'PUT',{source:'Brief',kind:'document',text:'Original'});
 const [m]=await (await request(knowledge)).json(),ref={scope:'session',source:m.source,revision:m.revision};
 const send=(id,materials,path=turn)=>request(path,'POST',{commandId:id,text:'Summarize',materials});
 const accepted=await send('ok',[ref]);assert.equal(accepted.status,202);
 const {runId}=await accepted.json();
 await request(knowledge,'PUT',{source:'Brief',kind:'document',text:'Changed'});
 assert.equal((await send('ok',[ref])).status,202);
 const preview=await (await request('/sessions/'+sid+'/runs/'+runId+'/materials')).json();
 assert.equal(preview[0].body,'Original');
 assert.equal((await request('/sessions/'+other+'/runs/'+runId+'/materials')).status,404);
 const stale=await send('stale',[ref]);assert.equal(stale.status,409);assert.equal((await stale.json()).error,'MATERIAL_CHANGED');
 const cross=await send('cross',[ref],'/sessions/'+other+'/turns');assert.equal((await cross.json()).error,'MATERIAL_MISSING');
 assert.equal((await send('dup',[ref,ref])).status,400);
 await request(knowledge,'PUT',{source:'Large',kind:'document',text:'x'.repeat(16001)});
 const large=(await (await request(knowledge)).json()).find(m=>m.source==='Large');
 assert.equal((await (await send('large',[{scope:'session',source:large.source,revision:large.revision}])).json()).error,'MATERIAL_TOO_LARGE');
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});
