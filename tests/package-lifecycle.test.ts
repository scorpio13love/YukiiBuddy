import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/host/src/store.ts';
import {Catalog} from '../packages/catalog/src/index.ts';
import {PackageLifecycle} from '../packages/catalog/src/lifecycle.ts';
import {importManifest,loadRegistry} from '../packages/capabilities/src/loader.ts';
import {changesAfter} from '../packages/host/src/changes.ts';

test('immutable upgrade and rollback preserve queued roots; uninstall protects bindings and supports restore',()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-lifecycle-')),store=new Store(':memory:');
 try{
  new Catalog(store.db,dir);const manager=new PackageLifecycle(store,dir),sid=store.createSession();
  const one={id:'sample',version:'1.0.0'},two={id:'sample',version:'2.0.0'};
  importManifest({...one,kind:'skill',instructions:'version one'},dir);importManifest({...two,kind:'skill',instructions:'version two'},dir);
  store.setPackages(sid,[one]);const run=store.create('lifecycle-command','hello',sid);
  store.setPackages(sid,[two],store.configRevision(sid));
  assert.deepEqual(JSON.parse(String(store.db.prepare('SELECT packages FROM runs WHERE id=?').get(run)!.packages)),[one]);
  assert.equal(manager.remove(one.id,one.version).removed,false);
  assert.equal(manager.remove(two.id,two.version).removed,false);
  store.setPackages(sid,[one],store.configRevision(sid));assert.equal(manager.remove(two.id,two.version).removed,true);
  assert.equal(manager.removed().length,1);assert.equal(loadRegistry([],dir).manifests.some(m=>m.version==='2.0.0'),false);
  manager.restore(two.id,two.version);assert.equal(manager.removed().length,0);
  assert.equal(loadRegistry([],dir).registry.resolve([two]).instructions,'version two');
  assert.throws(()=>manager.restore(two.id,two.version),/PACKAGE_EXISTS/);
  assert.ok(changesAfter(store.db,0).filter(c=>c.type==='catalog.changed').length>=2);
  assert.equal(manager.remove('briefing','1.0.0').removed,false);
  assert.throws(()=>manager.remove('../outside','1.0.0'),/INVALID_MANIFEST/);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('dependency uninstall and restore validate the complete graph',()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-lifecycle-')),store=new Store(':memory:');
 try{
  new Catalog(store.db,dir);const manager=new PackageLifecycle(store,dir);
  importManifest({id:'dep',version:'1.0.0',kind:'skill'},dir);
  importManifest({id:'parent',version:'1.0.0',kind:'bundle',dependencies:[{id:'dep',version:'1.0.0'}]},dir);
  assert.equal(manager.remove('dep','1.0.0').removed,false);
  assert.equal(manager.remove('parent','1.0.0').removed,true);
  assert.equal(manager.remove('dep','1.0.0').removed,true);
  assert.throws(()=>manager.restore('parent','1.0.0'),/PACKAGE_MISSING/);
  manager.restore('dep','1.0.0');manager.restore('parent','1.0.0');
  assert.equal(manager.removed().length,0);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('authenticated lifecycle API lists, removes and restores releases without exposing prompts',async()=>{
 const {createHostServer}=await import('../apps/api/src/server.ts');const {once}=await import('node:events');
 const dir=mkdtempSync(join(tmpdir(),'buddy-lifecycle-api-')),token='lifecycle-synthetic-test-token';
 importManifest({id:'sample',version:'1.0.0',kind:'skill',instructions:'private package prompt'},dir);
 const server=createHostServer(':memory:',token,{packDirectory:dir});server.listen(0,'127.0.0.1');await once(server,'listening');
 const base=`http://127.0.0.1:${(server.address() as any).port}`,headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
 try{
  assert.equal((await fetch(base+'/catalog/installed')).status,401);
  const initial=await (await fetch(base+'/catalog/installed',{headers})).json();assert.equal(JSON.stringify(initial).includes('private package prompt'),false);
  const body=JSON.stringify({id:'sample',version:'1.0.0'});
  assert.equal((await (await fetch(base+'/catalog/uninstall',{method:'POST',headers,body})).json()).removed,true);
  const removed=await (await fetch(base+'/catalog/installed',{headers})).json();assert.equal(removed.removed.length,1);
  assert.equal((await (await fetch(base+'/catalog/restore',{method:'POST',headers,body})).json()).restored,true);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});

test('two SSE subscribers replay catalog lifecycle and version changes; stale switches cannot overwrite',async()=>{
 const {createHostServer}=await import('../apps/api/src/server.ts');const {once}=await import('node:events');
 const {readSessionEvents,applyHostChange}=await import('../packages/client/src/session-stream.ts');
 const dir=mkdtempSync(join(tmpdir(),'buddy-lifecycle-sse-')),token='synthetic-lifecycle-sse-token';
 for(const version of ['1.0.0','2.0.0'])importManifest({id:'sample',version,kind:'skill'},dir);
 const server=createHostServer(':memory:',token,{packDirectory:dir});server.listen(0,'127.0.0.1');await once(server,'listening');
 const base=`http://127.0.0.1:${(server.address() as any).port}`,headers={authorization:`Bearer ${token}`,'content-type':'application/json'},aborts:AbortController[]=[];
 const api=(path:string,method='GET',body?:any)=>fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const open=async(after=0)=>{const abort=new AbortController();aborts.push(abort);const r=await fetch(base+'/catalog/events?after='+after,{headers,signal:abort.signal});return readSessionEvents(r.body!)[Symbol.asyncIterator]();};
 try{
  const {sessionId}=await (await api('/sessions','POST',{})).json(),a=await open(),b=await open(),view={seq:0};
  async function nextPair(action:()=>Promise<any>,types:string[]){const pending=a.next();await action();for(let i=0;i<types.length;i++){const left=(await (i? a.next():pending)).value,right=(await b.next()).value;assert.deepEqual(left,right);assert.equal(left.type,types[i]);assert.equal(applyHostChange(view,left),true);}}
  const configPath=`/sessions/${sessionId}/config`;
  await nextPair(()=>api(configPath,'PUT',{packages:[{id:'sample',version:'2.0.0'}],expectedRevision:0}),['session.config.changed']);
  assert.equal((await api(configPath,'PUT',{packages:[],expectedRevision:0})).status,409);
  await nextPair(()=>api('/catalog/uninstall','POST',{id:'sample',version:'1.0.0'}),['collection.changed','catalog.changed']);
  await nextPair(()=>api('/catalog/restore','POST',{id:'sample',version:'1.0.0'}),['catalog.changed']);
  await nextPair(()=>api(configPath,'PUT',{packages:[{id:'sample',version:'1.0.0'}],expectedRevision:1}),['session.config.changed']);
  const snapshot=await (await api('/catalog/installed?session='+sessionId)).json();assert.equal(snapshot.config.packages[0].version,'1.0.0');assert.equal(snapshot.config.revision,2);
  const resumed=await open(3);assert.equal((await resumed.next()).value.type,'catalog.changed');assert.equal((await resumed.next()).value.type,'session.config.changed');
 }finally{aborts.forEach(a=>a.abort());server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
