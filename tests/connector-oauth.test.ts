import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {oauthFixture} from './fixtures/oauth-server.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {connectorRevision,loadConnectors} from '../packages/connectors/src/config.ts';

async function setup(t){
 const issuer=await oauthFixture(),dir=mkdtempSync(join(tmpdir(),'buddy-auth-'));
 const path=join(dir,'connectors.json'),token=randomUUID();
 const config={id:'office',title:'Office',description:'Test',url:'https://office.invalid/mcp',oauth:issuer.config};
 writeFileSync(path,JSON.stringify([config]));
 const host=createHostServer(join(dir,'db'),token,{mcpConfig:path});
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+host.address().port;
 t.after(async()=>{host.closeAllConnections();host.close();await issuer.close();rmSync(dir,{recursive:true,force:true});});
 const request=(route:string,body?:unknown,method=body?'POST':'GET')=>fetch(base+route,{method,headers:{authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined});
 const create=async()=>(await (await request('/sessions',{})).json()).sessionId;
 const sid=await create(),route='/sessions/'+sid+'/connectors';
 const hash=connectorRevision(loadConnectors(path)[0]);
 const access=(revision=1,id=sid)=>request('/internal/connector-token',{sid:id,id:'office',hash,revision});
 const command=(action:string,expectedRevision=0)=>request(route,{action,id:'office',expectedRevision});
 const start=async()=>{
  const {url}=await (await command('login')).json();
  const r=await fetch(url,{redirect:'manual'});
  return r.headers.get('location')!;
 };
 return {issuer,route,request,start,command,create,access,base,token,config,path};
}

test('OAuth validates one-time state, PKCE, session binding and concurrent rotation',async t=>{
 const {issuer,route,request,start,command,create,access}=await setup(t);
 const callback=await start();
 const wrong=new URL(callback);wrong.searchParams.set('state','unknown');
 assert.equal((await fetch(wrong)).status,400);
 assert.ok((await fetch(callback)).ok);
 assert.equal((await fetch(callback)).status,400);
 assert.equal((await access(1,await create())).ok,false);
 assert.equal((await access(0)).ok,false);
 const results=await Promise.all([access(),access(),access()]);
 for(const r of results)assert.ok(issuer.accepts('Bearer '+(await r.json()).access));
 assert.equal(issuer.refreshes,1);
 const listing=await (await request(route)).text();
 assert.doesNotMatch(listing,/synthetic-|tokenUrl|127\.0\.0\.1|clientId/);
 assert.ok(JSON.parse(listing)[0].credentialReady);
 assert.ok((await request(route,{id:'office',enabled:false,expectedRevision:1},'PUT')).ok);
 assert.equal((await access(2)).ok,false);
 assert.equal((await command('revoke',1)).status,409);
 assert.deepEqual(await (await command('revoke',2)).json(),{revoked:true});
 assert.ok(issuer.disconnected);
 assert.equal((await access(3)).ok,false);
 assert.equal((await request(route,{id:'office',enabled:true,expectedRevision:3},'PUT')).ok,false);
});

test('OAuth rejects cancelled and obsolete login links and never proxies credentials into the web UI',async t=>{
 const {request,start,base,token,route,path,config}=await setup(t);
 const first=await start(),next=await start();
 assert.equal((await fetch(first)).status,400);
 const denied=new URL(next);denied.searchParams.set('error','access_denied');
 assert.equal((await fetch(denied)).status,400);
 assert.equal((await fetch(next)).status,400);
 const stale=await start();
 writeFileSync(path,JSON.stringify([{...config,title:'Changed'}]));
 assert.equal((await fetch(stale)).status,400);
 assert.equal((await (await request(route)).json())[0].credentialReady,false);
 const web=createWebServer({hostURL:base,token});web.listen(0,'127.0.0.1');await once(web,'listening');
 t.after(()=>{web.closeAllConnections();web.close();});
 const origin='http://127.0.0.1:'+web.address().port;
 const r=await fetch(origin+'/api/internal/connector-token',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'});
 assert.equal(r.status,404);
});

test('OAuth configuration rejects mixed credentials and non-loopback HTTP',async t=>{
 const {config,path}=await setup(t);
 for(const override of [{tokenEnv:'YUKII_MCP_TEST_TOKEN'},{oauth:{...config.oauth,clientSecret:'not-used'}},
  {oauth:{...config.oauth,tokenUrl:'http://office.invalid/token'}},{oauth:{...config.oauth,revokeUrl:'https://example.invalid/?key=x'}}]){
  writeFileSync(path,JSON.stringify([{...config,...override}]));
  assert.throws(()=>loadConnectors(path),/MCP_CONFIG_INVALID/);
 }
});

test('invalid_grant disables the stale binding and permits a new login',async t=>{
 const {issuer,route,request,start,access,command}=await setup(t);
 assert.ok((await fetch(await start())).ok);
 issuer.refuseRefresh();
 assert.equal((await access()).ok,false);
 const [binding]=await (await request(route)).json();
 assert.equal(binding.credentialReady,false);
 assert.equal(binding.enabled,false);
 assert.equal(binding.revision,2);
 assert.ok((await command('login',2)).ok);
});
