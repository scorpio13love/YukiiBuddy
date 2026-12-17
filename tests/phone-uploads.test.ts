import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Store } from '../packages/host/src/store.ts';
import { PhoneUploads } from '../packages/host/src/phone-uploads.ts';
import { phoneWork } from '../packages/host/src/phone-workspace.ts';
import { ComposerSources } from '../packages/host/src/composer-sources.ts';

function setup(t){
  const store=new Store(':memory:'),sid=store.createSession(),device=randomUUID();
  const uploads=new PhoneUploads(),sources=new ComposerSources(store);
  t.after(()=>{uploads.clear();store.close();});
  const file=execFileSync('python3',['-I','-c',`
import sys, zipfile
with zipfile.ZipFile(sys.stdout.buffer,'w') as doc:
    doc.writestr('word/document.xml','<doc><p><t>private-number-489</t></p></doc>')
`]);
  const meta={name:'报告.docx',upload:randomUUID(),size:String(file.length),
    digest:createHash('sha256').update(file).digest('hex')};
  const start={...meta,offset:'0',chunk:file.subarray(0,30).toString('base64')};
  const end={...meta,offset:'30',chunk:file.subarray(30).toString('base64')};
  const accept=(part,valid=()=>true)=>uploads.accept(store,device,sid,0,part,valid);
  return {store,sid,device,uploads,sources,start,end,accept};
}

test('phone upload binds chunks to device, session, revision and rejects corrupted originals',async t=>{
  const {store,sid,device,uploads,sources,start,end,accept}=setup(t);
  for(const name of ['../bad.docx','.hidden.pdf','bad.exe','dir\\bad.png'])
    await assert.rejects(accept({...start,name}));
  await assert.rejects(accept({...start,size:String(8*1024*1024+1)}));
  await assert.rejects(accept(start,()=>false));
  await assert.rejects(accept(end));
  assert.deepEqual(await accept(start),{received:30});
  await assert.rejects(uploads.accept(store,'other',sid,0,end,()=>true));
  await assert.rejects(uploads.accept(store,device,store.createSession(),0,end,()=>true));
  await assert.rejects(uploads.accept(store,device,sid,1,end,()=>true));
  await assert.rejects(accept({...end,offset:'29'}));
  await assert.rejects(accept({...end,chunk:Buffer.from('corruption').toString('base64'),offset:'30',size:'40'}));
  uploads.cancel(device);
  await assert.rejects(accept(end));
  const digest='0'.repeat(64);
  await accept({...start,digest});
  await assert.rejects(accept({...end,digest}),/INVALID_DIGEST/);
  await accept(start);
  let valid=true;
  const parsing=accept(end,()=>valid);
  await assert.rejects(accept(start),/UPLOAD_BUSY/);
  valid=false;
  await assert.rejects(parsing,/STALE_UPLOAD/);
  assert.deepEqual(sources.list(sid,'imports',''),[]);
});

for(const action of ['send','plan','goal'])test('mobile '+action+' snapshots parsed attachments without leaking bytes or body through SSE',async t=>{
  const {store,sid,device,start,end,accept}=setup(t);
  await accept(start);
  const {attachment}=await accept(end);
  assert.equal(attachment.scope,'attachment');
  const submit=(target,ref)=>phoneWork(store,target,store.permission(target).revision,device,{
    action,refs:JSON.stringify([ref]),text:'read',commandId:randomUUID(),modeRevision:'0',goalRevision:'0'
  });
  assert.throws(()=>submit(store.createSession(),attachment),/MATERIAL_CHANGED/);
  assert.throws(()=>submit(sid,{...attachment,revision:'bad'}),/MATERIAL_CHANGED/);
  store.acquireRuntime('test');
  submit(sid,attachment);
  const first=store.claim();
  assert.ok(first);
  if(action==='goal'){
    store.complete(first.id,[],{status:'continue',summary:'next'});
    const next=store.claim();
    assert.equal(JSON.parse(next.inputMaterials)[0].body,'private-number-489');
  }
  const row=store.db.prepare('SELECT input_materials FROM runs WHERE session_id=?').get(sid);
  assert.equal(JSON.parse(row.input_materials)[0].body,'private-number-489');
  const events=JSON.stringify(store.sessionEvents(sid,0));
  assert.match(events,/报告.docx/);
  assert.ok(!events.includes('private-number-489')&&!events.includes(start.chunk));
});

import { devices } from '../apps/desktop/pairing.ts';
import { setModel } from '../packages/models/src/selection.ts';

test('visual uploads are scoped to session, probe and workspace with no persisted image data',t=>{
  const prior=process.env.YUKII_DESKTOP_MODELS;
  process.env.YUKII_DESKTOP_MODELS='1';
  t.after(()=>{
    setModel(null);
    if(prior===undefined)delete process.env.YUKII_DESKTOP_MODELS;
    else process.env.YUKII_DESKTOP_MODELS=prior;
  });
  const model={apiKey:'demo',provider:'openai' as const,model:'fixture',baseUrl:'https://api.openai.com/v1',visionId:'probe'};
  setModel(model);
  const {store,sid,uploads}=setup(t);
  const access=devices(store,'https://relay.example');
  const key=access.pair(access.manage('invite',sid).code!,'phone')!;
  const {id,revision}=access.lookup(key)!;
  access.manage('workOn',sid,id);
  const frames=uploads.images;
  const ref=frames.add(sid,id,revision,'draft.png','private-pixels','probe');
  const send=(device:string)=>phoneWork(store,sid,revision,device,{
    action:'send',refs:JSON.stringify([ref]),text:'read',commandId:randomUUID(),modeRevision:'0'
  },frames);
  assert.throws(()=>send('other'),/MODEL_IMAGE_NOT_AUTHORIZED/);
  assert.throws(()=>frames.match('other',id,revision,ref.source,ref.revision));
  store.acquireRuntime('test');
  send(id);
  const run=store.claim()!;
  assert.ok(!run.inputMaterials.includes('private-pixels'));
  assert.ok(!JSON.stringify(store.sessionEvents(sid,0)).includes('private-pixels'));
  assert.equal(frames.forRun(store,run.id)[0].jpeg,'private-pixels');
  setModel({...model,visionId:'other'});
  assert.throws(()=>frames.forRun(store,run.id),/MODEL_IMAGE_NOT_AUTHORIZED/);
  setModel(model);
  access.manage('workOff',sid,id);
  assert.throws(()=>frames.forRun(store,run.id),/DEVICE_REVOKED/);
  frames.forget(id);
  assert.throws(()=>send(id),/MODEL_IMAGE_NOT_AUTHORIZED/);
});
