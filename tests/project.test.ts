import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {Store} from '../packages/host/src/store.ts';
import {changeProject,projectRoot} from '../packages/host/src/project.ts';
import {createHostServer} from '../apps/api/src/server.ts';

function fixture(t){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'project-test-')));
 const path=join(dir,'host.sqlite'),root=join(dir,'Example');
 mkdirSync(root);
 const store=new Store(path),sid=store.createSession();
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 return {store,path,root,sid,dir};
}

test('project grant persists only for its session and cannot follow a replacement',t=>{
 const {store,path,root,sid,dir}=fixture(t);
 const original=projectRoot(store,path,sid),other=store.createSession();
 assert.throws(()=>changeProject(store,path,sid,dir,0),/PROJECT_UNAVAILABLE/);
 store.setPermission(sid,'allow',0);
 changeProject(store,path,sid,root,1);
 assert.equal(store.permission(sid).permission,'auto');
 assert.throws(()=>changeProject(store,path,sid,null,1),/PERMISSION_CONFLICT/);
 assert.throws(()=>store.goalCommand(sid,{action:'create',text:'draft',expectedRevision:0},undefined,1),/PERMISSION_CONFLICT/);
 const reopened=new Store(path);
 try{assert.equal(projectRoot(reopened,path,sid),root);}finally{reopened.close();}
 assert.notEqual(projectRoot(store,path,other),root);
 renameSync(root,root+'-old');
 assert.throws(()=>projectRoot(store,path,sid),/PROJECT_UNAVAILABLE/);
 mkdirSync(root);
 assert.throws(()=>projectRoot(store,path,sid),/PROJECT_UNAVAILABLE/);
 store.setPermission(sid,'always',2);
 changeProject(store,path,sid,null,3);
 assert.equal(store.permission(sid).permission,'always');
 assert.equal(projectRoot(store,path,sid),original);
});

test('queued turns, goals and active shell jobs keep their original workspace',t=>{
 const {store,path,root,sid}=fixture(t);
 const bind=()=>changeProject(store,path,sid,root,0);
 const run=store.create('queued','test',sid);
 assert.throws(bind,/PROJECT_BUSY/);
 store.claim();assert.throws(bind,/PROJECT_BUSY/);store.complete(run,[]);
 store.db.exec('CREATE TABLE shell_jobs(session TEXT,status TEXT)');
 store.db.prepare("INSERT INTO shell_jobs VALUES(?,'running')").run(sid);
 assert.throws(bind,/PROJECT_BUSY/);
 store.db.exec('DELETE FROM shell_jobs');
 store.goalCommand(sid,{action:'create',text:'draft',expectedRevision:0});
 assert.throws(bind,/PROJECT_BUSY/);
});

test('Host accepts only picker grants, cancellation is inert and stale previews fail',async t=>{
 const {path,root,sid,dir}=fixture(t);
 const token='x'.repeat(32);
 let selected:string|null=null;
 const host=createHostServer(path,token,{chooseProject:async()=>selected});
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const url='http://127.0.0.1:'+host.address().port+'/sessions/'+sid;
 const api=(suffix:string,body?:unknown)=>fetch(url+suffix,{headers:{authorization:'Bearer '+token},method:body?'PUT':'GET',body:JSON.stringify(body)});
 try{
  const pick={action:'choose',expectedRevision:0};
  assert.equal((await (await api('/files')).json()).picker,true);
  assert.equal((await api('/project',{...pick,path:root})).status,400);
  assert.deepEqual(await (await api('/project',pick)).json(),{cancelled:true});
  selected=root;
  writeFileSync(join(root,'note'),'sample');
  symlinkSync(dir,join(root,'alias'));
  assert.equal((await api('/project',pick)).status,200);
  const files=await (await api('/files')).json();
  assert.equal(files.root,root);assert.equal(files.bound,true);
  assert.equal((await api('/files?revision=0&path=note')).status,409);
  assert.equal((await api('/files?path=alias/host.sqlite')).status,400);
  assert.equal((await (await api('/files?revision=1&path=note')).json()).body,'sample');
  renameSync(root,root+'-old');
  assert.equal((await (await api('/files')).json()).unavailable,true);
  assert.equal((await api('/project',{action:'reset',expectedRevision:1})).status,200);
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});

test('node sessions cannot resolve server copies, open native files or change project',async t=>{
 const {store,path,sid,root}=fixture(t);
 const {nativeTarget}=await import('../apps/desktop/native.ts');
 writeFileSync(join(projectRoot(store,path,sid),'report.txt'),'server');
 store.db.prepare('UPDATE sessions SET execution_node=? WHERE id=?').run('offline',sid);
 assert.throws(()=>projectRoot(store,path,sid),/PROJECT_UNAVAILABLE/);
 assert.throws(()=>nativeTarget(store,path,sid,0,'report.txt'),/PROJECT_UNAVAILABLE/);
 for(const target of [root,null])
   assert.throws(()=>changeProject(store,path,sid,target,0),/PROJECT_UNAVAILABLE/);
 const host=createHostServer(path,'x'.repeat(32),{chooseProject:async()=>root});
 host.listen(0,'127.0.0.1');
 await once(host,'listening');
 try{
   const url='http://127.0.0.1:'+host.address().port+'/sessions/'+sid+'/files';
   const headers={authorization:'Bearer '+'x'.repeat(32)};
   const listing=await (await fetch(url,{headers})).json();
   assert.equal(listing.remote,true);
   assert.equal(listing.picker,false);
   assert.deepEqual(listing.entries,[]);
   for(const suffix of ['?path=report.txt','?path=report.txt&preview=1&phone=1']){
     const response=await fetch(url+suffix,{headers});
     assert.equal(response.ok,false);
     assert.doesNotMatch(await response.text(),/server/);
   }
 }finally{host.closeAllConnections();host.close();}
});
