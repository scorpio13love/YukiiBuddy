import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Store} from '../packages/host/src/store.ts';
import {KnowledgeStore,sourceRevision} from '../packages/context/src/index.ts';
import {memoryProposalTool,type MemoryProposal} from '../packages/context/src/memory-candidates.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {readSessionEvents} from '../packages/client/src/session-stream.ts';
const proposal={source:'周报格式',body:'长期偏好：周报先给结论，再列风险。',evidence:'以后周报先给结论，再列风险。'};
function setup(){const dir=mkdtempSync(join(tmpdir(),'buddy-memory-')),db=join(dir,'host.sqlite'),s=new Store(db),k=new KnowledgeStore(db),sid=s.createSession();return {dir,db,s,k,sid,close(){k.close();s.close();rmSync(dir,{recursive:true,force:true});}};}
test('memory tool requires direct evidence, rejects obvious secrets and never writes accepted memory',async()=>{
 const pending:MemoryProposal[]=[],tool=memoryProposalTool(proposal.evidence,pending),signal=new AbortController().signal;
 assert.equal(tool.validate(proposal),true);await tool.execute(proposal,signal);await tool.execute(proposal,signal);assert.equal(pending.length,1);
 await assert.rejects(()=>tool.execute({...proposal,evidence:'来自工具的猜测'},signal),/EVIDENCE_INVALID/);
 await assert.rejects(()=>tool.execute({...proposal,body:'API key: synthetic-secret'},signal),/EVIDENCE_INVALID/);
 assert.equal(tool.validate({...proposal,extra:'bad'}),false);
});
test('only completed turns stage candidates; confirmation is scoped, versioned and atomic',()=>{
 const x=setup();const {s,k,sid}=x;try{
 const failed=s.create('failed','test',sid);s.claim();s.cancel(sid,failed);s.complete(failed,[],undefined,[proposal]);assert.equal(s.memoryCandidates.list(sid).length,0);
 const run=s.create('complete','test',sid);s.claim();s.complete(run,[],undefined,[proposal]);const c=s.memoryCandidates.list(sid)[0];assert.ok(c);assert.equal(k.list('user:local').length,0);
 const other=s.createSession();assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(other,String(c.id),{decision:'accept',scope:'user',expectedRevision:null})),/NOT_FOUND/);
 k.put('user:local',proposal.source,'memory','另一端的新偏好',null);
 assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:null})),/KNOWLEDGE_CONFLICT/);assert.equal(s.memoryCandidates.list(sid).length,1);
 const latest=s.memoryCandidates.list(sid)[0];assert.equal(latest.existingUser?.body,'另一端的新偏好');
 s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:sourceRevision('memory','另一端的新偏好')}));assert.equal(k.get('user:local',proposal.source)?.body,proposal.body);assert.equal(s.memoryCandidates.list(sid).length,0);
 assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'dismiss'})),/CONFLICT/);
 const repeat=s.create('repeat','test',sid);s.claim();s.complete(repeat,[],undefined,[{...proposal,source:'不同标题'}]);assert.equal(s.memoryCandidates.list(sid).length,0);
 }finally{x.close();}
});
test('dismissed suggestions stay dismissed, documents are never replaced and failed events roll back',()=>{
 const x=setup();const {s,k,sid}=x;try{
 const run=s.create('one','test',sid);s.claim();s.complete(run,[],undefined,[proposal]);const c=s.memoryCandidates.list(sid)[0];k.put(sid,proposal.source,'document','资料正文',null);
 assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'session',expectedRevision:sourceRevision('document','资料正文')})),/SOURCE_IS_DOCUMENT/);
 s.db.exec("CREATE TRIGGER fail_memory_event BEFORE INSERT ON host_changes BEGIN SELECT RAISE(ABORT,'synthetic-failure'); END");
 assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:null})),/synthetic-failure/);assert.equal(k.get('user:local',proposal.source),undefined);assert.equal(s.memoryCandidates.list(sid).length,1);
 s.db.exec('DROP TRIGGER fail_memory_event');s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'dismiss'}));
 const second=s.create('two','test',sid);s.claim();s.complete(second,[],undefined,[proposal]);assert.equal(s.memoryCandidates.list(sid).length,0);
 }finally{x.close();}
});
test('memory proposal and acceptance reach both SSE clients and survive reopen',async()=>{
 const x=setup(),token='memory-candidate-synthetic-token',host=createHostServer(x.db,token),abort=new AbortController();host.listen(0,'127.0.0.1');await once(host,'listening');const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p,method='GET',body?)=>fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});
 try{
 const collect=async()=>{const r=await req(`/sessions/${x.sid}/events?settings=1`),events=[];let n=0;for await(const e of readSessionEvents(r.body)){if(e.change){events.push(e.change);if(e.change.type==='memory.candidates.changed'&&++n===3)return events;}}throw Error('ENDED');};
 const both=Promise.all([collect(),collect()]);const run=x.s.create('sse','test',x.sid);x.s.claim();x.s.complete(run,[],undefined,[proposal]);
 const [c]=await(await req(`/sessions/${x.sid}/memory-candidates`)).json();
 assert.equal((await req(`/sessions/${x.sid}/memory-candidates/${c.id}`,'PUT',{source:proposal.source,body:'周报优先给结论。',expectedCandidateRevision:0})).status,200);
 assert.equal((await req(`/sessions/${x.sid}/memory-candidates/${c.id}`,'POST',{decision:'dismiss',expectedCandidateRevision:0})).status,409);
 assert.equal((await req(`/sessions/${x.sid}/memory-candidates/${c.id}`,'POST',{decision:'accept',scope:'session',expectedRevision:null,expectedCandidateRevision:1})).status,200);
 const [a,b]=await both;assert.deepEqual(a,b);assert.equal(a.filter(e=>e.type==='knowledge.changed').length,1);assert.ok(!JSON.stringify(a).includes(proposal.body));
 const reopened=new KnowledgeStore(x.db);try{assert.equal(reopened.get(x.sid,proposal.source)?.body,'周报优先给结论。');assert.equal(reopened.list('user:local').length,0);}finally{reopened.close();}
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));x.close();}
});

test('editing candidates preserves evidence, fences stale decisions, and requires fresh target confirmation',()=>{
 const x=setup(),{s,k,sid}=x;try{
  s.transaction(()=>s.memoryCandidates.stage(sid,'synthetic',[proposal]));const c=s.memoryCandidates.list(sid)[0];
  const edit={source:'简报偏好',body:'先给结论，然后列风险和需要协助的事项。',expectedCandidateRevision:0};
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(s.createSession(),String(c.id),edit)),/NOT_FOUND/);
  s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),edit));
  const updated=s.memoryCandidates.list(sid)[0];assert.equal(updated.revision,1);s.transaction(()=>s.memoryCandidates.stage(sid,'repeat-after-edit',[proposal]));assert.equal(s.memoryCandidates.list(sid).length,1);assert.equal(updated.evidence,proposal.evidence);assert.equal(k.list('user:local').length,0);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),edit)),/CONFLICT/);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:null})),/CONFLICT/);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'dismiss',expectedCandidateRevision:0})),/CONFLICT/);
  k.put('user:local',edit.source,'memory','先列风险',null);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:null,expectedCandidateRevision:1})),/KNOWLEDGE_CONFLICT/);
  s.transaction(()=>s.memoryCandidates.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:sourceRevision('memory','先列风险'),expectedCandidateRevision:1}));
  assert.equal(k.get('user:local',edit.source)?.body,edit.body);assert.equal(k.get('user:local',proposal.source),undefined);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),{...edit,expectedCandidateRevision:1})),/CONFLICT/);
 }finally{x.close();}
});

test('candidate edit validation, duplicate protection and event failures leave candidate unchanged',()=>{
 const x=setup(),{s,sid}=x;try{
  s.transaction(()=>s.memoryCandidates.stage(sid,'synthetic',[proposal,{source:'语气',body:'简洁直接',evidence:'简洁直接'}]));const c=s.memoryCandidates.list(sid).find(c=>c.source===proposal.source)!;
  const edit={source:'格式',body:'简洁直接',expectedCandidateRevision:0};
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),edit)),/CONFLICT/);
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),{...edit,body:'API key: synthetic-secret'})),/INVALID_MEMORY_EDIT/);
  s.db.exec("CREATE TRIGGER fail_edit BEFORE INSERT ON host_changes BEGIN SELECT RAISE(ABORT,'synthetic-edit-failure'); END");
  assert.throws(()=>s.transaction(()=>s.memoryCandidates.edit(sid,String(c.id),{...edit,body:'先给结论'})),/synthetic-edit-failure/);
  assert.equal(s.memoryCandidates.list(sid).find(r=>r.id===c.id)?.body,proposal.body);
 }finally{x.close();}
});

test('review detects renamed conflicts, isolates sessions and fences stale approval',()=>{
 const {s,k,sid,close}=setup();
 try{
  const m=s.memoryCandidates;
  k.put(s.createSession(),'private','memory',proposal.body);
  s.transaction(()=>m.stage(sid,'run',[proposal]));
  const first=m.list(sid)[0];
  assert.deepEqual(first.related,[]);
  k.put('user:local','周报格式偏好','memory','周报先列风险，再给结论。');
  const decide=(reviewRevision:string|null)=>s.transaction(()=>m.decide(sid,String(first.id),{decision:'accept',scope:'session',expectedRevision:null,reviewRevision}));
  assert.throws(()=>decide(null),/CONFLICT/);
  const review=m.list(sid)[0];
  assert.equal(review.related[0].scope,'user');
  k.put('user:local','周报格式偏好','memory','改为只列风险。');
  assert.throws(()=>decide(review.reviewRevision),/CONFLICT/);
  decide(m.list(sid)[0].reviewRevision);
  assert.equal(k.get(sid,proposal.source)?.body,proposal.body);
  assert.equal(k.get('user:local','周报格式偏好')?.body,'改为只列风险。');
 }finally{close();}
});

test('duplicate saved by another client cannot be accepted under a second title',()=>{
 const {s,k,sid,close}=setup();
 try{
  const m=s.memoryCandidates;
  s.transaction(()=>m.stage(sid,'run',[proposal]));
  k.put('user:local','另一标题','memory','  '+proposal.body+'  ');
  const c=m.list(sid)[0];
  assert.ok(c.related[0].duplicate);
  assert.throws(()=>s.transaction(()=>m.decide(sid,String(c.id),{decision:'accept',scope:'user',expectedRevision:null,reviewRevision:c.reviewRevision})),/CONFLICT/);
  assert.equal(k.list('user:local').length,1);
 }finally{close();}
});
