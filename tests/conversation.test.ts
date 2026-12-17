import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Store} from '../packages/host/src/store.ts';
import {buildContext} from '../packages/context/src/compact.ts';
import {importManifest,loadRegistry,parseManifest} from '../packages/capabilities/src/loader.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createSessionProjection,applySessionEvent,subscribeSession} from '../packages/client/src/session-stream.ts';
const token='fixture-host-token-that-is-not-private';
test('summary compaction persists its cursor, keeps originals and falls back on failure',async()=>{
 const store=new Store(':memory:');try{
 const id=store.createSession();for(let i=0;i<4;i++){const run=store.create(String(i),'q',id);store.claim();store.complete(run,[{role:'user',content:`fact-${i} `+'x'.repeat(1100)},{role:'assistant',content:'ok'}]);}
 const events:any[]=[];let calls=0;
 const opts={store,sessionId:id,sources:[],instructions:'',emit:(p:any)=>events.push(p),threshold:2000,summarize:async()=>{calls++;return 'fact-0 and fact-1 preserved';}};
 const first=await buildContext(opts);assert.equal(first.summarizedTurns,2);assert.equal(store.summary(id)?.throughTurn,2);assert.equal(store.history(id).length,4);assert.ok(first.messages.some(m=>m.content?.includes('fact-0 and fact-1')));
 await buildContext(opts);assert.equal(calls,1);
 const run=store.create('next','q',id);store.claim();store.complete(run,[{role:'user',content:'z'.repeat(2000)}]);
 const fallback=await buildContext({...opts,summarize:async()=>{throw new Error('provider failed');}});assert.equal(fallback.summarizedTurns,2);assert.ok(events.some(e=>e.type==='context.compaction_failed'));assert.equal(store.history(id).length,5);
 }finally{store.close();}
});
test('manifest imports are immutable, restricted, composable and malformed files are isolated',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-pack-'));try{
 const m={id:'brief-test',version:'1.0.0',kind:'bundle',dependencies:[{id:'knowledge',version:'1.0.0'}],instructions:'Be brief.'};
 importManifest(m,dir);assert.throws(()=>importManifest(m,dir),/PACKAGE_EXISTS/);
 assert.throws(()=>parseManifest({...m,toolRefs:['shell']}),/UNSUPPORTED/);assert.throws(()=>parseManifest({...m,entrypoint:'run.sh'}),/INVALID/);
 assert.throws(()=>importManifest({...m,id:'broken',dependencies:[{id:'missing',version:'1.0.0'}]},dir),/PACKAGE_MISSING/);
 await writeFile(join(dir,'bad.json'),'{bad');const loaded=loadRegistry([],dir);assert.equal(loaded.errors.length,1);assert.match(loaded.registry.resolve([{id:'brief-test',version:'1.0.0'}]).instructions,/Be brief/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('UI gateway streams real session events, hides token and rejects foreign origins', {timeout:15000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'buddy-web-'));const db=join(dir,'host.sqlite');const host=createHostServer(db,token,{packDirectory:join(dir,'packs')});let web:any;
 try{
 host.listen(0,'127.0.0.1');await once(host,'listening');web=createWebServer({hostURL:`http://127.0.0.1:${(host.address() as any).port}`,token});web.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}`;
 const request=(path:string,method='GET',body?:unknown)=>fetch(base+'/api'+path,{method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 assert.equal((await fetch(base+'/api/sessions',{headers:{origin:'https://untrusted.invalid'}})).status,403);
 const {request:httpRequest}=await import('node:http');
 const navigate=(path:string,headers={})=>new Promise<number>((resolve,reject)=>{const req=httpRequest(base+path,{headers:{'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document',...headers}},res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.end();});
 assert.equal(await navigate('/?session=synthetic'),200);
 assert.equal(await navigate('/api/sessions'),403);
 assert.equal(await navigate('/app.js'),403);
 assert.equal(await navigate('/',{'sec-fetch-mode':'no-cors','sec-fetch-dest':'iframe'}),403);

 assert.equal((await fetch(base+'/api/sessions',{method:'POST',body:'{}'})).status,415);
 const html=await (await fetch(base)).text();assert.ok(!html.includes(token));assert.match(html,/app.js/);
 const {sessionId}=await (await request('/sessions','POST',{})).json();
 await request(`/sessions/${sessionId}/config`,'PUT',{packages:[{id:'briefing',version:'1.0.0'}]});
 await request(`/sessions/${sessionId}/knowledge?scope=user`,'PUT',{source:'style',kind:'memory',text:'Prefer concise summaries'});
 assert.equal((await (await request(`/sessions/${sessionId}/knowledge?scope=user`)).json())[0].source,'style');
 const {runId}=await (await request(`/sessions/${sessionId}/turns`,'POST',{commandId:'ui-turn',text:'hello'})).json();
 // Later config changes cannot change a queued turn's package snapshot.
 await request(`/sessions/${sessionId}/config`,'PUT',{packages:[]});
 const store=new Store(db);const claimed=store.claim();assert.deepEqual(JSON.parse(claimed!.packages),[{id:'briefing',version:'1.0.0'}]);
 const a=createSessionProjection(sessionId),b=createSessionProjection(sessionId),controllers=[new AbortController(),new AbortController()];
 const subscribers=[a,b].map((view,i)=>subscribeSession({url:base+`/api/sessions/${sessionId}/events`,view,signal:controllers[i].signal,onEvent:()=>{if(view.runs.at(-1)?.status==='completed')controllers[i].abort();}}));
 store.emit(runId,{type:'message.delta',messageId:'answer',text:'真实回复'});store.complete(runId,[{role:'user',content:'hello'},{role:'assistant',content:'真实回复'}]);await Promise.all(subscribers);store.close();
 assert.deepEqual(a,b);assert.equal(a.runs[0].blocks[0].text,'真实回复');assert.equal((await (await request('/sessions')).json()).length,1);
 }finally{web?.closeAllConnections();if(web)await new Promise<void>(r=>web.close(()=>r()));host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));await rm(dir,{recursive:true,force:true});}
});
test('shared SSE client resumes after a dropped stream and ignores replay overlap',async()=>{
 const view=createSessionProjection('session'),abort=new AbortController();let requests=0;const events=[1,2,3].map((seq)=>({sessionId:'session',seq,event:{schemaVersion:1,deviceId:'local',runId:'run',seq,eventId:String(seq),payload:seq===1?{type:'message.user',text:'hello'}:seq===2?{type:'message.delta',messageId:'a',text:'answer'}:{type:'run.status',status:'completed'}}}));
 const fetcher=async(url)=>{requests++;if(requests===2)assert.match(url,/after=2/);return new Response((requests===1?events.slice(0,2):events.slice(1)).map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''));};
 await subscribeSession({url:'http://fixture/events',view,signal:abort.signal,fetcher,onEvent:()=>{if(view.seq===3)abort.abort();}});
 assert.equal(requests,2);assert.equal(view.runs[0].blocks[0].text,'answer');assert.throws(()=>applySessionEvent(view,{...events[2],seq:5}),/REPLAY_REQUIRED/);
});

test('summary, user memory and package selection survive a database reopen',async()=>{
 const {KnowledgeStore}=await import('../packages/context/src/index.ts');const dir=await mkdtemp(join(tmpdir(),'buddy-reopen-')),path=join(dir,'db.sqlite');
 try {
  let store=new Store(path);const id=store.createSession();store.setPackages(id,[{id:'briefing',version:'1.0.0'}]);store.saveSummary(id,1,'Preserve exact project code ORBIT-728');store.close();
  let knowledge=new KnowledgeStore(path);knowledge.put('user:local','format','memory','Use concise bullets');knowledge.close();
  store=new Store(path);knowledge=new KnowledgeStore(path);
  assert.equal(store.summary(id)?.throughTurn,1);assert.match(store.summary(id)!.body,/ORBIT-728/);assert.equal(store.packages(id)[0].id,'briefing');assert.equal(knowledge.list('user:local')[0].body,'Use concise bullets');
  knowledge.close();store.close();
 }finally{await rm(dir,{recursive:true,force:true});}
});
