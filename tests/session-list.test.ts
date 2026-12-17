import {nodeRegistry} from "../apps/gateway/execution-nodes.ts";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/host/src/store.ts';
import {changesAfter} from '../packages/host/src/changes.ts';

test('session list searches visible dialogue literally and keeps archived transcripts across restarts',()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-list-')),path=join(dir,'host.sqlite');
 let s=new Store(path);
 try{
  const id=s.createSession(),other=s.createSession();
  const run=s.create('a','预算调整 20%_A',id);
  s.claim();
  s.complete(run,[{role:'user',content:'hidden-prompt'},{role:'tool',tool_call_id:'1',content:'hidden-result'},{role:'assistant',content:'会议纪要 Q3report'}]);
  s.create('b','other',other);
  assert.equal(s.listSessions()[0].id,other);
  s.updateSession(id,{title:'  季度回顾  ',expectedRevision:0});
  s.updateSession(id,{pinned:true,expectedRevision:1});
  assert.equal(s.listSessions()[0].id,id);
  assert.throws(()=>s.updateSession(id,{archived:true,expectedRevision:1}),/SESSION_CONFLICT/);
  s.updateSession(id,{archived:true,expectedRevision:2});
  s.close();s=new Store(path);
  for(const q of ['季度','20%_a','会议纪要','q3REPORT']){
   const results=s.listSessions(q);
   assert.equal(results.length,1);assert.equal(results[0].title,'季度回顾');assert.equal(results[0].archived,true);
  }
  assert.deepEqual(s.listSessions('hidden'),[]);
  assert.equal(s.listSessions('%').length,1);
  assert.throws(()=>s.updateSession(id,{expectedRevision:3,title:'  '}),/INVALID_SESSION_UPDATE/);
  assert.throws(()=>s.updateSession(id,{expectedRevision:3,archived:false,pinned:true}),/INVALID_SESSION_UPDATE/);
  s.updateSession(id,{expectedRevision:3,archived:false});
  assert.equal(s.listSessions()[0].archived,false);
  assert.equal(s.historyCount(id),1);
  assert.ok(!JSON.stringify(changesAfter(s.db,0)).includes('季度回顾'));
 }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

test('composer target creates a new read-only session and cannot silently fall back after revocation',t=>{
 const store=new Store(':memory:');
 t.after(()=>store.close());
 const origin='https://test.invalid';
 const registry=nodeRegistry(store.db,origin);
 registry.invite('Office');
 const id=String(registry.list()[0].id);
 const create=()=>store.createDesktopSession({id,origin});
 assert.throws(create,/NODE_UNAVAILABLE/);
 store.db.exec("UPDATE execution_nodes SET pending=0,workspace='pinned'");
 assert.throws(()=>store.createDesktopSession({id,origin:'https://other.invalid'}),/NODE_UNAVAILABLE/);
 const sid=create();
 assert.equal(store.executionLabels().get(sid),'Office');
 assert.equal(store.db.prepare('SELECT execution_tools FROM sessions WHERE id=?').get(sid)?.execution_tools,null);
 registry.revoke(id);
 assert.equal(store.executionLabels(sid).get(sid),'节点不可用');
 assert.throws(create,/NODE_UNAVAILABLE/);
 assert.equal(store.listSessions().length,1);
});
