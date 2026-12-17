import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { startGateway } from '../apps/gateway/server.ts';

test('headless gateway serves the workspace, releases ports and retains sessions on restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'buddy-gateway-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const paths={db:join(dir,'host.sqlite'),catalogDB:join(dir,'catalog.sqlite')};
  const first=await startGateway(paths);
  let id;
  try {
    assert.match(first.url,/^http:\/\/127\.0\.0\.1:\d+$/);
    const response=await fetch(first.url+'/api/sessions',{method:'POST',headers:{
      origin:first.url,'content-type':'application/json'
    },body:'{}'});
    assert.ok(response.ok,String(response.status));
    id=(await response.json()).sessionId;
    assert.ok(id);
    await assert.rejects(startGateway({...paths,webPort:Number(new URL(first.url).port)}),{code:'EADDRINUSE'});
  } finally {
    const ended=once(first.runtime.child,'exit');
    first.stop();
    await ended;
  }
  const second=await startGateway({...paths,webPort:Number(new URL(first.url).port)});
  try {
    const response=await fetch(second.url+'/api/sessions');
    assert.ok(response.ok);
    assert.ok((await response.text()).includes(id));
  } finally {
    const ended=once(second.runtime.child,'exit');
    second.stop();
    await ended;
  }
});

test('run replay keeps the event cursor through model budget diagnostics',async()=>{
  const {createRunView,reduceRunEvent}=await import('../packages/client/src/index.ts');
  const event={schemaVersion:1 as const,deviceId:'local',runId:'demo',seq:1,eventId:'budget'};
  const view=reduceRunEvent(createRunView('local','demo'),{...event,payload:{
    type:'context.budget',method:'usage-prefix',inputTokens:200,toolTokens:100,windowTokens:8000,
    outputTokens:1000,safetyTokens:100,omittedGroups:0,excerptedGroups:0,shortenedToolResults:0
  }});
  const result=reduceRunEvent(view,{...event,seq:2,eventId:'text',payload:{type:'message.delta',messageId:'reply',text:'ok'}});
  assert.equal(result.messages.reply,'ok');
});
