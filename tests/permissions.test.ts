import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {builtinPolicy} from '../packages/host/src/builtin-policy.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
import {authorize} from '../packages/host/src/permissions.ts';

test('permission snapshots never expand while queued, and tightening applies immediately',async()=>{
 const s=new Store(':memory:');
 try{
  const sid=s.createSession(),other=s.createSession();
  const initial=s.create('one','first',sid);
  s.setPermission(sid,'allow',0);
  assert.equal(s.permission(other).permission,'auto');
  assert.throws(()=>s.setPermission(sid,'auto',0),/PERMISSION_CONFLICT/);
  assert.throws(()=>s.create('stale','stale',sid,[],undefined,[],undefined,[],0,0),/PERMISSION_CONFLICT/);
  const next=s.create('two','second',sid);
  const check=(run:string,name:string,command='pwd')=>{
   const tool=builtinPolicy(s,run,[{name,description:'',parameters:{},validate:()=>true,execute:async()=>{}}])[0];
   return tool.authorize!({command},new AbortController().signal,{callId:name});
  };
  s.claim();
  await check(initial,'bash');
  await assert.rejects(check(initial,'bash','pwd; touch x'),/APPROVAL_PENDING/);
  s.complete(initial,[]);s.claim();
  await check(next,'delete');
  assert.throws(()=>s.setPermission(sid,'bogus' as any,1),/INVALID_PERMISSION/);
  assert.deepEqual(modeTools('plan',[{name:'delete'} as any]),[]);
  s.setPermission(sid,'always',1);
  await assert.rejects(check(next,'read'),/APPROVAL_PENDING/);
  await assert.rejects(check(next,'unknown'),/DENIED/);
 }finally{s.close();}
});

test('connector trust and always ask share the same gate',()=>{
 const s=new Store(':memory:');
 try{
  const sid=s.createSession(),run=s.create('one','test',sid);s.claim();
  const check=(risky:boolean)=>authorize(s,run,{callId:'one'},'office','lookup',{},risky);
  check(false);
  assert.throws(()=>check(true),/APPROVAL_PENDING/);
  s.setPermission(sid,'always',0);
  assert.throws(()=>check(false),/APPROVAL_PENDING/);
 }finally{s.close();}
});

test('auto asks for a deletion anywhere in a multi-file patch',async()=>{
 const s=new Store(':memory:');
 try{
  const run=s.create('batch','test',s.createSession());s.claim();
  const tool=builtinPolicy(s,run,[{name:'apply_patch'} as any])[0];
  const check=(section:string)=>tool.authorize!({patch:'*** Begin Patch\n*** Add File: memo\n+draft\n'+section+'\n*** End Patch'},new AbortController().signal,{callId:'batch'});
  await check('*** Add File: notes\n+notes');
  await assert.rejects(check('*** Delete File: notes'),/APPROVAL_PENDING/);
 }finally{s.close();}
});
