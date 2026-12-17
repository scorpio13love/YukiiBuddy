import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {devices,connectRelay,validDeferredTurn} from '../apps/desktop/pairing.ts';

function fixture(t){
 const store=new Store(':memory:'),sid=store.createSession(),origin='https://relay.example';
 t.after(()=>store.close());
 return {store,sid,origin,access:devices(store,origin)};
}

test('desktop pairing is opt-in, single use, cancellable and short lived',t=>{
 const {store,sid,access}=fixture(t);
 assert.equal(connectRelay(store,'',''),undefined);
 assert.throws(()=>connectRelay(store,'http://relay.example','x'.repeat(32)),/INVALID_RELAY_CONFIG/);
 const first=access.manage('invite',sid).code!;
 access.manage('cancel',sid);
 assert.equal(access.pair(first,'phone'),undefined);
 t.mock.timers.enable({apis:['Date'],now:1000});
 const code=access.manage('invite',sid).code!;
 t.mock.timers.tick(300001);
 assert.equal(access.pair(code,'phone'),undefined);
 const fresh=access.manage('invite',sid).code!;
 assert.ok(access.pair(fresh,'phone'));
 assert.equal(access.pair(fresh,'second'),undefined);
});

test('device grants persist as hashes and are bound to origin, session and permission revision',t=>{
 const {store,sid,origin,access}=fixture(t);
 const other=store.createSession();
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const grant=devices(store,origin).lookup(key)!;
 assert.equal(grant.sid,sid);
 assert.notEqual(store.db.prepare('SELECT hash FROM paired_devices').get()?.hash,key);
 assert.equal(devices(store,'https://other.example').lookup(key),undefined);
 const key2=access.pair(access.manage('invite',other).code!,'other')!;
 const stale=access.manage('invite',sid).code!;
 store.setPermission(sid,'always',0);
 assert.equal(access.lookup(key),undefined);
 assert.equal(access.pair(stale,'phone'),undefined);
 access.manage('revoke',other,access.lookup(key2)!.id);
 assert.equal(access.lookup(key2),undefined);
});

test('local TLS proxy backend checks the public host and denies unpaired clients',async t=>{
 const {createRelay}=await import('../apps/relay/server.mjs');
 const {once}=await import('node:events');
 const {get}=await import('node:http');
 const relay=createRelay({behindProxy:true,origin:'https://buddy.example',token:'x'.repeat(32)});
 relay.listen(0,'127.0.0.1');await once(relay,'listening');
 t.after(()=>relay.close());
 const status=(path:string,host:string)=>new Promise((resolve,reject)=>{
  get({hostname:'127.0.0.1',port:relay.address().port,path,headers:{host}},res=>{
   res.resume();resolve(res.statusCode);
  }).on('error',reject);
 });
 assert.equal(await status('/','unrelated.example'),403);
 assert.equal(await status('/','buddy.example'),200);
 assert.equal(await status('/session','buddy.example'),401);
 {
  const prefix='/api';
  assert.equal(await status(prefix+'/','buddy.example'),200);
  assert.equal(await status(prefix+'/session','buddy.example'),401);
  assert.equal(await status(prefix+'/events','buddy.example'),401);
  assert.equal(await status(prefix+'/.well-known/yukiibuddy','buddy.example'),200);
  assert.equal(await status(prefix+'/session','other.example'),403);
 }
});

test('legacy devices see only their root until explicit sharing and creation grants',t=>{
 const {store,access,sid,origin}=fixture(t);
 const other=store.createSession();
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const id=access.lookup(key)!.id;
 assert.deepEqual(access.directory(key)?.items.map(x=>x.id),[sid]);
 assert.equal(access.scope(key,other),undefined);
 assert.equal(access.create(key,'one'),undefined);
 access.manage('share',other,id);
 assert.equal(devices(store,origin).scope(key,other)?.sid,other);
 access.manage('allowNew',sid,id);
 const created=access.create(key,'one')!;
 assert.ok(created);
 assert.equal(access.create(key,'one'),created);
 assert.equal(access.directory(key)?.items.length,3);
 access.manage('denyNew',sid,id);
 assert.equal(access.create(key,'two'),undefined);
 assert.equal(access.scope(key,created)?.sid,created);
 access.manage('unshare',other,id);
 assert.equal(access.scope(key,other),undefined);
 store.setPermission(created,'always',0);
 assert.equal(access.scope(key,created),undefined);
 assert.deepEqual(access.directory(key)?.items.map(x=>x.id),[sid]);
 access.manage('revoke',sid,id);
 assert.equal(access.directory(key),undefined);
 assert.equal(store.db.prepare('SELECT count(*) n FROM phone_sessions').get()?.n,0);
});

test('phone creation never relaxes always-ask or clones full access',t=>{
 const {store,access}=fixture(t);
 for(const permission of ['always','allow'] as const){
  const sid=store.createSession();
  store.setPermission(sid,permission,0);
  const key=access.pair(access.manage('multi',sid).code!,'phone')!;
  const next=access.create(key,'first')!;
  assert.equal(store.permission(next).permission,permission==='always'?'always':'auto');
  assert.equal(access.directory(key)!.items.length,2);
  assert.equal(access.scope(key,sid)?.sid,sid);
  access.manage('revoke',sid,access.lookup(key)!.id);
  assert.equal(access.scope(key,next),undefined);
 }
});

import {mkdtempSync,writeFileSync,rmSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {phoneOriginal,phoneFiles,phoneState,phoneWork} from '../packages/host/src/phone-workspace.ts';

test('mobile workspace needs a separate device, session and revision grant',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 const enabled=()=>access.enabled(id,sid,revision);
 assert.equal(enabled(),false);
 assert.deepEqual(phoneState(store,sid,false),{enabled:false});
 access.manage('workOn',sid,id);
 assert.equal(enabled(),true);
 assert.equal(access.enabled(id,sid,revision+1),false);
 const other=store.createSession();
 access.manage('workOn',other,id);
 assert.equal(access.enabled(id,other,store.permission(other).revision),false);
 access.manage('workOff',sid,id);
 assert.equal(enabled(),false);
 access.manage('workOn',sid,id);
 access.manage('revoke',sid,id);
 assert.equal(enabled(),false);
});

test('phone rejects hidden previews, stale references and another session’s runs',async t=>{
 const {store,sid}=fixture(t);
 for(const path of ['.local/key.txt','../file.md','dir/.env.json','/absolute.txt','script.sh']){
  await assert.rejects(phoneFiles('http://127.0.0.1:1',sid,0,path),/INVALID_FILE/);
 }
 store.db.exec('CREATE TABLE IF NOT EXISTS knowledge(scope TEXT,source TEXT,kind TEXT,body TEXT)');
 const insert=store.db.prepare('INSERT INTO knowledge(scope,source,kind,body) VALUES(?,?,?,?)');
 const other=store.createSession();
 insert.run(sid,'one','document','one');
 insert.run(sid,'private','memory','private');
 insert.run(other,'two','document','two');
 const work=(body:object)=>phoneWork(store,sid,store.permission(sid).revision,'test',body);
 const {materials,skillDetails,skills}=work({action:'choices'});
 assert.ok(skillDetails['office-xlsx'].example);
 assert.ok(skills.every(skill=>!('example' in skill)));
 assert.deepEqual(materials.map(m=>m.source),['one']);
 store.db.prepare('UPDATE knowledge SET body=? WHERE source=?').run('new','one');
 assert.throws(()=>work({action:'send',commandId:crypto.randomUUID(),refs:JSON.stringify(materials),text:'test'}),/MATERIAL_CHANGED/);
 const run=store.create(crypto.randomUUID(),'test',other);
 assert.throws(()=>work({action:'stop',run}),/STALE_RUN/);
});

test('legacy workspace grants never implicitly enable directory preview',t=>{
 const store=new Store(':memory:'),sid=store.createSession();
 t.after(()=>store.close());
 store.db.exec('CREATE TABLE phone_work(device TEXT,sid TEXT,revision INTEGER,PRIMARY KEY(device,sid))');
 const access=devices(store,'https://relay.example');
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 const grant=()=>access.preview(id,sid,revision);
 access.manage('previewOn',sid,id);
 assert.ok(!grant());
 access.manage('workOn',sid,id);
 assert.ok(!grant());
 access.manage('previewOn',sid,id);
 const first=grant();
 assert.ok(first);
 assert.equal(access.manage('list',sid).devices[0].originals,0);
 assert.equal(access.manage('transferOn',sid,id).devices[0].originals,1);
 assert.equal(access.manage('previewOn',sid,id).devices[0].originals,0);
 assert.ok(!access.preview(id,sid,revision+1));
 assert.ok(!access.preview(id,store.createSession(),revision));
 access.manage('previewOff',sid,id);
 assert.ok(!grant());
 assert.ok(access.enabled(id,sid,revision));
 access.manage('previewOn',sid,id);
 assert.notEqual(grant(),first);
 access.manage('workOff',sid,id);
 access.manage('workOn',sid,id);
 assert.ok(!grant());
});

test('deferred turns expire at the deadline and cannot invoke slash commands',()=>{
 assert.ok(validDeferredTurn('text','301000',1000));
 assert.ok(validDeferredTurn('/computer',undefined,1000));
 for(const end of ['1000','999','301001','NaN',null,2000])assert.ok(!validDeferredTurn('text',end,1000));
 assert.ok(!validDeferredTurn('  /computer click','2000',1000));
});

test('mobile originals reject unsafe files and mixing two versions',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'mobile-files-')),db=join(dir,'host.sqlite');
 const store=new Store(db),sid=store.createSession(),root=workspace(db,sid);
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const read=(path:string,offset='0',version='')=>phoneOriginal(store,sid,{path,offset,version});
 for(const name of ['../doc.pdf','.hidden.txt','key.pem','/doc.pdf','..\\doc.pdf'])await assert.rejects(read(name));
 const file=join(root,'doc.pdf'),bytes=Buffer.alloc(500000,42);
 writeFileSync(file,bytes);
 const first=await read('doc.pdf'),a=Buffer.from(first.chunk,'base64');
 const second=await read('doc.pdf',String(a.length),first.version);
 assert.deepEqual(Buffer.concat([a,Buffer.from(second.chunk,'base64')]),bytes);
 writeFileSync(file,Buffer.alloc(bytes.length,43));
 await assert.rejects(read('doc.pdf',String(a.length),first.version),/FILE_CHANGED/);
 linkSync(file,join(root,'copy.pdf'));
 await assert.rejects(read('doc.pdf'));
});

test('mobile organization is opt-in, scoped, versioned and revocable',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id}=access.lookup(key)!;
 const other=store.createSession();
 const change=(field='title',value='shared',rev='0')=>access.organize(key,sid,field,value,rev);
 const stamp=()=>access.listStamp(id,sid);
 access.manage('workOn',sid,id);
 assert.throws(()=>change());
 const before=stamp();
 store.updateSession(other,{title:'private',expectedRevision:0});
 assert.equal(stamp(),before);
 access.manage('organizeOn',sid,id);
 assert.notEqual(stamp(),before);
 assert.throws(()=>access.organize(key,other,'title','bad','0'));
 assert.throws(()=>change('permission','allow'));
 assert.throws(()=>change('title','  '));
 assert.equal(change().revision,1);
 assert.throws(()=>change(),/SESSION_CONFLICT/);
 change('pinned','true','1');
 change('archived','true','2');
 const item=access.directory(key)!.items[0];
 assert.deepEqual(item,{id:sid,title:'shared',revision:3,pinned:true,archived:true,canManage:true});
 access.manage('organizeOff',sid,id);
 assert.throws(()=>change('archived','false','3'));
 access.manage('organizeOn',sid,id);
 access.manage('workOff',sid,id);
 access.manage('workOn',sid,id);
 assert.equal(access.directory(key)!.items[0].canManage,false);
});

import {PhoneModels} from '../apps/desktop/phone-models.ts';

test('model grants isolate devices and conversations and never expose credentials',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 access.manage('workOn',sid,id);
 const grants=new PhoneModels();
 const config={provider:'openai' as const,model:'sample',apiKey:'fixture',baseUrl:'https://example.invalid'};
 grants.allow(id,sid,revision,config);
 grants.allow(id,sid,revision,config);
 const [first]=grants.list(id,sid,revision);
 assert.deepEqual(grants.list(id,sid,revision),[{id:first.id,provider:'openai',model:'sample'}]);
 assert.throws(()=>grants.resolve(first.id,'other',sid,revision));
 assert.throws(()=>grants.resolve(first.id,id,store.createSession(),revision));
 assert.throws(()=>grants.resolve(first.id,id,sid,revision+1));
 const body={action:'send',commandId:crypto.randomUUID(),text:'test',modeRevision:'0'};
 const submit=(choice?:string)=>phoneWork(store,sid,revision,id,body,undefined,choice).runId;
 const run=submit(first.id)!;
 assert.equal(submit(first.id),run);
 assert.throws(()=>submit(),/COMMAND_CONFLICT/);
 assert.throws(()=>grants.forRun(store,run));
 store.db.prepare("UPDATE runs SET status='running' WHERE id=?").run(run);
 assert.equal(grants.forRun(store,run),config);
 access.manage('workOff',sid,id);
 assert.throws(()=>grants.forRun(store,run));
 grants.clear(id,sid);
 assert.throws(()=>grants.resolve(first.id,id,sid,revision));
});

test('remote approval requires a live device, workspace and fresh per-session grant',t=>{
 const {store,sid,access}=fixture(t);
 store.acquireRuntime('approval-test');
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 const other=store.createSession();
 const run=store.create('approval','test',sid);
 store.claim();
 const approval=store.approvals.request(run,'builtin','call','read',{path:'sample.txt'});
 const pending=()=>access.pendingApproval(id,sid,revision);
 access.manage('approvalOn',sid,id);
 access.manage('workOn',sid,id);
 assert.equal(pending(),undefined);
 assert.equal(access.manage('approvalOn',sid,id).devices[0].approvals,1);
 const request=pending()!;
 assert.equal(request.id,approval);
 assert.equal(request.args,'{"path":"sample.txt"}');
 assert.equal(access.pendingApproval(id,sid,revision+1),undefined);
 const body={approval,run,decision:'approved',grant:request.grant};
 assert.throws(()=>access.decide(key,sid,{...body,decision:'allow'}));
 assert.throws(()=>access.decide(key,sid,{...body,run:'stale'}));
 access.manage('share',other,id);
 access.manage('workOn',other,id);
 access.manage('approvalOn',other,id);
 assert.throws(()=>access.decide(key,other,body));
 const second=access.pair(access.manage('invite',sid).code!,'other')!;
 assert.throws(()=>access.decide(second,sid,body));
 access.manage('approvalOff',sid,id);
 assert.equal(pending(),undefined);
 access.manage('approvalOn',sid,id);
 assert.throws(()=>access.decide(key,sid,body));
 body.grant=pending()!.grant;
 access.manage('workOff',sid,id);
 assert.throws(()=>access.decide(key,sid,body));
 assert.equal(store.approvals.get(approval).state,'pending');
});

test('desktop and phone decisions converge once, including replay, expiry and cancellation',t=>{
 const {store,sid,access}=fixture(t);
 store.acquireRuntime('approval-race');
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 access.manage('workOn',sid,id);
 access.manage('approvalOn',sid,id);
 const run=store.create('approval','test',sid);
 store.claim();
 const pending=()=>access.pendingApproval(id,sid,revision);
 const request=(call:string)=>store.approvals.request(run,'builtin',call,'read',{path:'sample.txt'});
 const approval=request('a');
 const body={approval,run,decision:'approved',grant:pending()!.grant};
 assert.deepEqual(access.decide(key,sid,body),{state:'approved'});
 assert.deepEqual(access.decide(key,sid,body),{state:'approved'});
 assert.equal(pending(),undefined);
 assert.throws(()=>store.approvals.resolve(sid,approval,'rejected'),/CONFLICT/);
 store.approvals.consume(approval);
 assert.throws(()=>access.decide(key,sid,body),/CONFLICT/);
 assert.throws(()=>store.approvals.consume(approval),/INACTIVE/);
 const next=request('b');
 store.approvals.resolve(sid,next,'rejected');
 assert.throws(()=>access.decide(key,sid,{...body,approval:next}),/CONFLICT/);
 assert.equal(pending(),undefined);
 const expired=store.approvals.request(run,'builtin','c','read',{},0);
 assert.equal(pending(),undefined);
 assert.throws(()=>access.decide(key,sid,{...body,approval:expired}),/CONFLICT/);
 const cancelled=request('d');
 store.cancel(sid,run);
 assert.equal(pending(),undefined);
 assert.throws(()=>access.decide(key,sid,{...body,approval:cancelled}),/CONFLICT/);
 const resolutions=store.sessionEvents(sid,0).map(e=>e.event.payload)
  .filter(p=>p.type==='tool.approval.resolved').map(p=>p.state);
 assert.deepEqual(resolutions,['approved','consumed','rejected','expired','revoked']);
});

test('mobile branches require create and workspace grants, replay cannot restore revoked shares',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id}=access.lookup(key)!;
 const run=store.create(crypto.randomUUID(),'test',sid);
 store.claim();
 store.emit(run,{type:'message.delta',messageId:'answer',text:'reply'});
 store.complete(run);
 const command=crypto.randomUUID();
 const branch=()=>access.branch(key,sid,run,command,false);
 assert.throws(branch);
 access.manage('allowNew',sid,id);
 assert.throws(branch);
 assert.equal(store.listSessions().length,1);
 access.manage('workOn',sid,id);
 const copy=branch();
 assert.deepEqual(branch(),copy);
 assert.equal(store.listSessions().length,2);
 assert.equal(store.permission(copy.id).permission,'always');
 assert.equal(access.enabled(id,copy.id,store.permission(copy.id).revision),false);
 assert.ok(access.scope(key,copy.id));
 access.manage('unshare',copy.id,id);
 assert.throws(branch);
 assert.equal(access.scope(key,copy.id),undefined);
 const retry=access.branch(key,sid,run,crypto.randomUUID(),true);
 assert.equal(store.mode(retry.id).mode,'ask');
 access.manage('denyNew',sid,id);
 assert.throws(()=>access.branch(key,sid,run,crypto.randomUUID(),true));
});

test('phone goal history pages only public fields from the bound conversation',t=>{
 const {store,sid}=fixture(t);
 const other=store.createSession();
 store.goalCommand(other,{action:'create',expectedRevision:0,text:'hidden'});
 for(let i=0;i<16;i++){
  store.goalCommand(sid,{action:'create',expectedRevision:2*i,text:'goal '+i});
  store.goalCommand(sid,{action:'clear',expectedRevision:2*i+1});
 }
 const read=(before?:number)=>phoneWork(store,sid,store.permission(sid).revision,'test',{action:'goalHistory',sid:other,before});
 const page=read(),older=read(page.next!);
 assert.equal(page.history!.length,30);
 assert.equal(older.history!.length,2);
 assert.equal(older.next,null);
 const records=[...page.history!,...older.history!];
 assert.equal(new Set(records.map(r=>r.id)).size,32);
 assert.ok(records.every(r=>r.text.startsWith('goal ')));
 assert.deepEqual(Object.keys(records[0]).sort(),['id','reason','status','text','turns','updatedAt']);
 assert.equal(records[0].status,'cleared');
 assert.throws(()=>read(-1),/INVALID_CURSOR/);
});

import {phoneSources} from '../packages/host/src/phone-sources.ts';

test('mobile quotes use visible events only, check live shares and freeze sent snapshots',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'phone')!;
 const {id,revision}=access.lookup(key)!;
 const other=store.createSession(),hidden=store.createSession();
 access.manage('workOn',sid,id);
 access.manage('share',other,id);
 function complete(session:string,prompt:string,text:string){
  const run=store.create(crypto.randomUUID(),prompt,session);
  store.claim();
  for(const chunk of [text.slice(0,3),text.slice(3)])store.emit(run,{type:'message.delta',messageId:'reply',text:chunk});
  store.complete(run,[{role:'assistant',content:'internal transcript'}]);
  return run;
 }
 const secret=complete(hidden,'private','not shared');
 const reply=complete(other,'visible question','answer-1234');
 store.db.prepare("UPDATE runs SET input='internal prompt' WHERE id=?").run(reply);
 const sources=phoneSources(store,sid,()=>access.directory(key)!.items.map(s=>({id:String(s.id),title:String(s.title)})));
 assert.equal(sources.list('replies','answer-1234').sources[0].replyID,reply);
 assert.equal(sources.list('history','visible question').sources.length,1);
 assert.equal(sources.list('replies','private').sources.length,0);
 assert.throws(()=>sources.resolve({originID:hidden}));
 assert.throws(()=>sources.resolve({originID:other,replyID:secret}));
 assert.throws(()=>sources.resolve({originID:sid}));
 const history=sources.resolve({originID:other});
 const work=sources.resolve({originID:other,replyID:reply});
 assert.equal(history.body,'用户：visible question\n助手：answer-1234');
 assert.equal(work.body,'answer-1234');
 const send=(refs:unknown[])=>phoneWork(store,sid,revision,id,{action:'send',commandId:crypto.randomUUID(),
  modeRevision:'0',text:'use quotes',refs:JSON.stringify(refs)},undefined,undefined,sources);
 assert.throws(()=>send([{...work.attachment,revision:'fake'}]),/MATERIAL_CHANGED/);
 complete(other,'new','new answer');
 assert.throws(()=>send([history.attachment]),/MATERIAL_CHANGED/);
 const run=send([work.attachment]).runId!;
 access.manage('unshare',other,id);
 assert.throws(()=>send([work.attachment]),/SOURCE_UNAVAILABLE/);
 const row=store.db.prepare('SELECT input_materials FROM runs WHERE id=?').get(run)!;
 assert.equal(JSON.parse(String(row.input_materials))[0].body,'answer-1234');
 assert.equal(sources.list('history','').sources.length,0);
});

import {phoneSchedules,scheduleStamp} from '../packages/host/src/phone-workspace.ts';
import {schedules} from '../packages/host/src/schedules.ts';

test('mobile schedules isolate sessions, separate trigger and outcome, and return only visible text',t=>{
 const {store,sid}=fixture(t),api=schedules(store),now=Date.now();
 const empty=scheduleStamp(store,sid);
 api.add(store.createSession(),crypto.randomUUID(),'每隔30分钟私密任务',now);
 assert.equal(scheduleStamp(store,sid),empty);
 const id=crypto.randomUUID();
 api.add(sid,id,'1分钟后整理',now);
 const first=()=>phoneSchedules(store,sid).tasks[0];
 assert.equal(first().nextAt,now+60000);
 api.change(id,1,'paused',now);
 assert.equal(first().nextAt,null);
 api.change(id,2,'active',now);
 api.tick(now+61000);
 assert.equal(first().status,'done');
 assert.equal(first().outcome,'queued');
 const stamp=scheduleStamp(store,sid);
 const run=api.list().find(row=>row.id===id)!.lastRun;
 store.claim();
 store.emit(run,{type:'message.delta',messageId:'reply',text:'可见'});
 store.emit(run,{type:'message.delta',messageId:'reply',text:'结果'});
 store.complete(run,[{role:'assistant',content:'private'}]);
 assert.notEqual(scheduleStamp(store,sid),stamp);
 assert.deepEqual(phoneSchedules(store,sid),{truncated:false,tasks:[
  {id,run,revision:4,title:'1分钟后整理',status:'done',nextAt:null,outcome:'completed',result:'可见结果'}]});
 api.change(id,4,'cancelled');
 assert.equal(scheduleStamp(store,sid),empty);
});

test('schedule changes require a fresh dedicated grant, matching session and version',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'mobile')!;
 const {id,revision}=access.lookup(key)!;
 const api=schedules(store);
 const task=api.add(sid,crypto.randomUUID(),'每隔1小时整理');
 const other=api.add(store.createSession(),crypto.randomUUID(),'每天9点整理');
 access.manage('workOn',sid,id);
 access.manage('organizeOn',sid,id);
 const body={id:task.id,status:'paused',revision:'1',grant:'missing'};
 const change=()=>access.changeSchedule(key,sid,body);
 assert.throws(change);
 access.manage('scheduleOn',sid,id);
 body.grant=access.scheduleGrant(id,sid,revision)!;
 assert.throws(()=>access.changeSchedule(key,sid,{...body,id:other.id}));
 assert.deepEqual(change(),{ok:true});
 assert.throws(()=>access.changeSchedule(key,sid,{...body,status:'cancelled'}));
 body.status='active';
 body.revision='2';
 access.manage('scheduleOff',sid,id);
 assert.throws(change);
 access.manage('scheduleOn',sid,id);
 assert.throws(change);
 body.grant=access.scheduleGrant(id,sid,revision)!;
 assert.deepEqual(change(),{ok:true});
 access.manage('workOff',sid,id);
 assert.throws(()=>access.changeSchedule(key,sid,{...body,status:'cancelled',revision:'3'}));
});

test('mobile schedule pages reject stale sort order after desktop changes',t=>{
 const {store,sid}=fixture(t),api=schedules(store);
 const ids=Array.from({length:51},()=>crypto.randomUUID());
 for(const id of ids)api.add(sid,id,'每天9点整理');
 const stamp=scheduleStamp(store,sid),first=phoneSchedules(store,sid);
 assert.equal(first.next,50);
 const last=phoneSchedules(store,sid,'50',stamp);
 assert.equal(last.tasks.length,1);
 assert.equal(new Set([...first.tasks,...last.tasks].map(task=>task.id)).size,51);
 assert.throws(()=>phoneSchedules(store,sid,'-1',stamp));
 api.change(ids[50],1,'paused');
 assert.throws(()=>phoneSchedules(store,sid,'50',stamp),/STALE_PAGE/);
});

test('mobile creation is opt-in, preserves preview time and deduplicates retries',t=>{
 const {store,sid,access}=fixture(t);
 const key=access.pair(access.manage('invite',sid).code!,'mobile')!;
 const {id,revision}=access.lookup(key)!;
 access.manage('workOn',sid,id);
 access.manage('scheduleOn',sid,id);
 assert.equal(access.manage('list',sid).devices[0].scheduling,'manage');
 const form={action:'previewSchedule',source:'每个工作日早上9点整理待办',grant:access.scheduleGrant(id,sid,revision)!};
 assert.throws(()=>access.createSchedule(key,sid,form));
 access.manage('scheduleFullOn',sid,id);
 assert.equal(access.manage('list',sid).devices[0].scheduling,'create');
 form.grant=access.scheduleGrant(id,sid,revision)!;
 const {schedulePreview:p}=access.createSchedule(key,sid,form);
 assert.equal(p.rule,'weekday');
 assert.equal(schedules(store).list().length,0);
 const create={...form,id:crypto.randomUUID(),action:'createSchedule',anchor:String(p.anchor),nextAt:String(p.nextAt)};
 assert.throws(()=>access.createSchedule(key,sid,{...create,nextAt:'0'}));
 assert.throws(()=>access.createSchedule(key,sid,{...create,anchor:String(p.anchor-310000)}));
 access.createSchedule(key,sid,create);
 access.createSchedule(key,sid,create);
 assert.equal(schedules(store).list().length,1);
 assert.equal(schedules(store).list()[0].nextAt,p.nextAt);
 access.manage('scheduleOff',sid,id);
 assert.throws(()=>access.createSchedule(key,sid,{...create,id:crypto.randomUUID()}));
});

test('recent sharing is a revocable snapshot, scoped to one phone without workspace privileges',t=>{
 const {store,access,sid}=fixture(t);
 const pair=()=>access.pair(access.manage('invite',sid).code!,'test')!;
 const key=pair(),other=pair(),id=access.lookup(key)!.id;
 const manual=store.createSession(),recent=store.createSession(),archived=store.createSession();
 store.updateSession(archived,{archived:true,expectedRevision:0});
 access.manage('share',manual,id);
 const stamp=access.listStamp(id,sid);
 const result=access.manage('shareRecent',sid,id);
 assert.equal(result.devices.find(d=>d.id===id)?.recentCount,1);
 assert.notEqual(access.listStamp(id,sid),stamp);
 assert.ok(access.directory(key)!.items.some(item=>item.id===recent));
 assert.ok(access.scope(key,recent));
 assert.equal(access.scope(other,recent),undefined);
 assert.equal(access.scope(key,archived),undefined);
 assert.equal(access.scope(key,store.createSession()),undefined);
 assert.equal(access.directory(key)!.canCreate,false);
 assert.equal(access.enabled(id,recent,store.permission(recent).revision),false);
 access.manage('workOn',recent,id);
 access.manage('undoRecent',sid,id);
 assert.equal(access.scope(key,recent),undefined);
 assert.equal(access.enabled(id,recent,store.permission(recent).revision),false);
 assert.ok(access.scope(key,manual));
 assert.ok(access.scope(key,sid));
});

test('desktop sync is opt-in per phone, excludes internal sessions and respects revocation',t=>{
 const {store,access,sid}=fixture(t);
 const pair=()=>access.pair(access.manage('invite',sid).code!,'phone')!;
 const key=pair(),second=pair(),id=access.lookup(key)!.id;
 const before=store.createDesktopSession();
 access.manage('syncOn',sid,id);
 const next=store.createDesktopSession();
 assert.ok(access.scope(key,next));
 assert.equal(access.scope(key,before),undefined);
 assert.equal(access.scope(second,next),undefined);
 assert.equal(access.scope(key,store.createSession()),undefined);
 assert.equal(access.enabled(id,next,0),false);
 access.manage('syncOff',sid,id);
 assert.equal(access.scope(key,store.createDesktopSession()),undefined);
 assert.ok(access.scope(key,next));
 access.manage('undoRecent',sid,id);
 assert.equal(access.scope(key,next),undefined);
 access.manage('syncOn',sid,id);
 access.manage('revoke',sid,id);
 const after=store.createDesktopSession();
 assert.equal(store.db.prepare('SELECT * FROM phone_sessions WHERE sid=?').get(after),undefined);
});

test('personal pairing syncs visible history and interactive chats without inheriting sensitive grants',t=>{
 const {store,sid,access}=fixture(t);
 const history=store.createSession(),archived=store.createSession();
 store.updateSession(archived,{archived:true,expectedRevision:0});
 const pair=(action:string)=>access.pair(access.manage(action,sid).code!,'fixture')!;
 const legacy=pair('invite');
 const first=pair('personal'),second=pair('personal');
 const id=access.lookup(first)!.id;
 assert.equal(access.directory(first)?.canCreate,true);
 assert.ok(access.scope(first,history));
 assert.equal(access.scope(first,archived),undefined);
 assert.equal(access.scope(legacy,history),undefined);
 assert.equal(access.enabled(id,history,0),false);
 assert.equal(access.preview(id,history,0),undefined);
 const desktop=store.createDesktopSession(),phone=access.create(first,'chat')!;
 assert.equal(access.create(first,'chat'),phone);
 assert.ok(access.scope(second,desktop));
 assert.ok(access.scope(second,phone));
 assert.equal(access.scope(legacy,phone),undefined);
 assert.equal(access.scope(second,store.createSession()),undefined);
 access.manage('syncOff',sid,id);
 assert.equal(access.scope(first,access.create(second,'another')!),undefined);
 access.manage('revoke',sid,id);
 assert.equal(access.directory(first),undefined);
 assert.ok(access.scope(second,phone));
});

test('trusted desktop QR grants work, export and approvals across synced sessions only',t=>{
 const {store,sid,access}=fixture(t);
 const history=store.createSession();
 const key=access.pair(access.manage('myPhone',sid).code!,'iPhone')!;
 const id=access.lookup(key)!.id;
 const state=(session:string)=>access.manage('list',session).devices.find(d=>d.id===id)!;
 assert.ok(access.trusted(id));
 for(const session of [sid,history,store.createDesktopSession(),access.create(key,'new')!]){
  const row=state(session);
  assert.deepEqual([row.work,row.preview,row.originals,row.approvals],[1,1,1,1]);
  assert.equal(row.organize,1);
  assert.equal(row.scheduling,'create');
 }
 assert.equal(state(store.createSession()).work,0);
 access.manage('previewOff',history,id);
 assert.equal(state(history).originals,0);
 access.manage('workspaceOff',sid,id);
 assert.equal(access.trusted(id),false);
 assert.equal(state(history).work,0);
 const other=store.createDesktopSession();
 assert.equal(state(other).work,0);
 access.manage('workspaceOn',sid,id);
 assert.equal(state(other).originals,1);
 assert.equal(state(history).approvals,1);
 access.manage('revoke',sid,id);
 assert.equal(access.trusted(id),false);
 assert.equal(access.scope(key,history),undefined);
});
