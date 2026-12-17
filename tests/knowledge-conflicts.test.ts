import {test} from 'node:test';
import assert from 'node:assert/strict';
import {KnowledgeStore,sourceRevision} from '../packages/context/src/index.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {once} from 'node:events';
test('knowledge writes and deletes compare versions atomically and preserve newer content',()=>{
 const s=new KnowledgeStore(':memory:');try{
 s.put('user:local','style','memory','Short',null);const old=sourceRevision('memory','Short');
 assert.throws(()=>s.put('user:local','style','memory','Overwrite',null),/KNOWLEDGE_CONFLICT/);
 s.put('user:local','style','memory','Detailed',old);
 assert.throws(()=>s.put('user:local','style','memory','Stale',old),/KNOWLEDGE_CONFLICT/);
 assert.throws(()=>s.forget('user:local','style',old),/KNOWLEDGE_CONFLICT/);
 assert.equal(s.get('user:local','style')!.body,'Detailed');
 const current=sourceRevision('memory','Detailed');s.forget('user:local','style',current);assert.equal(s.get('user:local','style'),undefined);
 assert.throws(()=>s.put('user:local','style','memory','Resurrect',current),/KNOWLEDGE_CONFLICT/);
 s.put('other','style','memory','Other',null);assert.equal(s.get('other','style')!.body,'Other');
 }finally{s.close();}
});
test('two API editors receive explicit conflict without overwriting or deleting new memory',async()=>{
 const token='knowledge-conflict-fixture-token',host=createHostServer(':memory:',token);host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p,method='GET',body?)=>fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 try{const {sessionId}=await(await req('/sessions','POST',{})).json(),path=`/sessions/${sessionId}/knowledge?scope=user`;
 assert.equal((await req(path,'PUT',{source:'tone',kind:'memory',text:'old',expectedRevision:null})).status,204);
 const [a]=await(await req(path)).json(),[b]=await(await req(path)).json();assert.equal(a.revision,b.revision);
 assert.equal((await req(path,'PUT',{source:'tone',kind:'memory',text:'new',expectedRevision:a.revision})).status,204);
 for(const method of ['PUT','DELETE']){const r=await req(path,method,{source:'tone',kind:'memory',text:'stale',expectedRevision:b.revision});assert.equal(r.status,409);assert.equal((await r.json()).error,'KNOWLEDGE_CONFLICT');}
 assert.equal((await(await req(path)).json())[0].body,'new');
 }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));}
});
