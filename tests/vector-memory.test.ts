import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultBudget} from '../packages/context/src/request-budget.ts';
import {checkConflicts} from '../packages/context/src/semantic.ts';
import {conflictKey,type MemoryProposal} from '../packages/context/src/memory-candidates.ts';
import {KnowledgeStore} from '../packages/context/src/index.ts';

test('classification is scoped, revision bound and rejects invalid indices',async()=>{
 const item={scope:'session',source:'travel',body:'aisle only'};
 for(const result of ['```json\n{"ids":[0]}\n```','[0,9]','invalid']){
  const p:MemoryProposal={source:'seats',body:'window only',evidence:'window only'};
  await checkConflicts(p,[{source:'session:travel',kind:'memory',body:item.body}],defaultBudget,async()=>result);
  assert.deepEqual(p.conflicts,result.startsWith('`')?[conflictKey(item)]:undefined);
  assert.notEqual(conflictKey(item),conflictKey({...item,scope:'user'}));
  assert.notEqual(conflictKey(item),conflictKey({...item,body:'window'}));
 }
});
test('updating or forgetting a memory removes its vector only in its own scope',()=>{
 const k=new KnowledgeStore(':memory:');
 try{
  for(const scope of ['one','two']){
   k.put(scope,'travel','memory','aisle');
   k.db.prepare('INSERT INTO bge_vectors VALUES(?,?,?,?)').run(scope,'travel','old',Buffer.alloc(2048));
  }
  k.put('one','travel','memory','window');
  assert.equal(k.db.prepare('SELECT scope FROM bge_vectors').get()?.scope,'two');
  k.forget('two','travel');assert.equal(k.db.prepare('SELECT scope FROM bge_vectors').get(),undefined);
 }finally{k.close();}
});

import {shortlist,signature} from '../packages/context/src/ann.ts';
import {distill} from '../packages/context/src/distill.ts';
import {Store} from '../packages/host/src/store.ts';

test('binary shortlist preserves the closest scoped code and falls back for small sets',()=>{
 const k=new KnowledgeStore(':memory:');
 try{
  const q=Array(512).fill(1);
  const add=(scope:string,id:string,v:number[])=>{
   k.db.prepare('INSERT INTO bge_vectors VALUES(?,?,?,?)').run(scope,id,'rev',Buffer.from(Float32Array.from(v).buffer));
   k.db.prepare('INSERT INTO memory_signs VALUES(?,?,?)').run(scope,id,signature(v));
  };
  add('other','private',q);
  for(let i=0;i<256;i++)add('one',String(i),q.map(x=>-x));
  assert.equal(shortlist(k.db,'one',q).rows.length,256);
  add('user:local','hit',q);
  const {rows}=shortlist(k.db,'one',q);
  assert.equal(rows.length,96);assert.ok(rows.some(r=>r.source==='hit'));
  assert.ok(!rows.some(r=>r.source==='private'));
  k.forget('user:local','hit');
  assert.equal(k.db.prepare("SELECT 1 FROM memory_signs WHERE source='hit'").get(),undefined);
 }finally{k.close();}
});

test('history extraction requires a real user quote and never auto-accepts',async()=>{
 const s=new Store(':memory:');
 try{
  const sid=s.createSession(),pending:MemoryProposal[]=[];
  const input='以后周报先写结论。';
  for(let i=0;i<7;i++){
   const id=s.create(String(i),i===0?input:'临时任务',sid);s.claim();
   s.complete(id,[{role:'assistant',content:'仅为助手内容'}]);
  }
  const extract=async(messages:any[])=>{
   assert.ok(!JSON.stringify(messages).includes('仅为助手内容'));
   return JSON.stringify([input,'仅为助手内容'].map(body=>({source:'周报',body,evidence:body})));
  };
  await distill(s.db,sid,'继续',pending,new AbortController().signal,defaultBudget,extract);
  assert.deepEqual(pending.map(p=>p.body),[input]);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM memory_candidates').get()?.n,0);
 }finally{s.close();}
});

import {recall} from '../packages/context/src/vector.ts';

test('warm recall repairs missing signs, embeds edits and drops forgotten memories',async t=>{
 const k=new KnowledgeStore(':memory:');t.after(()=>k.close());
 const embedded:string[]=[];
 Object.defineProperty(k.encoder,'available',{value:true});
 k.encoder.encode=async texts=>texts.map(text=>{
  if(!text.startsWith('为这个句子'))embedded.push(text);
  const v=Array(512).fill(0);v[0]=text==='old'?-1:1;return v;
 });
 const run=()=>recall(k,'one','q',new AbortController().signal);
 k.put('one','seat','memory','old');
 k.put('two','seat','memory','private');
 k.put('user:local','style','memory','brief');
 assert.deepEqual((await run()).hits.map(h=>h.body),['brief']);
 assert.deepEqual(embedded,['old','brief']);
 k.db.exec("DELETE FROM memory_signs WHERE scope='user:local'");
 await run();
 assert.equal(k.db.prepare('SELECT count(*) AS n FROM memory_signs').get()?.n,2);
 k.put('one','seat','memory','updated');
 k.forget('user:local','style');
 assert.deepEqual((await run()).hits.map(h=>h.body),['updated']);
 assert.deepEqual(embedded,['old','brief','updated']);
});

test('candidate budget grows with indexed scope and caps reranking at 1024',t=>{
 const k=new KnowledgeStore(':memory:');t.after(()=>k.close());
 const q=Array(512).fill(1),code=signature(q),vector=Buffer.from(Float32Array.from(q).buffer);
 const put=k.db.prepare('INSERT INTO bge_vectors VALUES(?,?,?,?)');
 const sign=k.db.prepare('INSERT INTO memory_signs VALUES(?,?,?)');
 for(let i=1;i<=4200;i++){
  put.run('one',String(i),'test',vector);sign.run('one',String(i),code);
  if(i===800)assert.equal(shortlist(k.db,'one',q).rows.length,200);
 }
 assert.equal(shortlist(k.db,'one',q).rows.length,1024);
});
