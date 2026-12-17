import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,copyFileSync,existsSync,rmSync,appendFileSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {connectTools,runtimeConnectors} from '../packages/connectors/src/index.ts';
import {loadConnectors,connectorRevision} from '../packages/connectors/src/config.ts';
import {Store} from '../packages/host/src/store.ts';

const mac={skip:process.platform!=='darwin',timeout:20000};
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'buddy-test-stdio-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'config.json'),entry=join(dir,'local service.mjs');
 copyFileSync(resolve('tests/fixtures/stdio-office.mjs'),entry);
 const item={id:'office',title:'Office',description:'Synthetic',stdio:{entry}};
 const save=(extra={})=>writeFileSync(path,JSON.stringify([{...item,...extra}]));
 save();
 return {dir,path,entry,save,config:loadConnectors(path)[0]};
}

test('stdio accepts only admin bundle paths and binds exact code to the connector revision',t=>{
 const {entry,path,dir,save,config}=setup(t);
 assert.ok(config.stdio?.digest);
 appendFileSync(entry,'\n// changed');
 assert.notEqual(connectorRevision(config),connectorRevision(loadConnectors(path)[0]));
 const alias=join(dir,'alias.mjs');
 if(process.platform!=='win32')symlinkSync(entry,alias);
 for(const extra of [{stdio:{entry:'relative.mjs'}},{stdio:{entry,args:['x']}},{stdio:{entry:'node'}},
  {url:'https://example.invalid'},{env:{}},{command:'/bin/sh'},{tokenEnv:'YUKII_MCP_TEST_TOKEN'},
  ...(process.platform==='win32'?[]:[{stdio:{entry:alias}}])]){
  save(extra);assert.throws(()=>loadConnectors(path),/MCP_CONFIG_INVALID/);
 }
 save({stdio:{entry:join(dir,'missing.mjs')}});
 assert.equal(loadConnectors(path)[0].stdio?.digest,'');
});

test('stdio Seatbelt isolates secrets, filesystem, process creation and network and releases on cancellation',mac,async t=>{
 const {entry,config}=setup(t);
 const controller=new AbortController();
 const client=await connectTools(config,controller.signal);
 try{
  const result:any=await client.tools[0].execute({query:entry},controller.signal);
  const {pid,cwd,...flags}=JSON.parse(result.content[0].text);
  assert.deepEqual(flags,{metadata:false,read:false,write:false,fork:false,network:false,leaked:false});
  assert.ok(existsSync(cwd));
  controller.abort();
  await client.close();
  assert.equal(existsSync(cwd),false);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
 }finally{await client.close();}
});

test('stdio uses the shared permission policy, rejects changed bundles and cannot launch an obsolete version',mac,async t=>{
 const {entry,save,path}=setup(t);
 save({readOnlyTools:['office_lookup']});
 const config=loadConnectors(path)[0],signal=new AbortController().signal;
 const s=new Store(':memory:');t.after(()=>s.close());
 for(const level of ['auto','always','allow'] as const){
  const sid=s.createSession();
  if(level!=='auto')s.setPermission(sid,level,0);
  s.setConnector(sid,'office',true,connectorRevision(config),0);
  const id=s.create('stdio-'+level,'test',sid);s.claim();
  const session=await runtimeConnectors(s,id,sid,signal,path);
  try{
   const tool=session.tools[0];
   const check=()=>tool.authorize!({query:'report'},signal,{callId:'call'});
   if(level==='always')await assert.rejects(check,/APPROVAL_PENDING/);
   else await check();
   if(level==='allow'){
    appendFileSync(entry,'\n// different');
    await assert.rejects(check,/MCP_CONNECTION_REVOKED/);
    await assert.rejects(connectTools(config,signal),/MCP_CONNECTION_REVOKED/);
   }
  }finally{await session.close();s.complete(id,[]);}
 }
});
