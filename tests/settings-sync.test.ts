import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Store} from '../packages/host/src/store.ts';
import {Catalog} from '../packages/catalog/src/index.ts';
import {changesAfter} from '../packages/host/src/changes.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {applyHostChange,readSessionEvents} from '../packages/client/src/session-stream.ts';

test('settings and change log commit together, preserve queued configuration and survive reopen',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-settings-')),path=join(dir,'host.sqlite');let store=new Store(path);
 try{
  const sid=store.createSession(),initial=store.packages(sid),run=store.create('queued-before-change','hello',sid);
  store.setPackages(sid,[],0);assert.equal(store.configRevision(sid),1);
  assert.deepEqual(JSON.parse(store.db.prepare('SELECT packages FROM runs WHERE id=?').get(run)!.packages as string),initial);
  assert.throws(()=>store.setPackages(sid,initial,0),/CONFIG_CONFLICT/);
  assert.equal(changesAfter(store.db,0).length,2);
  const catalog=new Catalog(store.db,join(dir,'packs'));
  catalog.remember('briefing','1.0.0',true);catalog.remember('briefing','1.0.0',true);
  assert.equal(changesAfter(store.db,0).length,3);
  // A failed event insert rolls back the accompanying state write.
  store.db.exec("CREATE TRIGGER fail_settings BEFORE INSERT ON host_changes BEGIN SELECT RAISE(ABORT,'fixture-failure'); END");
  assert.throws(()=>catalog.remember('briefing','1.0.0',false),/fixture-failure/);assert.equal(catalog.isAdded('briefing','1.0.0'),true);
  assert.throws(()=>store.setPackages(sid,initial,1),/fixture-failure/);assert.equal(store.configRevision(sid),1);assert.deepEqual(store.packages(sid),[]);
  store.db.exec('DROP TRIGGER fail_settings');store.close();store=new Store(path);
  assert.deepEqual(changesAfter(store.db,0).map(e=>[e.seq,e.type]),[[1,'session.list.changed'],[2,'session.config.changed'],[3,'collection.changed']]);
  assert.equal(store.configRevision(sid),1);
 }finally{store.close();await rm(dir,{recursive:true,force:true});}
});

test('two settings SSE clients converge, resume after cursor and reject stale API revisions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-settings-sse-')),path=join(dir,'host.sqlite'),token='settings-fixture-token-not-private';
 const host=createHostServer(path,token,{packDirectory:join(dir,'packs')});host.listen(0,'127.0.0.1');await once(host,'listening');
 const base=`http://127.0.0.1:${(host.address() as any).port}`,headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
 const api=(p:string,method='GET',body?:unknown)=>fetch(base+p,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const aborts:AbortController[]=[];
 async function open(after=0){const abort=new AbortController();aborts.push(abort);const response=await fetch(base+'/catalog/events?after='+after,{headers,signal:abort.signal});return readSessionEvents(response.body!)[Symbol.asyncIterator]();}
 try{
  const {sessionId}=await (await api('/sessions','POST',{})).json();const a=await open(),b=await open();
  const nextA=a.next(),nextB=b.next();
  assert.equal((await api('/catalog/collection','PUT',{id:'briefing',version:'1.0.0',added:true})).status,200);
  const firstA=(await nextA).value,firstB=(await nextB).value;assert.deepEqual(firstA,firstB);assert.equal(firstA.seq,1);
  const nextConfigA=a.next(),nextConfigB=b.next();
  assert.equal((await api(`/sessions/${sessionId}/config`,'PUT',{packages:[],expectedRevision:0})).status,200);
  assert.deepEqual((await nextConfigA).value,(await nextConfigB).value);
  assert.equal((await api(`/sessions/${sessionId}/config`,'PUT',{packages:[{id:'knowledge',version:'1.0.0'}],expectedRevision:0})).status,409);
  const resumed=await open(1);const change=(await resumed.next()).value;assert.equal(change.seq,2);assert.equal(change.sessionId,sessionId);
  const view={seq:0};assert.equal(applyHostChange(view,firstA),true);assert.equal(applyHostChange(view,firstA),false);assert.equal(applyHostChange(view,change),true);
  assert.throws(()=>applyHostChange(view,{...change,seq:4}),/REPLAY_REQUIRED/);
  assert.equal((await (await api(`/sessions/${sessionId}/config`)).json()).revision,1);
 }finally{aborts.forEach(a=>a.abort());host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));await rm(dir,{recursive:true,force:true});}
});

test('a single session SSE multiplexes settings with independent resumable cursors',async()=>{
 const {subscribeSession,createSessionProjection}=await import('../packages/client/src/session-stream.ts');
 const host=createHostServer(':memory:','multiplex-fixture-token-not-private');host.listen(0,'127.0.0.1');await once(host,'listening');
 const base=`http://127.0.0.1:${(host.address() as any).port}`,headers={authorization:'Bearer multiplex-fixture-token-not-private','content-type':'application/json'};
 const api=(p:string,method='GET',body?:unknown)=>fetch(base+p,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const abort=new AbortController();
 try{
  const {sessionId}=await (await api('/sessions','POST',{})).json();
  await api(`/sessions/${sessionId}/turns`,'POST',{text:'fixture',commandId:'multiplex-run'});
  await api(`/sessions/${sessionId}/config`,'PUT',{packages:[],expectedRevision:0});
  const view=createSessionProjection(sessionId),settings={seq:0};let settingsCalls=0,requests=0;
  const timeout=setTimeout(()=>abort.abort(),3000);
  await subscribeSession({url:base+`/sessions/${sessionId}/events`,view,signal:abort.signal,fetcher:(url,options)=>{requests++;return fetch(url,{...options,headers});},settings:{view:settings,onEvent:e=>{settingsCalls++;if(e.type==='session.config.changed')abort.abort();}}});
  clearTimeout(timeout);assert.equal(requests,1);assert.equal(settingsCalls,2);assert.equal(settings.seq,2);assert.equal(view.seq,2);assert.equal(view.runs.length,1);
  const resumed=new AbortController();const r=await fetch(base+`/sessions/${sessionId}/events?after=2&settings=1&changesAfter=2`,{headers,signal:resumed.signal});
  const iterator=readSessionEvents(r.body!)[Symbol.asyncIterator](),next=iterator.next();
  await api('/catalog/collection','PUT',{id:'briefing',version:'1.0.0',added:true});
  assert.equal((await next).value.change.seq,3);resumed.abort();
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});
