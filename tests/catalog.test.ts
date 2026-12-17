import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Catalog} from '../packages/catalog/src/index.ts';
import {Store} from '../packages/host/src/store.ts';

const bundled=['briefing','knowledge','list-cleanup','office-docx','office-pptx','office-workbench','office-xlsx'];

test('catalog presentation excludes executable prompts; personal collection persists separately from session bindings',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-catalog-')),path=join(dir,'host.sqlite');
 let store=new Store(path);
 try{
  const catalog=new Catalog(store.db,join(dir,'packs')),id=store.createSession(),before=store.packages(id);
  const items=catalog.list();assert.deepEqual(items.map(i=>i.id).sort(),bundled);
  assert.ok(items.every(i=>!('instructions' in i)&&!('toolRefs' in i)&&i.examples.length>0));
  const skill=items.find(i=>i.id==='briefing')!;assert.equal(skill.added,false);
  catalog.collect(skill.id,skill.version,true);catalog.collect(skill.id,skill.version,true);
  assert.deepEqual(store.packages(id),before);assert.equal(catalog.list().filter(i=>i.added).length,1);
  assert.throws(()=>catalog.collect('unknown','1.0.0',true),/PACKAGE_MISSING/);
  store.close();store=new Store(path);
  const reopened=new Catalog(store.db,join(dir,'packs'));assert.equal(reopened.list().find(i=>i.id==='briefing')?.added,true);
  reopened.collect('briefing','1.0.0',false);assert.equal(reopened.list().filter(i=>i.added).length,0);
  assert.deepEqual(store.packages(id),before);
 }finally{store.close();await rm(dir,{recursive:true,force:true});}
});

test('catalog endpoint persists a collection through the authenticated UI gateway',async()=>{
 const {createHostServer}=await import('../apps/api/src/server.ts');
 const {createWebServer}=await import('../apps/web/server.mjs');
 const {once}=await import('node:events');
 const token='catalog-fixture-token-not-a-secret';
 const host=createHostServer(':memory:',token,{packDirectory:'/nonexistent-buddy-pack-directory'});
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const web=createWebServer({hostURL:`http://127.0.0.1:${(host.address() as any).port}`,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 const base=`http://127.0.0.1:${(web.address() as any).port}/api/catalog`;
 try{
  const stale=await fetch(`http://127.0.0.1:${(host.address() as any).port}/runs`,{
   method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
   body:JSON.stringify({commandId:'stale',text:'草稿',references:[{id:'gone',version:'1.0.0'}]})
  });
  assert.equal(stale.status,400);
  assert.deepEqual(await stale.json(),{error:'REFERENCE_UNAVAILABLE'});
  const initial=await (await fetch(base)).json();assert.deepEqual(initial.items.map(i=>i.id).sort(),bundled);
  assert.equal(JSON.stringify(initial).includes('instructions'),false);
  const response=await fetch(base+'/collection',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({id:'briefing',version:'1.0.0',added:true})});
  assert.equal(response.status,200);
  assert.equal((await (await fetch(base)).json()).items.find(i=>i.id==='briefing').added,true);
  assert.equal((await fetch(base+'/collection',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({id:'briefing',version:'1.0.0',added:'yes'})})).status,400);
 }finally{web.closeAllConnections();await new Promise<void>(r=>web.close(()=>r()));host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});

test('local catalog checks dependencies per version including transitive gaps',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'catalog-deps-'));
 const store=new Store(':memory:');
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 const {writeFile}=await import('node:fs/promises');
 const {capabilityEntry}=await import('../apps/web/src/composer/composer-document.ts');
 for(const [id,version,dep] of [['suite','1.0.0','part'],['suite','2.0.0',''],['part','1.0.0','missing']]){
  await writeFile(join(dir,id+'@'+version+'.json'),JSON.stringify({id,version,title:'周报',kind:'skill',dependencies:dep?[{id:dep,version:'1.0.0'}]:[]}));
 }
 const entries=new Catalog(store.db,dir).list().filter(p=>p.id==='suite').map(capabilityEntry);
 assert.equal(entries.length,2);
 assert.equal(entries[0].disabled,true);
 assert.match(entries[0].reason,/配套能力/);
 assert.equal(entries[1].disabled,false);
 assert.match(entries[1].description,/2\.0\.0/);
});
