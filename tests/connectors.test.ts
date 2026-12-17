import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/host/src/store.ts';
import {connectTools,runtimeConnectors} from '../packages/connectors/src/index.ts';
import {loadConnectors,connectorRevision} from '../packages/connectors/src/config.ts';
import {runTurn,TurnSuspended} from '../packages/harness/src/index.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
import {mcpFixture} from './fixtures/mcp-server.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {once} from 'node:events';
import {readSessionEvents,createSessionProjection,applySessionEvent} from '../packages/client/src/session-stream.ts';

test('approval decisions are scoped, single-use, expiring, revoked on cancellation and restart',()=>{
 const s=new Store(':memory:');try{
  s.acquireRuntime('first');const sid=s.createSession(),other=s.createSession(),run=s.create('approval-test','test',sid);s.claim();
  const request=(ttl=10000)=>s.approvals.request(run,'office','call','Lookup',{query:'synthetic'},ttl);
  const id=request();assert.throws(()=>s.approvals.resolve(other,id,'approved'),/NOT_FOUND/);
  assert.equal(s.approvals.resolve(sid,id,'approved').state,'approved');assert.equal(s.approvals.resolve(sid,id,'approved').state,'approved');
  assert.throws(()=>s.approvals.resolve(sid,id,'rejected'),/CONFLICT/);s.approvals.consume(id);assert.throws(()=>s.approvals.consume(id),/INACTIVE/);
  const expired=request(0);assert.throws(()=>s.approvals.resolve(sid,expired,'approved'),/CONFLICT/);assert.equal(s.approvals.get(expired).state,'expired');
  const pending=request();s.cancel(sid,run);assert.equal(s.approvals.poll(pending),'revoked');s.fail(run,'cancelled');
  const run2=s.create('second','test',sid);s.claim();const restart=s.approvals.request(run2,'office','call','Lookup',{});
  s.releaseRuntime();s.acquireRuntime('second');assert.equal(s.approvals.poll(restart),'revoked');assert.equal(s.status(run2),'needs_reconciliation');
 }finally{s.close();}
});

test('official MCP client initializes, validates arguments, returns tool errors and respects modes',async()=>{
 const peer=await mcpFixture(),abort=new AbortController();let c;
 try{c=await connectTools({id:'office',title:'Office',description:'Synthetic',url:peer.url},abort.signal);
  assert.deepEqual(peer.methods.slice(0,3),['initialize','notifications/initialized','tools/list']);const t=c.tools[0];
  assert.equal(t.validate({query:2}),false);assert.equal(t.validate({query:'report',extra:1}),false);
  assert.deepEqual(modeTools('plan',c.tools),[]);assert.deepEqual(modeTools('ask',c.tools),[]);
  assert.match(JSON.stringify(await t.execute({query:'report'},abort.signal)),/MCP_OFFICE/);
  await assert.rejects(()=>t.execute({query:'fail'},abort.signal),/MCP_TOOL_ERROR/);
 }finally{await c?.close();await peer.close();}
});

test('MCP invocation waits for approval; rejection returns to model; revocation blocks dispatch',async()=>{
 const peer=await mcpFixture(),root=mkdtempSync(join(tmpdir(),'buddy-mcp-')),path=join(root,'mcp.json'),s=new Store(':memory:'),signal=new AbortController();let connection;
 const config={id:'office',title:'Office',description:'Synthetic',url:peer.url};writeFileSync(path,JSON.stringify([config]));
 try{
  const sid=s.createSession();s.setConnector(sid,'office',true,connectorRevision(config),0);const run=s.create('mcp-run','test',sid);s.claim();
  connection=await runtimeConnectors(s,run,sid,signal.signal,path);const tool=connection.tools[0];let step=0;
  const options={input:'test',context:[],tools:[tool],emit:p=>s.emit(run,p),model:async messages=>{
   if(step++===0)return {role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:{name:tool.name,arguments:'{"query":"report"}'}}]};
   assert.match(JSON.stringify(messages),/MCP_APPROVAL_REJECTED/);return {role:'assistant',content:'I can continue without the service.'};
  }};
  await assert.rejects(runTurn(options),e=>{
   assert.ok(e instanceof TurnSuspended);
   s.park(run,e.checkpoint);
   s.setPermission(sid,'allow',0);
   assert.equal(s.claim(),undefined);
   s.approvals.resolve(sid,e.checkpoint.approvalId,'rejected');return true;
  });
  assert.equal(s.claim()?.id,run);
  const transcript=await runTurn({...options,resume:s.checkpoint(run)!.turn});
  assert.match(transcript.at(-1)!.content!,/continue/);assert.equal(peer.calls.length,0);
  s.setConnector(sid,'office',false,connectorRevision(config),1);
  await assert.rejects(()=>tool.authorize!({query:'report'},signal.signal,{callId:'two'}),/REVOKED/);assert.equal(peer.calls.length,0);
  // Unselected/new bindings do not alter the queued run snapshot.
  assert.equal(s.runConnectors(run)[0].revision,1);assert.equal(s.connectors(sid)[0].revision,2);
 }finally{await connection?.close();s.close();await peer.close();rmSync(root,{recursive:true,force:true});}
});

test('two real SSE subscribers see identical approval resolution; API hides connector credentials',async()=>{
 const root=mkdtempSync(join(tmpdir(),'buddy-approval-sse-')),db=join(root,'host.sqlite'),path=join(root,'mcp.json'),token='synthetic-approval-host-token';
 writeFileSync(path,JSON.stringify([{id:'office',title:'Office',description:'Synthetic',url:'https://example.invalid/mcp',tokenEnv:'YUKII_MCP_TEST_TOKEN'}]));
 const host=createHostServer(db,token,{mcpConfig:path}),store=new Store(db),abort=new AbortController();host.listen(0,'127.0.0.1');await once(host,'listening');
 const base=`http://127.0.0.1:${(host.address() as any).port}`;
 const req=(p,method='GET',body?)=>fetch(base+p,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:abort.signal});
 try{
  const sid=store.createSession(),run=store.create('api-approval','test',sid);store.claim();
  const listing=await(await req(`/sessions/${sid}/connectors`)).json();assert.equal(listing[0].enabled,false);assert.ok(!JSON.stringify(listing).includes('example.invalid'));assert.ok(!JSON.stringify(listing).includes('TOKEN'));
  const collect=async()=>{const r=await req(`/sessions/${sid}/events`),view=createSessionProjection(sid);for await(const e of readSessionEvents(r.body)){applySessionEvent(view,e);if(e.event.payload.type==='tool.approval.resolved')return view;}throw Error('ENDED');};
  const streams=Promise.all([collect(),collect()]);const id=store.approvals.request(run,'office','one','Office lookup',{query:'synthetic'});
  assert.equal((await req(`/sessions/${sid}/approvals/${id}`,'POST',{decision:'approved'})).status,200);
  assert.equal((await req(`/sessions/${sid}/approvals/${id}`,'POST',{decision:'rejected'})).status,409);
  const [a,b]=await streams;assert.deepEqual(a,b);assert.equal(a.runs[0].approvals[0].state,'approved');
 }finally{abort.abort();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));store.close();rmSync(root,{recursive:true,force:true});}
});

test('connector config rejects credentials in URLs and arbitrary environment variable names',()=>{
 const root=mkdtempSync(join(tmpdir(),'buddy-config-')),path=join(root,'mcp.json');
 try{for(const config of [{id:'builtin',url:'https://example.com/mcp'},{readOnlyTools:'all',url:'https://example.com/mcp'},{url:'https://user:secret@example.com/mcp'},{url:'http://example.com/mcp'},{url:'https://example.com/mcp?key=secret'},{url:'https://example.com/mcp',tokenEnv:'DEEPSEEK_API_KEY'}]){
  writeFileSync(path,JSON.stringify([{id:'office',title:'Office',description:'test',...config}]));assert.throws(()=>loadConnectors(path),/MCP_CONFIG_INVALID/);
 }}finally{rmSync(root,{recursive:true,force:true});}
});

test('MCP content-only peer supports paged resources and validated prompt arguments',async t=>{
 const peer=await mcpFixture('content'),signal=AbortSignal.timeout(10000);
 t.after(()=>peer.close());
 const c=await connectTools({id:'office',title:'Office',description:'Synthetic',url:peer.url},signal);
 t.after(()=>c.close());
 assert.ok(!peer.methods.includes('tools/list'));
 assert.equal(c.tools.length,3);
 assert.deepEqual(modeTools('ask',c.tools),[]);
 assert.deepEqual(modeTools('plan',c.tools),[]);
 const [resources,prompts]=c.tools;
 assert.equal(resources.validate({uri:123}),false);
 assert.equal(resources.validate({name:'bad'}),false);
 assert.equal(prompts.validate({name:'weekly_summary',arguments:{team:22}}),false);
 assert.equal(prompts.validate({arguments:{team:'Orion'}}),false);
 assert.match(JSON.stringify(await resources.execute({},signal)),/weekly-report/);
 assert.match(JSON.stringify(await prompts.execute({},signal)),/weekly_summary/);
 await assert.rejects(()=>resources.execute({uri:'office://unknown'},signal),/MCP_ENTRY_UNAVAILABLE/);
 await assert.rejects(()=>prompts.execute({name:'other'},signal),/MCP_ENTRY_UNAVAILABLE/);
 await assert.rejects(()=>prompts.execute({name:'weekly_summary'},signal),/MCP_INVALID_ARGUMENTS/);
 await assert.rejects(()=>prompts.execute({name:'weekly_summary',arguments:{team:'A',extra:'B'}},signal),/MCP_INVALID_ARGUMENTS/);
 assert.equal(peer.calls.length,0);
 await assert.rejects(()=>resources.execute({uri:'office://files/image'},signal),/MCP_TEXT_UNAVAILABLE/);
 assert.match(JSON.stringify(await resources.execute({uri:'office://reports/latest'},signal)),/RES_7924/);
 assert.deepEqual(await prompts.execute({name:'weekly_summary',arguments:{team:'Orion'}},signal),
  {messages:[{role:'user',text:'Summary for Orion template code PRM_3518'}],omitted:0});
});

test('a looping content directory fails locally and leaves the connector usable',async t=>{
 const peer=await mcpFixture('loop'),signal=AbortSignal.timeout(10000);
 t.after(()=>peer.close());
 const c=await connectTools({id:'office',title:'Office',description:'Synthetic',url:peer.url},signal);
 t.after(()=>c.close());
 await assert.rejects(()=>c.tools[0].execute({},signal),/MCP_DIRECTORY_LIMIT/);
 await assert.rejects(()=>c.tools[2].execute({},signal),/MCP_DIRECTORY_LIMIT/);
 assert.equal(peer.methods.filter(m=>m==='resources/list').length,2);
 assert.match(JSON.stringify(await c.tools[1].execute({},signal)),/weekly_summary/);
});

test('MCP tools and resource and prompt adapters coexist with distinct identifiers',async t=>{
 const peer=await mcpFixture('all'),signal=AbortSignal.timeout(10000);
 t.after(()=>peer.close());
 const c=await connectTools({id:'office',title:'Office',description:'Synthetic',url:peer.url},signal);
 t.after(()=>c.close());
 assert.equal(new Set(c.tools.map(tool=>tool.name)).size,4);
 assert.equal(c.tools[0].remoteName,'office_lookup');
 assert.ok(!peer.methods.some(m=>m.startsWith('resources/')||m.startsWith('prompts/')));
});

test('MCP template reads recheck the live directory and validate parameters before reading',async t=>{
 const peer=await mcpFixture('content'),signal=AbortSignal.timeout(10000);
 t.after(()=>peer.close());
 const c=await connectTools({id:'office',title:'Office',description:'Synthetic',url:peer.url},signal);
 t.after(()=>c.close());
 const tool=c.tools.find(x=>x.name.endsWith('_templates'))!;
 const uriTemplate='office://reports/{team}{?month}';
 const args={team:'运营 A',month:'11&x=1'};
 assert.match(JSON.stringify(await tool.execute({},signal)),/monthly-report/);
 await assert.rejects(()=>tool.execute({uriTemplate:'office://other/{team}',arguments:args},signal),/MCP_ENTRY_UNAVAILABLE/);
 for(const values of [{}, {team:'A'}, {...args,extra:'B'}, {...args,team:'..'}, {...args,team:'a/b'}, {...args,team:42}]){
  await assert.rejects(()=>tool.execute({uriTemplate,arguments:values},signal),/MCP_INVALID_ARGUMENTS/);
 }
 assert.equal(peer.calls.length,0);
 await tool.execute({uriTemplate,arguments:args},signal);
 assert.equal(peer.calls[0].uri,'office://reports/'+encodeURIComponent(args.team)+'?month=11%26x%3D1');
 assert.deepEqual(peer.methods.slice(-3),['resources/templates/list','resources/templates/list','resources/read']);
});
