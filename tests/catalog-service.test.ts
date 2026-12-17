import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {Repository,digest} from '../packages/catalog/src/repository.ts';
import {CatalogClient} from '../packages/catalog/src/client.ts';
import {createCatalogServer} from '../apps/catalog-service/src/server.ts';
import {loadRegistry} from '../packages/capabilities/src/loader.ts';
const token='test-catalog-read-token-not-private';
const copy={title:'会议摘要',description:'把记录整理成摘要',category:'办公',audience:'日常办公人员',outcome:'清楚的摘要',publisher:'Fixture',examples:['整理这份会议记录。']};
const skill={id:'meeting-skill',version:'1.0.0',kind:'skill',instructions:'Summarize the supplied notes without invention.'};

test('release repository freezes versions, persists metadata, pages searches and withdraws downloads',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-repo-')),path=join(dir,'catalog.sqlite');let repo=new Repository(path);
 try{
  repo.publish(skill,copy);repo.publish(skill,copy);
  assert.throws(()=>repo.publish({...skill,instructions:'changed'},copy),/IMMUTABLE_RELEASE/);
  assert.throws(()=>repo.publish(skill,{...copy,title:'changed'}),/IMMUTABLE_RELEASE/);
  repo.publish({...skill,id:'another'}, {...copy,title:'营销文案',category:'内容'});
  assert.equal(repo.list({q:'会议'}).total,1);assert.equal(repo.list({category:'内容'}).total,1);
  assert.equal(repo.list({limit:1,offset:1}).items[0].id,skill.id);assert.throws(()=>repo.list({limit:101}),/INVALID_QUERY/);
  const detail=repo.detail(skill.id,skill.version);assert.equal(detail.sha256,digest(repo.body(skill.id,skill.version)));assert.equal('instructions' in detail,false);
  repo.close();repo=new Repository(path);assert.equal(repo.list().total,2);
  repo.withdraw(skill.id,skill.version);assert.equal(repo.list().total,1);assert.throws(()=>repo.body(skill.id,skill.version),/RELEASE_NOT_FOUND/);
 }finally{repo.close();await rm(dir,{recursive:true,force:true});}
});

test('independent catalogue installs a validated dependency graph and rejects corruption before local writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-distribution-')),path=join(dir,'catalog.sqlite'),packs=join(dir,'packs');
 const repo=new Repository(path);repo.publish(skill,copy);const bundle={id:'meeting-workbench',version:'1.0.0',kind:'workbench',dependencies:[{id:skill.id,version:skill.version}]};repo.publish(bundle,{...copy,title:'会议工作台'});
 const server=createCatalogServer(path,token);server.listen(0,'127.0.0.1');await once(server,'listening');const url=`http://127.0.0.1:${(server.address() as any).port}`;
 try{
  assert.equal((await fetch(url+'/items')).status,401);
  const client=new CatalogClient({url,token});assert.equal((await client.list('limit=1')).items.length,1);
  const installed=await client.install(bundle.id,bundle.version,packs);assert.deepEqual(installed.items.map(i=>i.status),['installed','installed']);
  assert.ok(loadRegistry([],packs).registry.resolve([{id:bundle.id,version:bundle.version}]).instructions.includes('Summarize'));
  assert.ok((await client.install(bundle.id,bundle.version,packs)).items.every(i=>i.status==='already_available'));
  // Corrupt stored bytes without changing the pinned metadata hash.
  repo.db.prepare('UPDATE releases SET body=? WHERE id=?').run(JSON.stringify({...skill,instructions:'tampered'}),skill.id);
  const fresh=join(dir,'fresh');await assert.rejects(client.install(bundle.id,bundle.version,fresh),/PACKAGE_INTEGRITY/);
  assert.equal(loadRegistry([],fresh).manifests.some(i=>i.id===bundle.id),false);
  repo.withdraw(bundle.id,bundle.version);await assert.rejects(client.detail(bundle.id,bundle.version),/CATALOG_UNAVAILABLE/);
  assert.ok(await readFile(join(packs,'meeting-workbench@1.0.0.json'),'utf8')); // Withdrawal does not erase local history.
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));repo.close();await rm(dir,{recursive:true,force:true});}
});

test('dependency cycles cannot become usable installs',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-badgraph-')),path=join(dir,'catalog.sqlite'),packs=join(dir,'packs');const repo=new Repository(path);
 repo.publish({...skill,dependencies:[{id:'meeting-skill',version:'1.0.0'}]},copy);
 const server=createCatalogServer(path,token);server.listen(0,'127.0.0.1');await once(server,'listening');const client=new CatalogClient({url:`http://127.0.0.1:${(server.address() as any).port}`,token});
 const before=loadRegistry([],packs).manifests;
 try{await assert.rejects(client.install(skill.id,skill.version,packs),/PACKAGE_CYCLE/);assert.deepEqual(loadRegistry([],packs).manifests,before);}
 finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));repo.close();await rm(dir,{recursive:true,force:true});}
});

test('Host discovery, collection, install and session binding are separate operations',async()=>{
 const {createHostServer}=await import('../apps/api/src/server.ts');
 const dir=await mkdtemp(join(tmpdir(),'buddy-host-market-')),path=join(dir,'catalog.sqlite');const repo=new Repository(path);repo.publish(skill,copy);
 const market=createCatalogServer(path,token);market.listen(0,'127.0.0.1');await once(market,'listening');
 const host=createHostServer(join(dir,'host.sqlite'),token,{packDirectory:join(dir,'packs'),catalog:{url:`http://127.0.0.1:${(market.address() as any).port}`,token}});host.listen(0,'127.0.0.1');await once(host,'listening');
 const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const api=(p:string,method='GET',body?:unknown)=>fetch(base+p,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 try{
  const before=await (await api('/catalog')).json();assert.equal(before.items[0].availability,'not_installed');
  const {sessionId}=await (await api('/sessions','POST',{})).json();
  assert.equal((await api('/catalog/collection','PUT',{id:skill.id,version:skill.version,added:true})).status,200);
  const collected=await (await api('/catalog')).json();assert.equal(collected.items[0].added,true);assert.equal(collected.items[0].availability,'not_installed');
  const packages=[{id:skill.id,version:skill.version}];assert.equal((await api(`/sessions/${sessionId}/config`,'PUT',{packages})).status,400);
  assert.equal((await api('/catalog/install','POST',packages[0])).status,200);
  assert.equal((await (await api('/catalog')).json()).items[0].availability,'ready');
  assert.equal((await api(`/sessions/${sessionId}/config`,'PUT',{packages})).status,200);
  repo.withdraw(skill.id,skill.version);assert.equal((await (await api('/catalog')).json()).items.length,0);
  assert.deepEqual((await (await api(`/sessions/${sessionId}/config`)).json()).packages,packages);
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));market.closeAllConnections();await new Promise<void>(r=>market.close(()=>r()));repo.close();await rm(dir,{recursive:true,force:true});}
});
