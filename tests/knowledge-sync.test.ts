import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {KnowledgeStore,sourceRevision} from '../packages/context/src/index.ts';
import {changesAfter} from '../packages/host/src/changes.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {readSessionEvents} from '../packages/client/src/session-stream.ts';
import {once} from 'node:events';
test('knowledge changes commit atomically and never broadcast bodies',()=>{
 const k=new KnowledgeStore(':memory:');try{k.put('user:local','preference','memory','PRIVATE_BODY',null);const first=changesAfter(k.db,0);assert.equal(first[0].type,'knowledge.changed');assert.equal(first[0].scope,'user');assert.ok(!JSON.stringify(first).includes('PRIVATE_BODY'));
 assert.throws(()=>k.put('user:local','preference','memory','stale',null),/KNOWLEDGE_CONFLICT/);assert.equal(changesAfter(k.db,0).length,1);
 k.forget('user:local','preference',sourceRevision('memory','PRIVATE_BODY'));const last=changesAfter(k.db,0).at(-1)!;assert.equal(last.deleted,true);assert.equal(last.sourceRevision,null);
 k.put('session-one','source','document','data');assert.equal(changesAfter(k.db,0).at(-1)!.sessionId,'session-one');
 }finally{k.close();}
});
test('two session SSE clients receive the same knowledge create edit delete events',{timeout:10000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-knowledge-sync-'));const token='knowledge-sync-fixture-token',host=createHostServer(join(dir,'host.sqlite'),token),abort=new AbortController();host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p,method='GET',body?)=>fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});
 try{const {sessionId}=await(await req('/sessions','POST',{})).json();
 async function collect(){const r=await req(`/sessions/${sessionId}/events?settings=1&changesAfter=0`),items=[];for await(const e of readSessionEvents(r.body)){if(e.change?.type==='knowledge.changed'){items.push(e.change);if(e.change.deleted)return items;}}}
 const both=Promise.all([collect(),collect()]),path=`/sessions/${sessionId}/knowledge?scope=user`;
 assert.equal((await req(path,'PUT',{source:'tone',kind:'memory',text:'short',expectedRevision:null})).status,204);
 assert.equal((await req(path,'PUT',{source:'tone',kind:'memory',text:'long',expectedRevision:sourceRevision('memory','short')})).status,204);
 assert.equal((await req(path,'DELETE',{source:'tone',expectedRevision:sourceRevision('memory','long')})).status,204);
 const [a,b]=await both;assert.deepEqual(a,b);assert.equal(a.length,3);assert.ok(a[0].seq<a[1].seq&&a[1].seq<a[2].seq);
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
